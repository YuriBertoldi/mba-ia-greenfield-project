import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-processing.constants';
import { VideoStatus } from '../src/videos/video-status.enum';
import { randomBytes } from 'node:crypto';
import { createE2eApp, createUserAndLogin, getDataSource } from './e2e-app';
import { responseBody } from './response-body';

// Own key space: the Compose worker never consumes the jobs of this suite.
process.env.QUEUE_PREFIX = 'streamtube-e2e-videos';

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
  let queue: Queue;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = getDataSource(app);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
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

  async function startSmallUpload(
    bytes: Buffer,
    token = ownerToken,
  ): Promise<StartUploadBody> {
    const res = await startUpload(
      {
        fileName: 'clip.mp4',
        fileSize: bytes.length,
        contentType: 'video/mp4',
      },
      token,
    ).expect(201);
    return responseBody<StartUploadBody>(res);
  }

  function signParts(
    publicId: string,
    partNumbers: unknown[],
    token = ownerToken,
  ): request.Test {
    return request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ partNumbers });
  }

  async function putPart(url: string, bytes: Buffer): Promise<string> {
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(bytes),
    });
    expect(response.status).toBe(200);
    return response.headers.get('etag') ?? '';
  }

  describe('upload parts', () => {
    const bytes = Buffer.from('fake video bytes');

    it('should sign a part, accept the PUT in the storage and list it', async () => {
      const { video } = await startSmallUpload(bytes);

      const signed = responseBody<{
        parts: { partNumber: number; url: string }[];
        expiresAt: string;
      }>(await signParts(video.publicId, [1]).expect(200));
      const etag = await putPart(signed.parts[0].url, bytes);
      const listed = responseBody<{
        parts: { partNumber: number; etag: string; size: number }[];
      }>(
        await request(app.getHttpServer())
          .get(`/videos/${video.publicId}/upload/parts`)
          .set('Authorization', `Bearer ${ownerToken}`)
          .expect(200),
      );

      expect(listed.parts).toEqual([
        { partNumber: 1, etag, size: bytes.length },
      ]);
    });

    it('should reject part numbers outside 1..partCount', async () => {
      const { video } = await startSmallUpload(bytes);

      const zero = await signParts(video.publicId, [0]).expect(400);
      const above = await signParts(video.publicId, [2]).expect(400);

      expect(responseBody(zero).error).toBe('INVALID_UPLOAD_PARTS');
      expect(responseBody(above).error).toBe('INVALID_UPLOAD_PARTS');
    });

    it('should answer 404 to a user who does not own the video', async () => {
      const { video } = await startSmallUpload(bytes);

      const res = await signParts(video.publicId, [1], otherToken).expect(404);

      expect(responseBody(res).error).toBe('VIDEO_NOT_FOUND');
    });

    it('should answer 409 when the video is not a draft anymore', async () => {
      const { video } = await startSmallUpload(bytes);
      await dataSource
        .getRepository(Video)
        .update({ id: video.id }, { status: VideoStatus.PROCESSING });

      const res = await signParts(video.publicId, [1]).expect(409);

      expect(responseBody(res).error).toBe('VIDEO_UPLOAD_NOT_IN_PROGRESS');
    });
  });

  describe('POST /videos/:publicId/upload/complete', () => {
    const bytes = Buffer.from('complete video bytes');

    async function uploadAllParts(
      content: Buffer,
      declaredSize = content.length,
    ): Promise<{ publicId: string; id: string; etag: string }> {
      const res = await startUpload({
        fileName: 'clip.mp4',
        fileSize: declaredSize,
        contentType: 'video/mp4',
      }).expect(201);
      const { video } = responseBody<StartUploadBody>(res);
      const signed = responseBody<{ parts: { url: string }[] }>(
        await signParts(video.publicId, [1]).expect(200),
      );
      const etag = await putPart(signed.parts[0].url, content);
      return { publicId: video.publicId, id: video.id, etag };
    }

    function complete(
      publicId: string,
      parts: { partNumber: number; etag: string }[],
    ): request.Test {
      return request(app.getHttpServer())
        .post(`/videos/${publicId}/upload/complete`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ parts });
    }

    it('should accept the upload, mark it processing and enqueue one job', async () => {
      const { publicId, id, etag } = await uploadAllParts(bytes);

      const res = await complete(publicId, [{ partNumber: 1, etag }]).expect(
        202,
      );
      const job = await queue.getJob(id);

      expect(responseBody(res).status).toBe('processing');
      expect(job?.name).toBe('process-video');
      expect(job?.data).toEqual({ videoId: id });
    });

    it('should answer 409 to a second completion without a second job', async () => {
      const { publicId, etag } = await uploadAllParts(bytes);
      await complete(publicId, [{ partNumber: 1, etag }]).expect(202);

      const res = await complete(publicId, [{ partNumber: 1, etag }]).expect(
        409,
      );

      expect(responseBody(res).error).toBe('VIDEO_UPLOAD_NOT_IN_PROGRESS');
      expect(await queue.getJobCountByTypes('waiting', 'delayed')).toBe(1);
    });

    it('should reject an invalid ETag and keep the draft', async () => {
      const { publicId, id } = await uploadAllParts(bytes);

      const res = await complete(publicId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]).expect(400);
      const stored = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id });

      expect(responseBody(res).error).toBe('INVALID_UPLOAD_PARTS');
      expect(stored.status).toBe(VideoStatus.DRAFT);
    });

    it('should reject a stored size different from the declared one', async () => {
      const { publicId, id, etag } = await uploadAllParts(
        bytes,
        bytes.length + 10,
      );

      const res = await complete(publicId, [{ partNumber: 1, etag }]).expect(
        422,
      );
      const stored = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id });

      expect(responseBody(res).error).toBe('UPLOAD_SIZE_MISMATCH');
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(await queue.getJob(id)).toBeUndefined();
    });
  });

  describe('GET /videos/:publicId', () => {
    async function createDraft(): Promise<StartUploadBody['video']> {
      const res = await startUpload({
        fileName: 'Minhas Férias.final.mp4',
        fileSize: 2048,
        contentType: 'video/mp4',
      }).expect(201);
      return responseBody<StartUploadBody>(res).video;
    }

    function getVideo(publicId: string, token: string | null): request.Test {
      const req = request(app.getHttpServer()).get(`/videos/${publicId}`);
      return token ? req.set('Authorization', `Bearer ${token}`) : req;
    }

    it('should return the video and its status to the owner', async () => {
      const draft = await createDraft();

      const body = responseBody(
        await getVideo(draft.publicId, ownerToken).expect(200),
      );

      expect(body).toEqual(
        expect.objectContaining({
          publicId: draft.publicId,
          title: 'Minhas Férias.final',
          status: 'draft',
          sizeBytes: 2048,
          durationSeconds: null,
          width: null,
          height: null,
          processingError: null,
          streamUrl: `/videos/${draft.publicId}/stream`,
          downloadUrl: `/videos/${draft.publicId}/download`,
          thumbnailUrl: null,
        }),
      );
    });

    it('should answer 404 to another authenticated user', async () => {
      const draft = await createDraft();

      const res = await getVideo(draft.publicId, otherToken).expect(404);

      expect(responseBody(res).error).toBe('VIDEO_NOT_FOUND');
    });

    it('should require authentication', async () => {
      const draft = await createDraft();

      await getVideo(draft.publicId, null).expect(401);
    });
  });

  /** Uploads `content` through the API and marks it ready (processing is covered by videos-flow). */
  async function createReadyVideo(
    content: Buffer,
    fileName = 'clip.mp4',
  ): Promise<string> {
    const started = responseBody<StartUploadBody>(
      await startUpload({
        fileName,
        fileSize: content.length,
        contentType: 'video/mp4',
      }).expect(201),
    );
    const { publicId, id } = started.video;
    const signed = responseBody<{ parts: { url: string }[] }>(
      await signParts(publicId, [1]).expect(200),
    );
    const etag = await putPart(signed.parts[0].url, content);
    await request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ parts: [{ partNumber: 1, etag }] })
      .expect(202);

    const thumbnailKey = `videos/${publicId}/thumbnail.jpg`;
    await app
      .get(StorageService)
      .putObject(
        thumbnailKey,
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        'image/jpeg',
      );
    await dataSource
      .getRepository(Video)
      .update(
        { id },
        { status: VideoStatus.READY, thumbnail_key: thumbnailKey },
      );
    return publicId;
  }

  function binaryParser(
    res: request.Response,
    callback: (error: Error | null, body: Buffer) => void,
  ): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => callback(null, Buffer.concat(chunks)));
  }

  function getBinary(path: string, range?: string): request.Test {
    const req = request(app.getHttpServer())
      .get(path)
      .buffer(true)
      .parse(binaryParser);
    return range ? req.set('Range', range) : req;
  }

  describe('GET /videos/:publicId/stream', () => {
    const content = randomBytes(4096);

    it('should answer a Range with 206 and exactly those bytes, without a token', async () => {
      const publicId = await createReadyVideo(content);

      const res = await getBinary(
        `/videos/${publicId}/stream`,
        'bytes=0-1023',
      ).expect(206);

      expect(res.headers['content-range']).toBe(
        `bytes 0-1023/${content.length}`,
      );
      expect(res.headers['content-length']).toBe('1024');
      expect(res.headers['content-type']).toBe('video/mp4');
      expect(
        Buffer.compare(res.body as Buffer, content.subarray(0, 1024)),
      ).toBe(0);
    });

    it('should serve the whole video with 200 when there is no Range', async () => {
      const publicId = await createReadyVideo(content);

      const res = await getBinary(`/videos/${publicId}/stream`).expect(200);

      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(Buffer.compare(res.body as Buffer, content)).toBe(0);
    });

    it('should answer 416 to a range starting at the end of the file', async () => {
      const publicId = await createReadyVideo(content);

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .set('Range', `bytes=${content.length}-`)
        .expect(416);

      expect(res.headers['content-range']).toBe(`bytes */${content.length}`);
      expect(responseBody(res).error).toBe('RANGE_NOT_SATISFIABLE');
    });

    it('should answer 404 while the video is processing', async () => {
      const publicId = await createReadyVideo(content);
      await dataSource
        .getRepository(Video)
        .update({ public_id: publicId }, { status: VideoStatus.PROCESSING });

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .expect(404);

      expect(responseBody(res).error).toBe('VIDEO_NOT_FOUND');
    });
  });

  describe('GET /videos/:publicId/thumbnail', () => {
    it('should serve the JPEG thumbnail of a ready video', async () => {
      const publicId = await createReadyVideo(randomBytes(64));

      const res = await getBinary(`/videos/${publicId}/thumbnail`).expect(200);

      expect(res.headers['content-type']).toBe('image/jpeg');
      expect([...(res.body as Buffer).subarray(0, 3)]).toEqual([
        0xff, 0xd8, 0xff,
      ]);
    });
  });

  describe('GET /videos/:publicId/download', () => {
    const content = randomBytes(3000);

    it('should download the whole original file as an attachment', async () => {
      const publicId = await createReadyVideo(content, 'Minhas Férias.mp4');

      const res = await getBinary(`/videos/${publicId}/download`).expect(200);

      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="Minhas F_rias.mp4"; filename*=UTF-8''Minhas%20F%C3%A9rias.mp4`,
      );
      expect(Buffer.compare(res.body as Buffer, content)).toBe(0);
    });

    it('should resume a download with a Range', async () => {
      const publicId = await createReadyVideo(content);

      const res = await getBinary(
        `/videos/${publicId}/download`,
        'bytes=1000-',
      ).expect(206);

      expect(res.headers['content-range']).toBe(`bytes 1000-2999/3000`);
      expect(Buffer.compare(res.body as Buffer, content.subarray(1000))).toBe(
        0,
      );
    });
  });
});
