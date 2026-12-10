import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import { createE2eApp, createUserAndLogin, getDataSource } from './e2e-app';
import { responseBody } from './response-body';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

interface StartUploadBody {
  video: { id: string; publicId: string; status: string };
  upload: { partSize: number; partCount: number; maxPartsPerRequest: number };
}

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let ownerToken: string;
  let otherToken: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = getDataSource(app);
  }, 60000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    ownerToken = await createUserAndLogin(app, 'owner@example.com');
    otherToken = await createUserAndLogin(app, 'other@example.com');
  });

  function startUpload(
    body: Record<string, unknown>,
    token: string | null = ownerToken,
  ): request.Test {
    const req = request(app.getHttpServer()).post('/videos').send(body);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  describe('POST /videos', () => {
    const tenGib = {
      fileName: 'ferias.mp4',
      fileSize: 10 * GIB,
      contentType: 'video/mp4',
    };

    it('should pre-register a 10GiB draft and return the part layout', async () => {
      const res = await startUpload(tenGib).expect(201);
      const body = responseBody<StartUploadBody>(res);

      expect(body.video.status).toBe('draft');
      expect(body.video.publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(body.upload).toEqual({
        partSize: 64 * MIB,
        partCount: 160,
        maxPartsPerRequest: 100,
      });
      const stored = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: body.video.id });
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.upload_id).toEqual(expect.any(String));
    });

    it('should reject a file larger than 10GiB', async () => {
      const res = await startUpload({
        ...tenGib,
        fileSize: 10 * GIB + 1,
      }).expect(400);

      expect(responseBody(res).error).toBe('VALIDATION_ERROR');
    });

    it('should reject a non-video content type', async () => {
      const res = await startUpload({
        ...tenGib,
        contentType: 'image/png',
      }).expect(400);

      expect(responseBody(res).error).toBe('VALIDATION_ERROR');
    });

    it('should require authentication', async () => {
      await startUpload(tenGib, null).expect(401);
    });

    it('should create the draft in the caller channel only', async () => {
      await startUpload(tenGib, otherToken).expect(201);

      expect(await dataSource.getRepository(Video).count()).toBe(1);
    });
  });
});
