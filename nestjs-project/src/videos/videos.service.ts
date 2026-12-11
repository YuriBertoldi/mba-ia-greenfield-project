import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Video, type VideoMetadata } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  PUBLIC_ID_MAX_ATTEMPTS,
  VIDEO_STORAGE_KEYS,
  VIDEO_TITLE_MAX_LENGTH,
} from './videos.constants';
import { VideoStatus } from './video-status.enum';
import { VideoNotFoundException } from './videos.exceptions';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_COLUMN = 'public_id';

type PgQueryFailedError = QueryFailedError & {
  code?: string;
  detail?: string;
};

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error as PgQueryFailedError;
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(PUBLIC_ID_COLUMN)
  );
}

/** Automatic pre-registration title: file name without its extension. */
export function deriveTitleFromFileName(fileName: string): string {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf('.');
  const base = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  return (base.trim() || trimmed).slice(0, VIDEO_TITLE_MAX_LENGTH);
}

export interface ProcessedVideoData {
  durationSeconds: number;
  width: number;
  height: number;
  metadata: VideoMetadata;
  thumbnailKey: string;
}

export interface CreateDraftInput {
  channelId: string;
  fileName: string;
  fileSize: number;
  contentType: string;
}

/** Persistence and lookups of `Video` rows. */
@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  /** Pre-registers the video as `draft` with a fresh unique `public_id`. */
  async createDraft(input: CreateDraftInput): Promise<Video> {
    for (let attempt = 1; attempt <= PUBLIC_ID_MAX_ATTEMPTS; attempt++) {
      const publicId = generatePublicId();
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            public_id: publicId,
            channel_id: input.channelId,
            title: deriveTitleFromFileName(input.fileName),
            status: VideoStatus.DRAFT,
            original_file_name: input.fileName,
            content_type: input.contentType,
            size_bytes: input.fileSize,
            storage_key: VIDEO_STORAGE_KEYS.original(publicId),
          }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error)) throw error;
      }
    }
    throw new Error('Could not allocate a unique public id for the video');
  }

  async findById(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ id });
  }

  async findByPublicId(publicId: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ public_id: publicId });
  }

  /** The video only if it belongs to the channel of `userId`. */
  async findOwnedByPublicId(
    publicId: string,
    userId: string,
  ): Promise<Video | null> {
    return this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();
  }

  /** Owner-only lookup; any other caller gets `VIDEO_NOT_FOUND`. */
  async getOwnedByPublicId(publicId: string, userId: string): Promise<Video> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  async save(video: Video): Promise<Video> {
    return this.videoRepository.save(video);
  }

  async update(id: string, changes: Partial<Video>): Promise<void> {
    await this.videoRepository.update({ id }, changes);
  }

  /** Final success state of the processing (phase-03-videos/TD-09). */
  async markReady(id: string, data: ProcessedVideoData): Promise<void> {
    await this.videoRepository.update(
      { id },
      {
        status: VideoStatus.READY,
        duration_seconds: data.durationSeconds,
        width: data.width,
        height: data.height,
        metadata: data.metadata,
        thumbnail_key: data.thumbnailKey,
        processing_error: null,
        processed_at: new Date(),
      },
    );
  }

  /** Final failure state: the reason is kept for the owner to see. */
  async markError(id: string, reason: string): Promise<void> {
    await this.videoRepository.update(
      { id },
      { status: VideoStatus.ERROR, processing_error: reason },
    );
  }
}
