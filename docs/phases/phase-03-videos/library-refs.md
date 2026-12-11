---
libs:
  "@aws-sdk/client-s3":
    version: "^3"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-09T20:43:43-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3"
    context7_id: "/websites/aws_amazon_sdk-for-javascript_v3_developer-guide"
    fetched_at: "2026-12-09T20:43:43-03:00"
  "bullmq":
    version: "^6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-09T20:43:43-03:00"
  "@nestjs/bullmq":
    version: "^12"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-09T20:43:43-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T20:43:02-03:00"
---

# Library References — phase-03-videos

Cached Context7 excerpts for the libraries decided in this phase. Fetched through the Context7 HTTP API (`https://context7.com/api/v1/<id>?type=txt&topic=...`), the same index the context7 MCP serves. Versions were confirmed against the npm registry on 2026-12-09 for compatibility with `@nestjs/common ^11` and Node 25 in `nestjs-project/`.

---

## @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner

**Version line:** `^3` (3.1188.x at fetch time; `engines.node >= 20`).
**Decided in:** `phase-03-videos/TD-01` (presigned multipart), `phase-03-videos/TD-02` (AWS SDK v3).
**Context7 IDs:** `/aws/aws-sdk-js-v3`, `/websites/aws_amazon_sdk-for-javascript_v3_developer-guide`, `/websites/aws_amazon_awsjavascriptsdk_v3`.

### 1. Presigning any command (`getSignedUrl`)

```typescript
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const client = new S3Client({ region });
const command = new PutObjectCommand({ Bucket: bucket, Key: key });
const url = await getSignedUrl(client, command, { expiresIn: 3600 });
```

`getSignedUrl` accepts any command instance. For TD-01 the same call is used with `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` (one URL per part), and the client `PUT`s the raw part bytes to it; the response `ETag` header identifies the part for `CompleteMultipartUpload`.

### 2. Multipart lifecycle commands (server side)

- `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `{ UploadId }`
- `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` → presigned (never executed by the API)
- `ListPartsCommand({ Bucket, Key, UploadId, PartNumberMarker?, MaxParts? })` → `{ Parts: [{ PartNumber, ETag, Size }], IsTruncated, NextPartNumberMarker }` — used for resume
- `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`
- `HeadObjectCommand({ Bucket, Key })` → `{ ContentLength, ContentType }` — real size check (TD-10)

S3 limits relevant to TD-10: part size 5MiB–5GiB (last part may be smaller), at most 10,000 parts, object up to 5TiB.

### 3. Range reads (`GetObjectCommand`) — TD-08

```typescript
const response = await client.send(
  new GetObjectCommand({ Bucket, Key, Range: 'bytes=0-1023' }),
);
// response.ContentRange, response.ContentLength, response.AcceptRanges, response.ContentType
// Body must be consumed or destroyed to free the socket.
// In Node.js the Body is a Readable (SdkStreamMixin): pipe it to the HTTP response.
```

### 4. Client configuration for MinIO

```typescript
new S3Client({
  endpoint: 'http://minio:9000', // Compose service name
  region: 'us-east-1',
  forcePathStyle: true,          // MinIO serves buckets as /bucket/key
  credentials: { accessKeyId, secretAccessKey },
});
```

Bucket bootstrap: `HeadBucketCommand` → on `NotFound` run `CreateBucketCommand` (idempotent at startup).

---

## bullmq + @nestjs/bullmq

**Version line:** `bullmq@^6` (6.7.x), `@nestjs/bullmq@^12` (peer `@nestjs/common ^10 || ^11 || ^12`, `bullmq ^3..^6`). `@nestjs/bullmq@11.x` does **not** accept `bullmq@6`, so `^12` is required.
**Decided in:** `phase-03-videos/TD-03`, `phase-03-videos/TD-09`.
**Context7 IDs:** `/taskforcesh/bullmq`, `/nestjs/docs.nestjs.com`.

### 1. Root connection from config

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: {
      host: configService.get('QUEUE_HOST'),
      port: configService.get('QUEUE_PORT'),
    },
  }),
  inject: [ConfigService],
});
```

(In this project the factory injects the `queueConfig.KEY` namespace instead of `ConfigService`, per the inherited `registerAs` convention.) The root options also accept `prefix`, which isolates key spaces (used to keep test queues apart from the Compose worker).

### 2. Registering and injecting a queue (producer)

```typescript
BullModule.registerQueue({ name: 'video-processing' });

@Injectable()
export class VideoProcessingProducer {
  constructor(@InjectQueue('video-processing') private queue: Queue) {}
}
```

### 3. Processor (consumer)

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('video-processing')
class VideoProcessingProcessor extends WorkerHost {
  async process(job: Job<any, any, string>): Promise<any> {
    // do the work; throw to fail the attempt
  }

  @OnWorkerEvent('failed')
  onFailed() {}
}
```

The processor class must be registered as a provider of a module that imports the queue registration (here: `WorkerModule`, never `AppModule`).

### 4. Retries, backoff and permanent failures — TD-09

```typescript
await queue.add('process', data, {
  jobId: videoId,                        // deduplicates repeated completes
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
});

import { UnrecoverableError } from 'bullmq';
throw new UnrecoverableError('No video stream'); // moves the job to failed without retries
```

`job.attemptsMade` / `job.opts.attempts` tell the processor whether the current failure is the final one (used to set `status = error`).
