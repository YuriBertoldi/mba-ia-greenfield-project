# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/14 completed

### SI-03.1 — Correção da baseline de qualidade (migrations spec + lint)
- **Status:** completed
- **Tests:** 2/2 passing (migrations.integration-spec.ts, run twice in a row); full suite 144/144 unit+integration, 52/52 e2e; `npm run lint` 0 errors (was 150)
- **Observations:**
  - The spec dropped tables in parallel and left `verification_tokens_type_enum` behind, so a second run failed and the parallel DROPs could hang Jest. It now recreates the `public` schema sequentially and reinstalls `uuid-ossp`.
  - Lint fixed without touching `eslint.config.mjs`: `MockOf<T>` (`src/test/mock-of.ts`) replaces `jest.Mocked<T>` in unit specs (avoids `unbound-method`); `responseBody<T>()` (`test/response-body.ts`) types supertest bodies; Mailpit helpers got typed responses; `as any` fixtures cast to their entity types.

### SI-03.2 — Infraestrutura: MinIO, Redis, worker e configuração
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.3 — Entidade `Video` e migration `CreateVideos`
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — `StorageModule` (cliente S3 para MinIO)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Identificador público e criação do rascunho
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — `POST /videos`: pré-cadastro e início do upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — URLs de partes e retomada do upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Conclusão do upload e enfileiramento do processamento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — `MediaService`: inspeção com ffprobe e captura de thumbnail
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Worker de processamento (container separado)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — `GET /videos/:publicId`: acompanhamento pelo dono
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Streaming com HTTP Range e entrega da thumbnail
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.13 — Download do vídeo
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.14 — Contrato OpenAPI e documentação
- **Status:** pending
- **Tests:** —
- **Observations:** none
