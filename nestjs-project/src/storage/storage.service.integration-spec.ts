import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { InvalidUploadPartsException } from './storage.exceptions';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const FIVE_MIB = 5 * 1024 * 1024;

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

describe('StorageService (integration, real MinIO)', () => {
  let storage: StorageService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(StorageService);
  });

  function newKey(): string {
    return `tests/${randomUUID()}/original`;
  }

  async function putPart(url: string, body: Buffer): Promise<string> {
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(response.status).toBe(200);
    return response.headers.get('etag') ?? '';
  }

  it('should upload parts via presigned URLs, list and complete them', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const first = Buffer.alloc(FIVE_MIB, 1);
    const second = Buffer.from('tail-bytes');

    const etag1 = await putPart(
      await storage.presignUploadPart(key, uploadId, 1),
      first,
    );
    const etag2 = await putPart(
      await storage.presignUploadPart(key, uploadId, 2),
      second,
    );

    const parts = await storage.listUploadedParts(key, uploadId);
    expect(parts.map((p) => [p.partNumber, p.size])).toEqual([
      [1, FIVE_MIB],
      [2, second.length],
    ]);

    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etag2 },
      { partNumber: 1, etag: etag1 },
    ]);
    const head = await storage.headObject(key);
    expect(head.size).toBe(FIVE_MIB + second.length);
    expect(head.contentType).toBe('video/mp4');

    await storage.deleteObject(key);
  });

  it('should translate an invalid ETag on complete into InvalidUploadPartsException', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    await putPart(
      await storage.presignUploadPart(key, uploadId, 1),
      Buffer.from('x'),
    );

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]),
    ).rejects.toBeInstanceOf(InvalidUploadPartsException);

    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should return a byte range of an object', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('0123456789'), 'text/plain');

    const object = await storage.getObject(key, 'bytes=2-5');

    expect(object.contentLength).toBe(4);
    expect(object.contentRange).toBe('bytes 2-5/10');
    expect((await readAll(object.body)).toString()).toBe('2345');
    await storage.deleteObject(key);
  });

  it('should serve an object through a presigned GET URL', async () => {
    const key = newKey();
    await storage.putObject(key, Buffer.from('hello'), 'text/plain');

    const response = await fetch(await storage.presignGetObject(key));

    expect(await response.text()).toBe('hello');
    await storage.deleteObject(key);
  });
});
