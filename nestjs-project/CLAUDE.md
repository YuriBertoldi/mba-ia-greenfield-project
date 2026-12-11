# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis (BullMQ):** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO (object storage):** `curl -s -o /dev/null -w "%{http_code}" http://localhost:9000/minio/health/live` — expect `200`
- **Video worker:** `docker compose logs video-worker` — expect `Video worker is consuming the video-processing queue`

The `video-worker` service is part of the environment: `docker compose up -d` starts it (it runs `npm run start:worker` in watch mode). Without it, completed uploads stay in `processing`.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — video processing worker (same codebase, entrypoint `src/worker.ts`); no port
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, web UI `8025`
- `minio` — S3-compatible object storage, API `9000`, console `9001`, credentials `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` (default `streamtube` / `streamtube-secret`). The bucket (`STORAGE_BUCKET`, default `streamtube-videos`) is created by `StorageService` on startup — the image has no shell for an init job
- `redis` — Redis 8 (append-only), port `6379`, BullMQ backend

The `Dockerfile.dev` image installs `ffmpeg` (with `ffprobe`), used by the worker and its tests.

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Verify Redis and MinIO
docker compose exec redis redis-cli ping
curl http://localhost:9000/minio/health/live

# Check container logs
docker compose logs nestjs-api
docker compose logs video-worker
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm run start:worker                     # Video worker in watch mode (what the `video-worker` service runs)
npm run build:worker                     # Compile the worker to dist-worker/
npm run start:worker:prod                # Run the compiled worker

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

Integration and e2e tests use the **real** infrastructure of the Compose network: PostgreSQL (`db`), MinIO (`minio`), Redis (`redis`) and the `ffmpeg`/`ffprobe` binaries of the image. Nothing that can run for real is mocked in those layers.

**Queue isolation:** every suite that touches BullMQ sets its own `QUEUE_PREFIX` (e.g. `streamtube-e2e-videos`, `streamtube-e2e-flow`) before booting Nest and obliterates its queue. The Compose `video-worker` consumes only the default prefix (`streamtube`), so it never steals test jobs. `test/videos-flow.e2e-spec.ts` boots the real `WorkerModule` in-process on its own prefix.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.
- `transform` uses `ts-jest` with `tsconfig.spec.json` (`allowJs`) and `transformIgnorePatterns` lets it transform `@nestjs/bullmq` and `@nestjs/bull-shared`: those packages ship **ESM only**. Node 25 loads them at runtime (`require(esm)`), but Jest's CommonJS runtime cannot without the transform.
- `test/jest-e2e.json` sets `testTimeout: 60000`: booting `AppModule` on a cold ts-jest cache exceeds the 5s default.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- Two entrypoints share the code: `src/main.ts` (`AppModule`, HTTP API) and `src/worker.ts` (`WorkerModule`, no HTTP). Both use `src/config/config-module.options.ts` and `src/database/typeorm-options.factory.ts`, so configuration and database settings never diverge. `WorkerModule` imports `UsersModule` because `autoLoadEntities` needs the whole relation graph (`Video → Channel → User`)

## Videos Module (Phase 03)

Upload, processing and delivery of videos. Decisions in `docs/decisions/technical-decisions-phase-03-videos.md`; plan in `docs/phases/phase-03-videos/`.

| Module | Responsibility |
|---|---|
| `src/storage/` | `StorageService` over `@aws-sdk/client-s3`: multipart upload, presigned URLs, ranged `GetObject`. Two clients: internal (`STORAGE_ENDPOINT`) and a URL signer for clients (`STORAGE_PUBLIC_ENDPOINT`, defaults to the internal one) |
| `src/queue/` | BullMQ root connection (`REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`) |
| `src/videos/` | `Video` entity, `VideosController`, upload orchestration (`VideoUploadsService`), delivery (`VideoDeliveryService`), producer of `process-video` jobs |
| `src/media/` | `MediaService`: spawns `ffprobe`/`ffmpeg` (array args, no shell, safety timeout) over a presigned GET URL |
| `src/video-processing/` | `VideoProcessingProcessor` (BullMQ `WorkerHost`) — imported **only** by `WorkerModule` |

**Endpoints** (all with `@SkipThrottle()`; the throttler is scoped to auth):

| Method & path | Auth | Purpose |
|---|---|---|
| `POST /videos` | Bearer | Pre-registers the `draft` (title from the file name) and opens the multipart upload; returns `partSize`/`partCount` |
| `POST /videos/:publicId/upload/parts` | Bearer (owner) | Presigned `PUT` URLs for up to 100 parts |
| `GET /videos/:publicId/upload/parts` | Bearer (owner) | Parts already stored (resume) |
| `POST /videos/:publicId/upload/complete` | Bearer (owner) | Completes the multipart, checks the size, `processing` + job → `202` |
| `GET /videos/:publicId` | Bearer (owner) | Video, status and extracted metadata |
| `GET /videos/:publicId/stream` | `@Public()` | `ready` only; single HTTP Range → `206`, else `200`; `416` past the end |
| `GET /videos/:publicId/download` | `@Public()` | Same as stream + `Content-Disposition: attachment` with the original name |
| `GET /videos/:publicId/thumbnail` | `@Public()` | JPEG thumbnail of a `ready` video |

Non-owners get `404 VIDEO_NOT_FOUND` (never `403`). The client `PUT`s the bytes straight to the storage: the 10GiB (`VIDEO_UPLOAD_MAX_SIZE_BYTES`) file never passes through the API.

**Status lifecycle:** `draft` (upload in progress) → `processing` (upload completed, job enqueued) → `ready` (duration, dimensions, codecs and thumbnail stored) or `error` (`processing_error` set). Invalid media fails without retries (`UnrecoverableError`); transient failures retry `VIDEO_PROCESSING_ATTEMPTS` times with exponential backoff and mark `error` on the last attempt. A redelivered job for a `ready` video is a no-op.

**Identifiers and storage keys:** `public_id` is 11 base64url characters (`randomBytes(8)`, unique index, retried on collision) and is the only id in URLs. Objects live in `videos/{publicId}/original` and `videos/{publicId}/thumbnail.jpg`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
