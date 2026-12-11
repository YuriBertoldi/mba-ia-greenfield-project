import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { ChannelNotFoundException } from '../channels/channels.exceptions';
import { ChannelsService } from '../channels/channels.service';
import videoConfig from '../config/video.config';
import { InvalidUploadPartsException } from '../storage/storage.exceptions';
import { StorageService } from '../storage/storage.service';
import type { CompletedPartDto } from './dto/complete-video-upload.dto';
import type { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import {
  toVideoResponse,
  type VideoResponseDto,
} from './dto/video-response.dto';
import type {
  SignedUploadPartsResponseDto,
  UploadedPartsResponseDto,
} from './dto/upload-parts-response.dto';
import type { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import type { Video } from './entities/video.entity';
import { computeUploadLayout } from './upload-layout.util';
import { VideoProcessingProducer } from './video-processing.producer';
import { VideoStatus } from './video-status.enum';
import { MAX_PARTS_PER_REQUEST } from './videos.constants';
import {
  UploadSizeMismatchException,
  UploadTooLargeException,
  VideoNotFoundException,
  VideoUploadNotInProgressException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

/**
 * Upload orchestration (phase-03-videos/TD-01): the API pre-registers the
 * draft and signs part URLs; the bytes go straight from the client to storage.
 */
@Injectable()
export class VideoUploadsService {
  constructor(
    private readonly videosService: VideosService,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly processingProducer: VideoProcessingProducer,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async startUpload(
    userId: string,
    dto: CreateVideoUploadDto,
  ): Promise<VideoUploadResponseDto> {
    if (dto.fileSize > this.config.uploadMaxSizeBytes) {
      throw new UploadTooLargeException(this.config.uploadMaxSizeBytes);
    }
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const layout = computeUploadLayout(
      dto.fileSize,
      this.config.uploadPartSizeBytes,
    );
    const video = await this.videosService.createDraft({
      channelId: channel.id,
      fileName: dto.fileName,
      fileSize: dto.fileSize,
      contentType: dto.contentType,
    });

    try {
      video.upload_id = await this.storageService.createMultipartUpload(
        video.storage_key,
        video.content_type,
      );
    } catch (error) {
      await this.videosService.update(video.id, {
        status: VideoStatus.ERROR,
        processing_error: 'Could not start the upload in the storage',
      });
      throw error;
    }
    const saved = await this.videosService.save(video);

    return {
      video: toVideoResponse(saved),
      upload: { ...layout, maxPartsPerRequest: MAX_PARTS_PER_REQUEST },
    };
  }

  /** Presigned PUT URLs for the requested parts of an upload in progress. */
  async signParts(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<SignedUploadPartsResponseDto> {
    const { video, uploadId } = await this.findUploadInProgress(
      userId,
      publicId,
    );
    const { partCount } = this.layoutOf(video);
    const outOfRange = partNumbers.filter((n) => n < 1 || n > partCount);
    if (outOfRange.length > 0) {
      throw new InvalidUploadPartsException(
        `Part numbers must be between 1 and ${partCount}: ${outOfRange.join(', ')}`,
      );
    }

    const expiresAt = new Date(
      Date.now() + this.storageService.presignedUrlExpirationSeconds * 1000,
    );
    const parts = await Promise.all(
      [...partNumbers]
        .sort((a, b) => a - b)
        .map(async (partNumber) => ({
          partNumber,
          url: await this.storageService.presignUploadPart(
            video.storage_key,
            uploadId,
            partNumber,
          ),
        })),
    );
    return { parts, expiresAt: expiresAt.toISOString() };
  }

  /** Parts already in the storage, so an interrupted upload can resume. */
  async listUploadedParts(
    userId: string,
    publicId: string,
  ): Promise<UploadedPartsResponseDto> {
    const { video, uploadId } = await this.findUploadInProgress(
      userId,
      publicId,
    );
    const parts = await this.storageService.listUploadedParts(
      video.storage_key,
      uploadId,
    );
    return { parts };
  }

  /**
   * Completes the multipart upload, checks the stored size against the
   * declared one (phase-03-videos/TD-10) and hands the video to the worker.
   */
  async completeUpload(
    userId: string,
    publicId: string,
    parts: CompletedPartDto[],
  ): Promise<VideoResponseDto> {
    const { video, uploadId } = await this.findUploadInProgress(
      userId,
      publicId,
    );
    await this.storageService.completeMultipartUpload(
      video.storage_key,
      uploadId,
      parts,
    );
    const { size } = await this.storageService.headObject(video.storage_key);
    video.upload_id = null;

    if (size !== video.size_bytes) {
      await this.storageService.deleteObject(video.storage_key);
      const error = new UploadSizeMismatchException(video.size_bytes, size);
      video.status = VideoStatus.ERROR;
      video.processing_error = error.message;
      await this.videosService.save(video);
      throw error;
    }

    video.status = VideoStatus.PROCESSING;
    const saved = await this.videosService.save(video);
    try {
      await this.processingProducer.enqueue(saved.id);
    } catch (error) {
      await this.videosService.update(saved.id, {
        status: VideoStatus.ERROR,
        processing_error: 'Could not enqueue the video for processing',
      });
      throw error;
    }
    return toVideoResponse(saved);
  }

  private async findUploadInProgress(
    userId: string,
    publicId: string,
  ): Promise<{ video: Video; uploadId: string }> {
    const video = await this.videosService.findOwnedByPublicId(
      publicId,
      userId,
    );
    if (!video) throw new VideoNotFoundException();
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotInProgressException();
    }
    return { video, uploadId: video.upload_id };
  }

  private layoutOf(video: Video): { partSize: number; partCount: number } {
    return computeUploadLayout(
      video.size_bytes,
      this.config.uploadPartSizeBytes,
    );
  }
}
