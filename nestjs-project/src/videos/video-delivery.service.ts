import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { StorageService } from '../storage/storage.service';
import type { Video } from './entities/video.entity';
import { parseRange, RANGE_UNSATISFIABLE, toRangeHeader } from './range.util';
import { VideoStatus } from './video-status.enum';
import { THUMBNAIL_CONTENT_TYPE } from './videos.constants';
import {
  RangeNotSatisfiableException,
  VideoNotFoundException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

export interface DeliveredContent {
  body: Readable;
  statusCode: 200 | 206;
  contentType: string;
  contentLength: number;
  totalSize: number;
  contentRange: string | null;
  fileName: string;
}

/**
 * Public delivery of `ready` videos through the API (phase-03-videos/TD-08):
 * the `Range` header is forwarded to the storage so players can seek and
 * downloads can resume without the API buffering the file.
 */
@Injectable()
export class VideoDeliveryService {
  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
  ) {}

  async openVideo(
    publicId: string,
    rangeHeader: string | undefined,
  ): Promise<DeliveredContent> {
    const video = await this.findReady(publicId);
    const totalSize = video.size_bytes;
    const range = parseRange(rangeHeader, totalSize);
    if (range === RANGE_UNSATISFIABLE) {
      throw new RangeNotSatisfiableException(totalSize);
    }

    const object = await this.storageService.getObject(
      video.storage_key,
      range ? toRangeHeader(range) : undefined,
    );
    return {
      body: object.body,
      statusCode: range ? 206 : 200,
      contentType: video.content_type,
      contentLength: object.contentLength,
      totalSize,
      contentRange: range
        ? `bytes ${range.start}-${range.end}/${totalSize}`
        : null,
      fileName: video.original_file_name,
    };
  }

  async openThumbnail(publicId: string): Promise<DeliveredContent> {
    const video = await this.findReady(publicId);
    if (!video.thumbnail_key) throw new VideoNotFoundException();
    const object = await this.storageService.getObject(video.thumbnail_key);
    return {
      body: object.body,
      statusCode: 200,
      contentType: THUMBNAIL_CONTENT_TYPE,
      contentLength: object.contentLength,
      totalSize: object.contentLength,
      contentRange: null,
      fileName: `${video.public_id}.jpg`,
    };
  }

  /** Until visibility rules exist (Phase 04), every ready video is reachable by its URL. */
  private async findReady(publicId: string): Promise<Video> {
    const video = await this.videosService.findByPublicId(publicId);
    if (!video || video.status !== VideoStatus.READY) {
      throw new VideoNotFoundException();
    }
    return video;
  }
}
