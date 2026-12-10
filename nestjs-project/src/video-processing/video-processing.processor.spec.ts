import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import {
  MediaInputInvalidException,
  MediaProcessingException,
} from '../media/media.exceptions';
import { MediaService } from '../media/media.service';
import { StorageService } from '../storage/storage.service';
import type { MockOf } from '../test/mock-of';
import type { Video } from '../videos/entities/video.entity';
import type { ProcessVideoJobData } from '../videos/video-processing.constants';
import { VideoStatus } from '../videos/video-status.enum';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingProcessor } from './video-processing.processor';

function buildJob(
  attemptsStarted: number,
  attempts = 3,
): Job<ProcessVideoJobData> {
  return {
    data: { videoId: 'video-1' },
    attemptsStarted,
    opts: { attempts },
  } as Job<ProcessVideoJobData>;
}

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  let videosService: MockOf<
    Pick<VideosService, 'findById' | 'markReady' | 'markError'>
  >;
  let storageService: MockOf<
    Pick<StorageService, 'presignGetObject' | 'putObject'>
  >;
  let mediaService: MockOf<Pick<MediaService, 'probe' | 'captureThumbnail'>>;
  const probe = {
    durationSeconds: 20,
    width: 320,
    height: 240,
    metadata: {
      formatName: 'mp4',
      bitRate: 1000,
      videoCodec: 'h264',
      audioCodec: 'aac',
      frameRate: 30,
    },
  };

  function videoWithStatus(status: VideoStatus): Video {
    return {
      id: 'video-1',
      public_id: 'aB3dE5fG7hJ',
      storage_key: 'videos/aB3dE5fG7hJ/original',
      status,
    } as Video;
  }

  beforeEach(async () => {
    videosService = {
      findById: jest
        .fn()
        .mockResolvedValue(videoWithStatus(VideoStatus.PROCESSING)),
      markReady: jest.fn(),
      markError: jest.fn(),
    };
    storageService = {
      presignGetObject: jest.fn().mockResolvedValue('http://minio:9000/signed'),
      putObject: jest.fn(),
    };
    mediaService = {
      probe: jest.fn().mockResolvedValue(probe),
      captureThumbnail: jest.fn().mockResolvedValue(Buffer.from([0xff])),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        { provide: MediaService, useValue: mediaService },
      ],
    }).compile();
    processor = moduleRef.get(VideoProcessingProcessor);
  });

  it('should store the thumbnail taken at 10% and mark the video ready', async () => {
    await processor.process(buildJob(1));

    expect(mediaService.captureThumbnail).toHaveBeenCalledWith(
      'http://minio:9000/signed',
      2,
    );
    expect(storageService.putObject).toHaveBeenCalledWith(
      'videos/aB3dE5fG7hJ/thumbnail.jpg',
      expect.any(Buffer) as Buffer,
      'image/jpeg',
    );
    expect(videosService.markReady).toHaveBeenCalledWith('video-1', {
      ...probe,
      thumbnailKey: 'videos/aB3dE5fG7hJ/thumbnail.jpg',
    });
  });

  it('should skip a video that is already ready', async () => {
    videosService.findById.mockResolvedValue(
      videoWithStatus(VideoStatus.READY),
    );

    await processor.process(buildJob(2));

    expect(mediaService.probe).not.toHaveBeenCalled();
  });

  it('should fail without retries when the video no longer exists', async () => {
    videosService.findById.mockResolvedValue(null);

    await expect(processor.process(buildJob(1))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('should mark error and stop retrying on an invalid media file', async () => {
    mediaService.probe.mockRejectedValue(
      new MediaInputInvalidException('The file has no video stream'),
    );

    await expect(processor.process(buildJob(1))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(videosService.markError).toHaveBeenCalledWith(
      'video-1',
      'The file has no video stream',
    );
  });

  it('should rethrow a transient failure without marking error before the last attempt', async () => {
    mediaService.probe.mockRejectedValue(
      new MediaProcessingException('connection reset'),
    );

    await expect(processor.process(buildJob(1))).rejects.toBeInstanceOf(
      MediaProcessingException,
    );
    expect(videosService.markError).not.toHaveBeenCalled();
  });

  it('should mark error when the last attempt fails', async () => {
    mediaService.probe.mockRejectedValue(
      new MediaProcessingException('connection reset'),
    );

    await expect(processor.process(buildJob(3))).rejects.toBeInstanceOf(
      MediaProcessingException,
    );
    expect(videosService.markError).toHaveBeenCalledWith(
      'video-1',
      'connection reset',
    );
  });
});
