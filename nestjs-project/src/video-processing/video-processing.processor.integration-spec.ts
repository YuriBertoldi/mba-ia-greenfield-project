import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { MediaService } from '../media/media.service';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { generateTestVideo } from '../test/media-fixtures';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import type { ProcessVideoJobData } from '../videos/video-processing.constants';
import { VideoStatus } from '../videos/video-status.enum';
import { VideosService } from '../videos/videos.service';
import { VideoProcessingProcessor } from './video-processing.processor';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingProcessor (integration: DB + MinIO + ffmpeg)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let storage: StorageService;
  let videosService: VideosService;
  let processor: VideoProcessingProcessor;
  let clip: Buffer;
  let dir: string;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES, { synchronize: false });
    await dataSource.initialize();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(StorageService);
    videosService = new VideosService(dataSource.getRepository(Video));
    processor = new VideoProcessingProcessor(
      videosService,
      storage,
      new MediaService(),
    );
    dir = mkdtempSync(join(tmpdir(), 'processor-spec-'));
    generateTestVideo(join(dir, 'clip.mp4'));
    clip = readFileSync(join(dir, 'clip.mp4'));
  });

  afterAll(async () => {
    for (const key of createdKeys) await storage.deleteObject(key);
    rmSync(dir, { recursive: true, force: true });
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createProcessingVideo(content: Buffer): Promise<Video> {
    const user = await dataSource.getRepository(User).save({
      email: `processor_${Date.now()}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'processor',
      nickname: `processor${Date.now()}`,
      user_id: user.id,
    });
    const video = await videosService.createDraft({
      channelId: channel.id,
      fileName: 'clip.mp4',
      fileSize: content.length,
      contentType: 'video/mp4',
    });
    await storage.putObject(video.storage_key, content, 'video/mp4');
    createdKeys.push(
      video.storage_key,
      `videos/${video.public_id}/thumbnail.jpg`,
    );
    video.status = VideoStatus.PROCESSING;
    return videosService.save(video);
  }

  function jobFor(video: Video): Job<ProcessVideoJobData> {
    return {
      data: { videoId: video.id },
      attemptsStarted: 1,
      opts: { attempts: 3 },
    } as Job<ProcessVideoJobData>;
  }

  it('should make a valid video ready with metadata and a stored thumbnail', async () => {
    const video = await createProcessingVideo(clip);

    await processor.process(jobFor(video));
    const stored = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    const thumbnail = await storage.headObject(
      `videos/${video.public_id}/thumbnail.jpg`,
    );

    expect(stored.status).toBe(VideoStatus.READY);
    expect(stored.duration_seconds).toBeCloseTo(2, 0);
    expect([stored.width, stored.height]).toEqual([320, 240]);
    expect(stored.metadata?.videoCodec).toBe('h264');
    expect(stored.thumbnail_key).toBe(
      `videos/${video.public_id}/thumbnail.jpg`,
    );
    expect(stored.processed_at).toBeInstanceOf(Date);
    expect(thumbnail.size).toBeGreaterThan(0);
    expect(thumbnail.contentType).toBe('image/jpeg');
  });

  it('should mark a non-video file as error without retries', async () => {
    const video = await createProcessingVideo(
      Buffer.from('not a video at all\n'.repeat(100)),
    );

    await expect(processor.process(jobFor(video))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    const stored = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });

    expect(stored.status).toBe(VideoStatus.ERROR);
    expect(stored.processing_error).toEqual(expect.any(String));
  });
});
