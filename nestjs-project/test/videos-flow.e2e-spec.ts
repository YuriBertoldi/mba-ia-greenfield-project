import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateTestVideo } from '../src/test/media-fixtures';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-processing.constants';
import { WorkerModule } from '../src/worker.module';
import { createE2eApp, createUserAndLogin, getDataSource } from './e2e-app';
import { responseBody } from './response-body';

// Own key space: this suite runs its own worker, isolated from the Compose `video-worker`.
process.env.QUEUE_PREFIX = 'streamtube-e2e-flow';

const PROCESSING_TIMEOUT_MS = 60000;

interface VideoBody {
  id: string;
  publicId: string;
  status: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
  streamUrl: string;
  downloadUrl: string;
}

function binaryParser(
  res: request.Response,
  callback: (error: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

describe('Video upload → processing → delivery (e2e flow)', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let dataSource: DataSource;
  let queue: Queue;
  let token: string;
  let clip: Buffer;
  let dir: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = getDataSource(app);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    await queue.obliterate({ force: true });
    // The real worker process, in-process: consumes the queue through Redis.
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    dir = mkdtempSync(join(tmpdir(), 'videos-flow-'));
    generateTestVideo(join(dir, 'clip.mp4'));
    clip = readFileSync(join(dir, 'clip.mp4'));
  });

  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    token = await createUserAndLogin(app, 'flow@example.com');
  });

  function api(): ReturnType<typeof request> {
    return request(app.getHttpServer());
  }

  async function waitForTerminalStatus(publicId: string): Promise<VideoBody> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      const video = responseBody<VideoBody>(
        await api()
          .get(`/videos/${publicId}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200),
      );
      if (video.status === 'ready' || video.status === 'error') return video;
      if (Date.now() > deadline) {
        throw new Error(`Video still ${video.status} after the timeout`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  it('should upload in parts, process, then stream and download the video', async () => {
    // 1. Pre-register: the API returns the part layout.
    const started = responseBody<{
      video: VideoBody;
      upload: { partCount: number };
    }>(
      await api()
        .post('/videos')
        .set('Authorization', `Bearer ${token}`)
        .send({
          fileName: 'clip.mp4',
          fileSize: clip.length,
          contentType: 'video/mp4',
        })
        .expect(201),
    );
    const { publicId } = started.video;
    expect(started.upload.partCount).toBe(1);

    // 2. Bytes go straight to the storage through the presigned URL.
    const signed = responseBody<{ parts: { url: string }[] }>(
      await api()
        .post(`/videos/${publicId}/upload/parts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ partNumbers: [1] })
        .expect(200),
    );
    const put = await fetch(signed.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(clip),
    });
    expect(put.status).toBe(200);

    // 3. Complete → processing → the worker makes it ready.
    await api()
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, etag: put.headers.get('etag') }] })
      .expect(202);
    const ready = await waitForTerminalStatus(publicId);

    expect(ready.status).toBe('ready');
    expect(ready.durationSeconds).toBeGreaterThan(0);
    expect([ready.width, ready.height]).toEqual([320, 240]);
    expect(ready.thumbnailUrl).toBe(`/videos/${publicId}/thumbnail`);

    // 4. Public delivery: thumbnail, ranged stream and full download.
    const thumbnail = await api()
      .get(ready.thumbnailUrl!)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(thumbnail.headers['content-type']).toBe('image/jpeg');
    expect([...(thumbnail.body as Buffer).subarray(0, 3)]).toEqual([
      0xff, 0xd8, 0xff,
    ]);

    const stream = await api()
      .get(ready.streamUrl)
      .set('Range', 'bytes=0-1023')
      .buffer(true)
      .parse(binaryParser)
      .expect(206);
    expect(Buffer.compare(stream.body as Buffer, clip.subarray(0, 1024))).toBe(
      0,
    );

    const download = await api()
      .get(ready.downloadUrl)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(Buffer.compare(download.body as Buffer, clip)).toBe(0);
  });
});
