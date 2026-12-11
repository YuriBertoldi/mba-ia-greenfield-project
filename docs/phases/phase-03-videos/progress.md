# phase-03-videos — Progress

**Status:** completed
**SIs:** 14/14 completed

### SI-03.1 — Correção da baseline de qualidade (migrations spec + lint)
- **Status:** completed
- **Tests:** 2/2 passing (migrations.integration-spec.ts, run twice in a row); full suite 144/144 unit+integration, 52/52 e2e; `npm run lint` 0 errors (was 150)
- **Observations:**
  - The spec dropped tables in parallel and left `verification_tokens_type_enum` behind, so a second run failed and the parallel DROPs could hang Jest. It now recreates the `public` schema sequentially and reinstalls `uuid-ossp`.
  - Lint fixed without touching `eslint.config.mjs`: `MockOf<T>` (`src/test/mock-of.ts`) replaces `jest.Mocked<T>` in unit specs (avoids `unbound-method`); `responseBody<T>()` (`test/response-body.ts`) types supertest bodies; Mailpit helpers got typed responses; `as any` fixtures cast to their entity types.

### SI-03.2 — Infraestrutura: MinIO, Redis, worker e configuração
- **Status:** completed
- **Tests:** 13/13 passing (env.validation.integration-spec.ts); e2e 52/52
- **Observations:**
  - Official `minio/minio` image is no longer published; Compose uses `cgr.dev/chainguard/minio` (distroless, no shell) — the bucket is created idempotently by `StorageService.onModuleInit` instead of an init container.
  - `@nestjs/bullmq@12` is required for `bullmq@6` (v11 peer-depends on bullmq 5).
  - Worker builds with `tsconfig.worker.json` into `dist-worker/` so it does not collide with the API's watch build in `dist/`.

### SI-03.3 — Entidade `Video` e migration `CreateVideos`
- **Status:** completed
- **Tests:** 7/7 passing (video.entity.integration-spec.ts, migrations.integration-spec.ts — run twice in a row); full suite green
- **Observations:**
  - Migration generated with `migration:generate` (not hand-written); revert covers the table and the `videos_status_enum` type.
  - `Channel` now declares `@OneToMany(() => Video)`; every test DataSource entity array gained `Video`, and `VideosModule` registers the entity via `forFeature` so `autoLoadEntities` resolves `Channel#videos` at runtime.
  - `size_bytes` is `bigint` with a transformer to `number` (10GiB < 2^53).

### SI-03.4 — `StorageModule` (cliente S3 para MinIO)
- **Status:** completed
- **Tests:** 4/4 passing (storage.service.integration-spec.ts against real MinIO)
- **Observations:**
  - Two S3Clients: INTERNAL (commands) and PUBLIC_SIGNER (only signs client-facing URLs), both `forcePathStyle`.
  - S3 `InvalidPart`/`InvalidPartOrder`/`EntityTooSmall`/`NoSuchUpload` map to `InvalidUploadPartsException` (400).

### SI-03.5 — Identificador público e criação do rascunho
- **Status:** completed
- **Tests:** 15/15 passing (public-id.util.spec.ts, videos.service.spec.ts, videos.service.integration-spec.ts)
- **Observations:**
  - Plan correction: `randomBytes(9)` encodes to 12 base64url characters, not 11; implemented with `randomBytes(8)` (64 bits, exactly 11 characters) and fixed the plan text.
  - Collision retry is proven against the real unique index (integration test forces a repeated id).

### SI-03.6 — `POST /videos`: pré-cadastro e início do upload
- **Status:** completed
- **Tests:** unit/integration 49/49 in videos+channels (video-uploads.service.spec.ts, upload-layout.util.spec.ts, videos.module.spec.ts, channels.service.integration-spec.ts); e2e 5/5 (test/videos.e2e-spec.ts)
- **Observations:**
  - `computeUploadLayout` grows the part size only if the configured size would exceed the S3 limit of 10,000 parts (never for the 10GiB default).
  - A storage failure while opening the multipart marks the fresh draft as `error` before rethrowing.
  - Shared e2e bootstrap in `test/e2e-app.ts` (`createE2eApp`, `createUserAndLogin` — real `/auth/login`).

### SI-03.7 — URLs de partes e retomada do upload
- **Status:** completed
- **Tests:** unit 9/9 (video-uploads.service.spec.ts); e2e 9/9 (test/videos.e2e-spec.ts: sign → real PUT to MinIO → list)
- **Observations:**
  - The DTO only checks shape (1–100 unique integers); the range `1..partCount` is checked in the service against the upload layout so it maps to `INVALID_UPLOAD_PARTS`.
  - Presigned URLs are signed with `STORAGE_PUBLIC_ENDPOINT` (defaults to `http://minio:9000`, reachable by the tests from inside the container).

### SI-03.8 — Conclusão do upload e enfileiramento do processamento
- **Status:** completed
- **Tests:** unit/integration 17/17 (video-uploads.service.spec.ts, video-processing.producer.integration-spec.ts on real Redis, queue.module.spec.ts, videos.module.spec.ts); e2e 13/13 videos, 65/65 total
- **Observations:**
  - `@nestjs/bullmq@12` ships ESM only: Node 25 loads it at runtime (`require(esm)`), and Jest transforms it via `transformIgnorePatterns` + `tsconfig.spec.json` (`allowJs`).
  - `bullmq@6` made `ioredis` an optional peer; added `ioredis@^5` explicitly.
  - `test/jest-e2e.json` gained `testTimeout: 60000`: booting `AppModule` on a cold ts-jest cache now exceeds the 5s default.
  - Test suites use their own `QUEUE_PREFIX` (`streamtube-e2e-videos`, `streamtube-test-producer`) and obliterate their queue; the Compose worker never sees those jobs.

### SI-03.9 — `MediaService`: inspeção com ffprobe e captura de thumbnail
- **Status:** completed
- **Tests:** 4/4 passing (media.service.integration-spec.ts with the real ffmpeg/ffprobe; fixture generated by `ffmpeg -f lavfi testsrc` + `sine`)
- **Observations:**
  - Besides "no video stream", inputs read by image/text demuxers (`tty`, `image2`, `*_pipe`) or without a positive duration are rejected as `MediaInputInvalidException` — a JPEG has a "video" stream for ffprobe.
  - Unreachable input / timeout / crash map to `MediaProcessingException` (retryable).

### SI-03.10 — Worker de processamento (container separado)
- **Status:** completed
- **Tests:** unit 6/6 (video-processing.processor.spec.ts); integration 2/2 (video-processing.processor.integration-spec.ts: real Postgres + MinIO + ffmpeg over a presigned URL); worker.module.spec.ts 1/1; `docker compose logs video-worker` shows "Video worker is consuming the video-processing queue"
- **Observations:**
  - Last attempt detected with `job.attemptsStarted >= job.opts.attempts` (BullMQ docs, context7 `/taskforcesh/bullmq`, 'stop retrying jobs' pattern): `attemptsStarted` counts the current attempt, `attemptsMade` (named in library-refs) does not.
  - Bug found by `worker.module.spec.ts`: with `autoLoadEntities` the worker only registered Video/Channel and failed on `Channel#user`; `WorkerModule` imports `UsersModule` so the relation graph is complete.
  - A missing video fails with `UnrecoverableError`; a `ready` video is skipped (at-least-once delivery).

### SI-03.11 — `GET /videos/:publicId`: acompanhamento pelo dono
- **Status:** completed
- **Tests:** e2e 3/3 new (test/videos.e2e-spec.ts: 200 shape for the owner, 404 for another user, 401 anonymous); 16/16 in the suite
- **Observations:**
  - `thumbnailUrl` stays `null` until the video is `ready`; stream/download URLs are always present (they answer 404 until ready).

### SI-03.12 — Streaming com HTTP Range e entrega da thumbnail
- **Status:** completed
- **Tests:** unit 14/14 (range.util.spec.ts); e2e 5/5 new (test/videos.e2e-spec.ts: 206 + exact bytes without a token, 200 + Accept-Ranges, 416 + Content-Range */size, 404 while processing, thumbnail image/jpeg); 21/21 in the suite
- **Observations:**
  - 416 keeps the error envelope and adds `Content-Range: bytes */<size>` through a route-scoped `RangeNotSatisfiableFilter` (the global `DomainExceptionFilter` is untouched).
  - Malformed and multi-range headers are ignored and served as 200 (full body), per the plan.
  - A client abort during `pipeline` destroys the storage stream instead of failing the request.

### SI-03.13 — Download do vídeo
- **Status:** completed
- **Tests:** unit 3/3 (content-disposition.util.spec.ts); e2e 2/2 new in test/videos.e2e-spec.ts (200 attachment + identical bytes, 206 resume) and 1/1 test/videos-flow.e2e-spec.ts (upload → real worker → ready → thumbnail → 206 → download); 24/24 across both suites
- **Observations:**
  - The flow e2e boots the real `WorkerModule` in-process (`QUEUE_PREFIX=streamtube-e2e-flow`), so the job goes through Redis and the BullMQ worker, not a direct processor call.
  - Manual check of SI-03.10's last criterion: a throwaway copy of the flow on the default prefix, with no in-process worker, was processed by the Compose `video-worker` (log: `Video 1wesSMHbVK0 is ready`); the copy was deleted.

### SI-03.14 — Contrato OpenAPI e documentação
- **Status:** completed
- **Tests:** 11/11 passing (openapi-export.integration-spec.ts: /videos paths present; stream/download/thumbnail public, the rest bearer-protected); every service and command cited in both CLAUDE.md exists in compose.yaml/package.json and was run (MinIO health 200, redis PONG, worker log line)
- **Observations:**
  - The new spec caught a contract bug: a class-level `@ApiBearerAuth` documented the public routes as protected; moved to the protected methods (as `AuthController` does).
  - `openapi:export` runs under ts-node without the Swagger CLI plugin, so request DTOs export empty (pre-existing: `RegisterDto` already did). The new video request DTOs use explicit `@ApiProperty`; fixing the export pipeline for the auth DTOs is out of scope (separate task).
  - Added `build:worker` (`dist-worker/`) so `start:worker:prod` has a build to run.
