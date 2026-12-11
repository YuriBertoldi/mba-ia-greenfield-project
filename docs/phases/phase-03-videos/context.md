---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-09T19:54:21-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T20:43:02-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-09T20:44:05-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-09T20:22:21-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-09T20:22:21-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-09T20:22:21-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-09T20:22:21-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-09T20:22:21-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-09T19:54:21-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** categorias, edição de título/descrição/thumbnail customizada, visibilidade público/unlisted e fluxo de publicação (Fase 04); player, página de visualização e contagem de visualizações (Fase 05); interações sociais (Fase 06); listagens/busca (Fase 07).

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/` (API, worker entrypoint, `compose.yaml`).

**Deferred subprojects:** `next-frontend/` — the phase has no screen capability; the upload and watch screens come with Phases 04/05. The Cross-layer contracts decided here (upload handshake, public id, streaming) are documented for later consumption.

**Sequencing notes:** Depends on Fase 01 (Docker Compose, TypeORM, config) and Fase 02 (users, channels 1:1, JWT guard, error envelope).

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — provides `User`, `Channel` (1:1 with user), `JwtAuthGuard` + `@Public()` + `@CurrentUser()`, `DomainException` filter.
- **Phase 04:** Gerenciamento de Vídeos e Canal — will add categories, editable info, visibility and the publish flow on top of the `Video` entity created here.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Cross-layer | Upload Protocol for Files up to 10GB | decided | A (S3 Multipart presigned part URLs) | @aws-sdk/client-s3@^3, @aws-sdk/s3-request-presigner@^3 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Object Storage Client Library | decided | A (AWS SDK v3) | @aws-sdk/client-s3@^3, @aws-sdk/s3-request-presigner@^3 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ on Redis) | bullmq@^6, @nestjs/bullmq@^12 |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Repo-wide | Video Worker Runtime and Deployment | decided | A (Same codebase, separate entrypoint + Compose service) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Processing Trigger | decided | A (API enqueues on multipart completion) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Media Inspection and Thumbnail Tooling | decided | A (Direct ffprobe/ffmpeg spawn over presigned GET URL) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Public URL Identifier | decided | A (Random 11-char base64url + unique index + retry) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Cross-layer | Streaming and Download Delivery | decided | A (API Range proxy, 206) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle and Failure Handling | decided | A (draft → processing → ready/error + queue retries) | bullmq@^6 |
| phase-03-videos/TD-10 | technical-decisions-phase-03-videos.md | Cross-layer | Upload Limits and Part-Size Policy | decided | A (Server-defined 64MiB parts + double size check) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-03, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-01, phase-03-videos/TD-10 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-08 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** it is the only option that meets both the 10GB size and the resume requirement without adding a service, and it keeps the API out of the data path entirely, because the API only signs URLs and finalizes the upload.

**Libraries:** `@aws-sdk/client-s3@^3`, `@aws-sdk/s3-request-presigner@^3`

### phase-03-videos/TD-02

**Recommendation:** the presigner signs `UploadPartCommand` directly, which is exactly the TD-01 handshake, and the same client works unchanged against AWS S3 in production.

**Libraries:** `@aws-sdk/client-s3@^3`, `@aws-sdk/s3-request-presigner@^3`

### phase-03-videos/TD-03

**Recommendation:** BullMQ gives the retry/backoff and job-state semantics TD-09 needs out of the box through an official Nest module, at the cost of one lightweight Redis container.

**Libraries:** `bullmq@^6`, `@nestjs/bullmq@^12`

### phase-03-videos/TD-04

**Recommendation:** it honors the separate-container architecture while reusing the existing NestJS module, config and test foundation, without introducing monorepo tooling.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** the completion request is already mandatory in the multipart protocol, so enqueueing there keeps the trigger in application code, portable across S3 providers and covered by e2e tests.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** reading through a presigned URL lets FFmpeg seek with Range requests instead of copying up to 10GB per job, and direct `spawn` avoids depending on the deprecated `fluent-ffmpeg`.

**Libraries:** — (system `ffmpeg` package in the image)

### phase-03-videos/TD-07

**Recommendation:** it is the only option that is short, non-enumerable and backed by a database uniqueness guarantee, with no new dependency.

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** it keeps the storage private and the networking on Compose service names, gives a single enforcement point for the visibility rules coming in Phase 04/05, and makes the Range/206 contract a tested part of the API.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** four states cover every user-visible situation, and the retry and backoff policy relies on the queue's native job semantics (TD-03) instead of duplicating them in the database.

**Libraries:** `bullmq@^6`

### phase-03-videos/TD-10

**Recommendation:** server-defined parts keep the client simple and predictable, and the double check enforces the 10GB rule even though the API never sees the bytes.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** @nestjs/config — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi — First-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi`

### phase-01-configuracao-base/TD-03

**Recommendation:** Namespaced/grouped with registerAs — clear file boundaries per domain (the roadmap explicitly anticipates storage), typed injection via `ConfigType<typeof xxxConfig>`.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** Custom guards with `@nestjs/jwt` only — global `JwtAuthGuard` registered as `APP_GUARD`, `@Public()` opt-out and `@CurrentUser()` decorator.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** class-validator + class-transformer — documented NestJS approach; the project already relies on decorators.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Custom Domain Exception Filter — machine-readable `{ statusCode, error, message }` with domain error codes; services throw `DomainException` subclasses, never HTTP exceptions.

**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** `@nestjs/swagger` + CLI plugin (`classValidatorShim: true`) — schemas inferred from existing `class-validator` DTOs.

**Libraries:** `@nestjs/swagger`

### openapi-docs-nestjs/TD-02

**Recommendation:** Runtime Swagger UI + exported `nestjs-project/openapi.json` committed as the FE↔BE contract artifact (regenerated with `npm run openapi:export`).

**Libraries:** —

## Inherited Conventions

- Config uses `registerAs(name, () => ({...}))` factories, one file per domain in `src/config/`, injected via `ConfigType<typeof x>` + `@Inject(x.KEY)`. _(from phase 01)_
- Every env var is validated by the Joi schema in `src/config/env.validation.ts` and mirrored in `.env.example`; Compose service names are used as hosts. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true`, `synchronize: false`; schema changes only through migrations in `src/database/migrations/`. _(from phase 01)_
- Each domain module registers its own entities with `TypeOrmModule.forFeature([...])` and owns its entity's writes (Single Responsibility). _(from phase 02)_
- Services throw `DomainException` subclasses (`src/common/exceptions/`); filters map them to `{ statusCode, error, message }`. _(from phase 02)_
- Routes are protected by default (global `JwtAuthGuard`); anonymous routes use `@Public()`, the caller is read with `@CurrentUser()`. _(from phase 02)_
- E2E suites reproduce `main.ts` globals (ValidationPipe, filters) and clear `ThrottlerStorage` between tests. _(from phase 02)_
- Integration/e2e suites share one DB and run with `--runInBand`; cleanup via `DELETE FROM` in FK order. _(from phase 02)_
- Migrations are imported explicitly in `migrations.integration-spec.ts` (not by glob). _(from phase 02)_
- Controllers are documented with `@nestjs/swagger` decorators and `openapi.json` is regenerated when the API surface changes. _(from openapi-docs-nestjs)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | Delivered later by `phase-02-auth-frontend`; informational only. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults |
| Service with branching + DB | Unit (branch logic, mocked repo) + Integration (DB contract) |
| Service with DB only | Integration |
| Service with side-effect dep (storage, queue) | Integration against the real service in Compose |
| Module with configured imports (`TypeOrmModule.forFeature`, `BullModule.registerQueue`) | Unit: compilation test |
| Controller | E2E only (supertest) |
| DTO | E2E: one validation wiring test per endpoint |
| Migration | Integration (`migrations.integration-spec.ts`) |

Source: `testing-guide-nestjs-project` § 3 (Feature Implementation Checklist) and `references/external-systems.md`.
