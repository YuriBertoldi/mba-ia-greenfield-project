---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-09
scope_description: "Backend foundation for video upload and processing: object storage, background job queue, direct-to-storage resumable upload of up to 10GB, automatic draft pre-registration, FFmpeg worker (duration, metadata, thumbnail), unique public URL id, Range-based streaming and download."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that owns the upload handshake, the `Video` entity, the job producer, the video worker entrypoint (same codebase, separate container with FFmpeg), streaming and download endpoints. Also hosts `compose.yaml`, which gains the storage, queue and worker services.
- `next-frontend/` — Frontend deferred: Phase 03 has no screen capability bullet; the upload/watch screens arrive with Phases 04/05. The upload handshake (TD-01) and streaming contract (TD-08) are `Cross-layer` because the future frontend will consume them, but no frontend code is written in this phase.

Fixed by prior documents (not reopened here): Object Storage is **S3-compatible — MinIO locally** (`docs/diagrams/software-arch.mermaid`, `CLAUDE.md`); the worker is a **separate FFmpeg container** fed by a **message queue** (same diagram); errors use the `{ statusCode, error, message }` domain envelope (`phase-02-auth/TD-07`); auth is the global JWT guard with `@Public()` opt-out (`phase-02-auth/TD-02`); config follows `registerAs` + Joi (`phase-01-configuracao-base/TD-01..TD-04`).

---

## TD-01: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB body must never stream through the NestJS process (memory, event-loop and timeout pressure; one upload could starve the API). `docs/project-plan.md` → "Pontos de Atenção" also requires that the upload "permita retomar em caso de falha de conexão". The handshake lives on both sides: the backend issues credentials/URLs, the future frontend slices the file and sends the bytes — hence Cross-layer.

**Options:**

### Option A: S3 Multipart Upload with presigned part URLs (API orchestrates, bytes go browser → storage)
- API calls `CreateMultipartUpload`, returns presigned `UploadPart` URLs; client `PUT`s each part directly to MinIO/S3 and keeps the returned `ETag`s; API calls `CompleteMultipartUpload` with the part list.
- **Pros:** Zero video bytes through the API; native resume (client asks which parts exist via `ListParts` and re-uploads only the missing ones); parallel parts; identical behavior on MinIO and AWS S3; parts up to 5GiB, objects up to 5TiB.
- **Cons:** Client must slice the file and track ETags (needs CORS exposing `ETag` in production); three-step handshake; abandoned multipart uploads need a lifecycle rule to be reclaimed.

### Option B: tus resumable protocol (tusd server in front of storage)
- A `tusd` container receives `PATCH` chunks and writes to S3; the API is notified through tusd hooks to create the draft and enqueue processing.
- **Pros:** Standard resumable protocol with mature clients (`tus-js-client`, Uppy); resume is built into the protocol.
- **Cons:** One more service to operate; bytes still go through a proxy (tusd) instead of straight to storage; hook-based coupling between tusd and the API for auth and draft creation; no existing project support.

### Option C: Single presigned `PUT` URL
- API returns one presigned `PutObject` URL; client uploads the whole file in one request.
- **Pros:** Simplest handshake (one URL, one request).
- **Cons:** S3 caps single `PUT` at 5GB — cannot satisfy the 10GB requirement; no resume: a dropped connection restarts the whole upload.

**Recommendation:** Option A — it is the only option that meets both the 10GB size and the resume requirement without adding a service, and it keeps the API out of the data path entirely, because the API only signs URLs and finalizes the upload.

**Decision:** A (S3 Multipart Upload with presigned part URLs)

**Libraries:** `@aws-sdk/client-s3@^3`, `@aws-sdk/s3-request-presigner@^3`

---

## TD-02: Object Storage Client Library

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API (presign, complete multipart, range reads) and the worker (read video, write thumbnail) both talk to MinIO locally and must keep working against AWS S3 (or another S3-compatible store) in production.

**Options:**

### Option A: AWS SDK for JavaScript v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Modular official S3 client; `forcePathStyle: true` + custom `endpoint` targets MinIO. `getSignedUrl(client, new UploadPartCommand(...))` presigns any command.
- **Pros:** Official, actively released, typed; presigns every command (`UploadPart`, `GetObject`), so it covers all of TD-01 and TD-08; same code against S3 in production.
- **Cons:** Verbose command objects; larger dependency footprint than a single-purpose SDK.

### Option B: MinIO JavaScript SDK (`minio`)
- MinIO's own client with high-level helpers (`putObject`, `presignedUrl`, `listParts`).
- **Pros:** Compact API; good MinIO ergonomics.
- **Cons:** Multipart part presigning is not a first-class helper (it needs a generic `presignedUrl` with raw query params); smaller ecosystem when moving to AWS S3; couples code naming to the local tool.

**Recommendation:** Option A — the presigner signs `UploadPartCommand` directly, which is exactly the TD-01 handshake, and the same client works unchanged against AWS S3 in production.

**Decision:** A (AWS SDK for JavaScript v3)

**Libraries:** `@aws-sdk/client-s3@^3`, `@aws-sdk/s3-request-presigner@^3`

---

## TD-03: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `docs/project-plan.md` and the C4 diagram leave the queue as **TBD**. The API publishes one job per completed upload; the worker consumes it with retries. The choice adds (or not) a service to `compose.yaml` and drives the NestJS integration.

**Options:**

### Option A: BullMQ on Redis (`bullmq` + `@nestjs/bullmq`)
- Redis-backed job queue with an official NestJS module (`BullModule.forRoot/registerQueue`, `@Processor` + `WorkerHost`).
- **Pros:** First-class Nest integration; built-in `attempts` + exponential `backoff`, job state (`waiting/active/completed/failed`), concurrency, `jobId` deduplication; tiny `redis` container.
- **Cons:** Adds Redis to the stack; Redis must be configured for durability (AOF) for production-grade job persistence.

### Option B: RabbitMQ (AMQP)
- Broker with exchanges/queues; Nest microservices transport or `amqplib`.
- **Pros:** Mature broker, routing patterns, multi-language consumers.
- **Cons:** Retries/backoff/dead-letter must be assembled by hand (DLX + TTL); heavier service; Nest RMQ transport is message-oriented rather than job-oriented (no job state).

### Option C: pg-boss on the existing PostgreSQL
- Job queue implemented with `SKIP LOCKED` tables in Postgres.
- **Pros:** No new infrastructure; jobs are transactional with domain writes.
- **Cons:** No official Nest module; polling load lands on the main OLTP database; mixes queue churn with application tables.

**Recommendation:** Option A — BullMQ gives the retry/backoff and job-state semantics TD-09 needs out of the box through an official Nest module, at the cost of one lightweight Redis container.

**Decision:** A (BullMQ on Redis)

**Libraries:** `bullmq@^6`, `@nestjs/bullmq@^12`

---

## TD-04: Video Worker Runtime and Deployment

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The C4 diagram defines a separate "Video Worker (FFmpeg)" container. What remains open is where its code lives and how it is built and run in Compose; this affects `compose.yaml`, the Dockerfile and the repo layout.

**Options:**

### Option A: Same `nestjs-project` codebase, separate entrypoint and Compose service
- `src/worker.ts` boots a Nest application context (`NestFactory.createApplicationContext(WorkerModule)`) that registers only the processor; a `video-worker` service runs it from an image with `ffmpeg`.
- **Pros:** Reuses the entities, config namespaces, storage module and test infrastructure; one dependency tree; no HTTP server in the worker; scales independently (`docker compose up --scale video-worker=N`).
- **Cons:** The worker image carries the whole backend dependency tree; module boundaries must keep the API-only modules (HTTP, throttler, mailer) out of `WorkerModule`.

### Option B: New subproject (`video-worker/`) with its own `package.json`
- An independent Node project that shares nothing at build time with the API.
- **Pros:** Smallest possible worker image; strict isolation.
- **Cons:** Duplicates the entity, config and storage code (or requires introducing a shared package and monorepo tooling); two test setups.

### Option C: Processor inside the API process
- Register the `@Processor` in the API's own module.
- **Pros:** Zero new services.
- **Cons:** Contradicts the C4 diagram (separate worker container); FFmpeg CPU spikes would degrade API latency, the opposite of the "sem impacto na performance" goal.

**Recommendation:** Option A — it honors the separate-container architecture while reusing the existing NestJS module, config and test foundation, without introducing monorepo tooling.

**Decision:** A (Same codebase, separate entrypoint and Compose service)

**Libraries:** —

---

## TD-05: Processing Trigger

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Processing must start automatically once all bytes are in storage. With TD-01 Option A, the upload finishes either when the client calls the API's "complete" step or when storage emits an object-created event.

**Options:**

### Option A: API enqueues the job when it completes the multipart upload
- `POST .../upload/complete` calls `CompleteMultipartUpload`, verifies the object with `HeadObject`, sets status `processing` and adds the job (with `jobId` = video id) in the same request.
- **Pros:** Single, explicit, testable trigger; ownership and size checks happen before processing; no storage-specific configuration.
- **Cons:** If the API crashes between completing the upload and enqueueing, the client must retry `complete` (made idempotent by the `jobId`).

### Option B: Storage bucket notifications (MinIO → Redis/webhook → queue)
- MinIO publishes `s3:ObjectCreated:*` to a target that feeds the queue.
- **Pros:** Triggers even if the client never calls `complete`.
- **Cons:** MinIO-specific notification config (differs on AWS: S3 → SQS/EventBridge); the event carries no ownership context; harder to test and to reason about ordering with the DB draft.

**Recommendation:** Option A — the completion request is already mandatory in the multipart protocol, so enqueueing there keeps the trigger in application code, portable across S3 providers and covered by e2e tests.

**Decision:** A (API enqueues the job when it completes the multipart upload)

**Libraries:** —

---

## TD-06: Media Inspection and Thumbnail Tooling

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must extract duration and technical metadata and capture one frame as a thumbnail from files up to 10GB. How FFmpeg is invoked and how the input reaches it dominate disk usage and time.

**Options:**

### Option A: Spawn `ffprobe`/`ffmpeg` directly, reading the object through a short-lived presigned GET URL
- `child_process.spawn` with argument arrays; `ffprobe -print_format json -show_format -show_streams <url>`; `ffmpeg -ss <t> -i <url> -frames:v 1 -f image2pipe -` streams the JPEG to stdout, uploaded with `PutObject`.
- **Pros:** No full download: FFmpeg's HTTP input uses Range requests, so it reads only the headers and the frames it needs; no wrapper dependency; argument arrays avoid shell injection.
- **Cons:** We own the small amount of process/JSON handling code; depends on the storage endpoint being reachable from the worker (Compose service name).

### Option B: Download the object to a temp file, then spawn FFmpeg locally
- Stream `GetObject` to `/tmp`, run the same commands on the local path, delete afterwards.
- **Pros:** Works with any input format/seek pattern; simple mental model.
- **Cons:** Up to 10GB of disk and transfer per job even to read a few MB; slower and needs worker disk sizing.

### Option C: `fluent-ffmpeg` wrapper
- Fluent Node API over the FFmpeg binaries.
- **Pros:** Convenient builder API, ffprobe helper.
- **Cons:** The npm package is marked "no longer supported" (deprecated); still requires the same binaries; adds a dead dependency to a greenfield project.

**Recommendation:** Option A — reading through a presigned URL lets FFmpeg seek with Range requests instead of copying up to 10GB per job, and direct `spawn` avoids depending on the deprecated `fluent-ffmpeg`.

**Decision:** A (Direct `ffprobe`/`ffmpeg` spawn over a presigned GET URL)

**Libraries:** — (system `ffmpeg` package in the image)

---

## TD-07: Unique Public URL Identifier

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** "Pontos de Atenção" asks for a short URL that never conflicts with another video. The identifier appears in API routes and future frontend routes (Cross-layer) and must not leak creation order or volume.

**Options:**

### Option A: Random 11-char base64url id from `crypto.randomBytes` + unique index + retry on collision
- 66 bits of entropy (64^11 ≈ 7.4×10^19); a `UNIQUE` constraint on `videos.public_id` guarantees no conflict; an insert that hits `23505` regenerates and retries.
- **Pros:** Short, YouTube-like, non-enumerable, no dependency; uniqueness is enforced by the database, not by probability alone.
- **Cons:** Requires a retry loop (practically never exercised); not sortable.

### Option B: UUID v4 in the URL
- Reuse the primary key (`uuid`) as the public id.
- **Pros:** Zero extra column or code; globally unique.
- **Cons:** 36-char URLs (not "curta"); exposes the internal key.

### Option C: Sqids/Hashids encoding of a sequential integer
- Encode an auto-increment id into a short string.
- **Pros:** Short, deterministic, collision-free by construction.
- **Cons:** Reversible/enumerable (reveals volume and order); extra dependency and an integer sequence alongside the uuid PK.

**Recommendation:** Option A — it is the only option that is short, non-enumerable and backed by a database uniqueness guarantee, with no new dependency.

**Decision:** A (Random 11-char base64url id + unique index + retry)

**Libraries:** —

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file (HTTP Range / `206 Partial Content`), and the user must be able to download the file. The C4 diagram draws "Frontend → Object Storage: Streams"; the delivery mechanism decides whether the bucket is reachable by browsers and where visibility checks (Phase 04/05) will be enforced.

**Options:**

### Option A: API endpoints proxy the object with HTTP Range support
- `GET /videos/:publicId/stream` forwards the `Range` header to `GetObject` and pipes the body back with `206`, `Content-Range`, `Accept-Ranges: bytes`; `/download` does the same with `Content-Disposition: attachment`.
- **Pros:** Bucket stays private and only reachable by service name inside Compose; per-request authorization point for Phase 04 visibility rules; fully covered by e2e tests; byte-range semantics implemented once.
- **Cons:** Video bytes flow through the API (bandwidth, open connections) — mitigated later with a CDN in front of the endpoint; deviates from the diagram's direct "Frontend → Storage" arrow, which must be updated.

### Option B: API returns `302` to a short-lived presigned `GetObject` URL
- The endpoint checks access and redirects; the browser then streams directly from storage, which handles `Range`/`206`.
- **Pros:** Zero video bytes through the API; matches the diagram arrow.
- **Cons:** Storage must be publicly reachable with a browser-facing hostname distinct from the Compose service name (two endpoints, two signers); presigned URLs are shareable until expiry, bypassing per-request checks; Range/206 behavior is owned by the storage provider, not by the app.

**Recommendation:** Option A — it keeps the storage private and the networking on Compose service names, gives a single enforcement point for the visibility rules coming in Phase 04/05, and makes the Range/206 contract a tested part of the API.

**Decision:** A (API Range proxy with `206 Partial Content`)

**Libraries:** —

---

## TD-09: Video Status Lifecycle and Processing Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The draft is created when the upload starts; processing can fail (corrupt file, non-video content, transient storage errors). The status set is a contract between API, worker, DB enum and the future frontend.

**Options:**

### Option A: `draft → processing → ready | error`, queue-level retries, terminal `error` with reason
- `draft` = pre-registered, upload in progress; `processing` = upload completed and job enqueued; `ready` = metadata + thumbnail saved; `error` = job exhausted its attempts (3 attempts, exponential backoff) and `processing_error` stores the last message. Permanent input errors (ffprobe finds no video stream) fail without retry.
- **Pros:** Minimal states that map 1:1 to observable phases; transient failures self-heal; permanent failures stop wasting attempts; the reason is visible to the owner.
- **Cons:** "upload in progress" and "upload abandoned" are both `draft` (distinguishable only by `created_at`).

### Option B: Fine-grained `uploading → uploaded → queued → processing → ready | error`
- One state per technical step.
- **Pros:** Maximum observability.
- **Cons:** More transitions to keep consistent across API and worker; states without a user-facing meaning; more enum migrations later.

### Option C: Status column plus a separate `video_processing_jobs` table
- Attempts and errors are tracked in their own table.
- **Pros:** Full audit of every attempt.
- **Cons:** Duplicates the job state BullMQ already tracks; more schema with no consumer in this phase.

**Recommendation:** Option A — four states cover every user-visible situation, and the retry and backoff policy relies on the queue's native job semantics (TD-03) instead of duplicating them in the database.

**Decision:** A (`draft → processing → ready | error` + queue retries)

**Libraries:** `bullmq@^6`

---

## TD-10: Upload Limits and Part-Size Policy

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The 10GB limit must be enforced even though bytes bypass the API (TD-01), and the part size determines how many presigned URLs the client handles. These limits are shared by the Joi env schema, the DTO validation and the future frontend slicer.

**Options:**

### Option A: Server-defined fixed part size + declared-size validation + post-upload verification
- `VIDEO_UPLOAD_PART_SIZE_BYTES` (default 64MiB → ≤160 parts for 10GB) and `VIDEO_UPLOAD_MAX_SIZE_BYTES` (10GiB) are env-configured; the init DTO rejects declared sizes above the max and content types outside `video/*`; on `complete` the API checks the real object size with `HeadObject` and deletes/flags oversized uploads.
- **Pros:** The client gets the part layout from the server (one source of truth); the limit is enforced twice (declared and actual); well under the 10,000-part S3 limit.
- **Cons:** A malicious client can upload more than declared until `complete`, so storage usage is bounded only after verification.

### Option B: Client-chosen part size, limit checked only on `complete`
- The client decides the slicing; the API validates the final size.
- **Pros:** Flexible for clients on slow links.
- **Cons:** More validation branches (min 5MiB/max 5GiB per part, ≤10,000 parts); a late failure after transferring up to 10GB.

**Recommendation:** Option A — server-defined parts keep the client simple and predictable, and the double check enforces the 10GB rule even though the API never sees the bytes.

**Decision:** A (Server-defined 64MiB parts + declared and actual size check)

**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Cross-layer | Upload Protocol for Files up to 10GB | S3 Multipart with presigned part URLs | A (S3 Multipart Upload with presigned part URLs) |
| TD-02 | Backend | Object Storage Client Library | AWS SDK v3 (`@aws-sdk/client-s3` + presigner) | A (AWS SDK for JavaScript v3) |
| TD-03 | Backend | Message Queue Technology | BullMQ on Redis | A (BullMQ on Redis) |
| TD-04 | Repo-wide | Video Worker Runtime and Deployment | Same codebase, separate entrypoint and Compose service | A (Same codebase, separate entrypoint and Compose service) |
| TD-05 | Backend | Processing Trigger | API enqueues on multipart completion | A (API enqueues the job when it completes the multipart upload) |
| TD-06 | Backend | Media Inspection and Thumbnail Tooling | Direct `ffprobe`/`ffmpeg` spawn over presigned URL | A (Direct `ffprobe`/`ffmpeg` spawn over a presigned GET URL) |
| TD-07 | Cross-layer | Unique Public URL Identifier | Random 11-char base64url + unique index | A (Random 11-char base64url id + unique index + retry) |
| TD-08 | Cross-layer | Streaming and Download Delivery | API Range proxy (`206`) | A (API Range proxy with `206 Partial Content`) |
| TD-09 | Backend | Video Status Lifecycle and Failure Handling | `draft → processing → ready/error` + queue retries | A (`draft → processing → ready | error` + queue retries) |
| TD-10 | Cross-layer | Upload Limits and Part-Size Policy | Server-defined 64MiB parts + double size check | A (Server-defined 64MiB parts + declared and actual size check) |
