import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { ChannelNotFoundException } from '../channels/channels.exceptions';
import { ChannelsService } from '../channels/channels.service';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { toVideoResponse } from './dto/video-response.dto';
import type { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { computeUploadLayout } from './upload-layout.util';
import { VideoStatus } from './video-status.enum';
import { MAX_PARTS_PER_REQUEST } from './videos.constants';
import { UploadTooLargeException } from './videos.exceptions';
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
}
