import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { MediaInputInvalidException } from '../media/media.exceptions';
import { MediaService } from '../media/media.service';
import { StorageService } from '../storage/storage.service';
import type { Video } from '../videos/entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../videos/video-processing.constants';
import { VideoStatus } from '../videos/video-status.enum';
import {
  THUMBNAIL_CONTENT_TYPE,
  VIDEO_STORAGE_KEYS,
} from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';

/** Thumbnail frame position, relative to the duration. */
const THUMBNAIL_POSITION = 0.1;

/**
 * Consumes `process-video` jobs in the `video-worker` container
 * (phase-03-videos/TD-04, TD-06, TD-09): ffprobe + thumbnail over a
 * presigned URL, then `ready`; `error` on a permanent failure or once the
 * last attempt fails.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videosService.findById(videoId);
    if (!video) {
      throw new UnrecoverableError(`Video ${videoId} does not exist`);
    }
    if (video.status === VideoStatus.READY) {
      // At-least-once delivery: a redelivered job for a finished video is a no-op.
      this.logger.log(`Video ${video.public_id} is already ready; skipping`);
      return;
    }

    try {
      await this.processVideo(video);
      this.logger.log(`Video ${video.public_id} is ready`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const permanent = error instanceof MediaInputInvalidException;
      // `attemptsStarted` includes the current attempt.
      const lastAttempt = job.attemptsStarted >= (job.opts.attempts ?? 1);

      if (permanent || lastAttempt) {
        await this.videosService.markError(video.id, message);
        this.logger.warn(`Video ${video.public_id} failed: ${message}`);
      }
      if (permanent) throw new UnrecoverableError(message);
      throw error;
    }
  }

  private async processVideo(video: Video): Promise<void> {
    const sourceUrl = await this.storageService.presignGetObject(
      video.storage_key,
    );
    const probe = await this.mediaService.probe(sourceUrl);
    const thumbnail = await this.mediaService.captureThumbnail(
      sourceUrl,
      probe.durationSeconds * THUMBNAIL_POSITION,
    );
    const thumbnailKey = VIDEO_STORAGE_KEYS.thumbnail(video.public_id);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );
    await this.videosService.markReady(video.id, { ...probe, thumbnailKey });
  }
}
