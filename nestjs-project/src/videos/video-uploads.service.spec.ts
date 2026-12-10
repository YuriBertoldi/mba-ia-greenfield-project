import { Test } from '@nestjs/testing';
import { ChannelNotFoundException } from '../channels/channels.exceptions';
import type { Channel } from '../channels/entities/channel.entity';
import { ChannelsService } from '../channels/channels.service';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import type { MockOf } from '../test/mock-of';
import type { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoProcessingProducer } from './video-processing.producer';
import { VideoUploadsService } from './video-uploads.service';
import { InvalidUploadPartsException } from '../storage/storage.exceptions';
import {
  UploadSizeMismatchException,
  UploadTooLargeException,
  VideoNotFoundException,
  VideoUploadNotInProgressException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-1',
    public_id: 'aB3dE5fG7hJ',
    channel_id: 'channel-1',
    title: 'ferias',
    status: VideoStatus.DRAFT,
    original_file_name: 'ferias.mp4',
    content_type: 'video/mp4',
    size_bytes: 10 * GIB,
    storage_key: 'videos/aB3dE5fG7hJ/original',
    upload_id: null,
    thumbnail_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    metadata: null,
    processing_error: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as Video;
}

describe('VideoUploadsService', () => {
  let service: VideoUploadsService;
  let videosService: MockOf<
    Pick<
      VideosService,
      'createDraft' | 'save' | 'update' | 'findOwnedByPublicId'
    >
  >;
  let channelsService: MockOf<Pick<ChannelsService, 'findByUserId'>>;
  let storageService: MockOf<
    Pick<
      StorageService,
      | 'createMultipartUpload'
      | 'presignUploadPart'
      | 'listUploadedParts'
      | 'completeMultipartUpload'
      | 'headObject'
      | 'deleteObject'
    >
  > & { presignedUrlExpirationSeconds: number };
  let producer: MockOf<Pick<VideoProcessingProducer, 'enqueue'>>;

  beforeEach(async () => {
    videosService = {
      createDraft: jest.fn(),
      save: jest.fn((video: Video) => Promise.resolve(video)),
      update: jest.fn(),
      findOwnedByPublicId: jest.fn(),
    };
    channelsService = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-1' } as Channel),
    };
    storageService = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadPart: jest.fn(),
      listUploadedParts: jest.fn(),
      completeMultipartUpload: jest.fn(),
      headObject: jest.fn(),
      deleteObject: jest.fn(),
      presignedUrlExpirationSeconds: 3600,
    };
    producer = { enqueue: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        { provide: VideoProcessingProducer, useValue: producer },
        { provide: VideosService, useValue: videosService },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        {
          provide: videoConfig.KEY,
          useValue: {
            uploadMaxSizeBytes: 10 * GIB,
            uploadPartSizeBytes: 64 * MIB,
            processingAttempts: 3,
            processingBackoffMs: 5000,
          },
        },
      ],
    }).compile();
    service = moduleRef.get(VideoUploadsService);
  });

  describe('startUpload', () => {
    const dto = {
      fileName: 'ferias.mp4',
      fileSize: 10 * GIB,
      contentType: 'video/mp4',
    };

    it('should split 10GiB into 160 parts of 64MiB and store the upload id', async () => {
      videosService.createDraft.mockResolvedValue(buildVideo());

      const result = await service.startUpload('user-1', dto);

      expect(result.upload).toEqual({
        partSize: 64 * MIB,
        partCount: 160,
        maxPartsPerRequest: 100,
      });
      expect(storageService.createMultipartUpload).toHaveBeenCalledWith(
        'videos/aB3dE5fG7hJ/original',
        'video/mp4',
      );
      const saved = videosService.save.mock.calls[0] as [Video];
      expect(saved[0].upload_id).toBe('upload-1');
      expect(result.video.status).toBe(VideoStatus.DRAFT);
    });

    it('should reject a size above the configured limit before touching the DB', async () => {
      await expect(
        service.startUpload('user-1', { ...dto, fileSize: 10 * GIB + 1 }),
      ).rejects.toBeInstanceOf(UploadTooLargeException);
      expect(videosService.createDraft).not.toHaveBeenCalled();
    });

    it('should fail with CHANNEL_NOT_FOUND when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(service.startUpload('user-1', dto)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
    });

    it('should mark the draft as error when the storage refuses the upload', async () => {
      videosService.createDraft.mockResolvedValue(buildVideo());
      storageService.createMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(service.startUpload('user-1', dto)).rejects.toThrow(
        'storage down',
      );
      expect(videosService.update).toHaveBeenCalledWith(
        'video-1',
        expect.objectContaining({
          status: VideoStatus.ERROR,
        }) as Partial<Video>,
      );
    });
  });

  describe('signParts', () => {
    it('should sign each requested part of the owner draft', async () => {
      videosService.findOwnedByPublicId.mockResolvedValue(
        buildVideo({ upload_id: 'upload-1' }),
      );
      storageService.presignUploadPart.mockImplementation(
        (_key: string, _uploadId: string, part: number) =>
          Promise.resolve(`http://minio:9000/part-${part}`),
      );

      const result = await service.signParts('user-1', 'aB3dE5fG7hJ', [2, 1]);

      expect(result.parts).toEqual([
        { partNumber: 1, url: 'http://minio:9000/part-1' },
        { partNumber: 2, url: 'http://minio:9000/part-2' },
      ]);
      expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now());
    });

    it.each([[0], [161]])(
      'should reject part number %i outside 1..160',
      async (partNumber) => {
        videosService.findOwnedByPublicId.mockResolvedValue(
          buildVideo({ upload_id: 'upload-1' }),
        );

        await expect(
          service.signParts('user-1', 'aB3dE5fG7hJ', [partNumber]),
        ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      },
    );

    it('should hide videos the caller does not own', async () => {
      videosService.findOwnedByPublicId.mockResolvedValue(null);

      await expect(
        service.signParts('user-2', 'aB3dE5fG7hJ', [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should refuse when the video is no longer a draft', async () => {
      videosService.findOwnedByPublicId.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.signParts('user-1', 'aB3dE5fG7hJ', [1]),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });
  });

  describe('completeUpload', () => {
    const parts = [{ partNumber: 1, etag: '"etag-1"' }];

    function ownDraft(): Video {
      const video = buildVideo({ upload_id: 'upload-1', size_bytes: 16 });
      videosService.findOwnedByPublicId.mockResolvedValue(video);
      return video;
    }

    it('should move the video to processing and enqueue it', async () => {
      ownDraft();
      storageService.headObject.mockResolvedValue({
        size: 16,
        contentType: 'video/mp4',
      });

      const result = await service.completeUpload(
        'user-1',
        'aB3dE5fG7hJ',
        parts,
      );

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/aB3dE5fG7hJ/original',
        'upload-1',
        parts,
      );
      expect(producer.enqueue).toHaveBeenCalledWith('video-1');
    });

    it('should delete the object and mark error when the size differs', async () => {
      const video = ownDraft();
      storageService.headObject.mockResolvedValue({
        size: 15,
        contentType: 'video/mp4',
      });

      await expect(
        service.completeUpload('user-1', 'aB3dE5fG7hJ', parts),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);
      expect(storageService.deleteObject).toHaveBeenCalledWith(
        'videos/aB3dE5fG7hJ/original',
      );
      expect(video.status).toBe(VideoStatus.ERROR);
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should keep the draft when the storage rejects the parts', async () => {
      const video = ownDraft();
      storageService.completeMultipartUpload.mockRejectedValue(
        new InvalidUploadPartsException(),
      );

      await expect(
        service.completeUpload('user-1', 'aB3dE5fG7hJ', parts),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(video.status).toBe(VideoStatus.DRAFT);
      expect(videosService.save).not.toHaveBeenCalled();
    });

    it('should refuse a video that is already processing', async () => {
      videosService.findOwnedByPublicId.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.completeUpload('user-1', 'aB3dE5fG7hJ', parts),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });
  });
});
