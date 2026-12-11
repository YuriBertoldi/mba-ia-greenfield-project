---
kind: phase
name: phase-03-videos
ui_in_scope: false
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-09T20:44:32-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-09T20:44:42-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-09T20:44:05-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T20:43:02-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o ciclo de vida técnico de um vídeo. O dono pré-cadastra o vídeo como rascunho e envia até 10GB diretamente ao MinIO por multipart pré-assinado (os bytes nunca passam pela API). A API conclui o upload e enfileira o processamento no BullMQ. Um worker FFmpeg em container próprio extrai duração e metadados e gera a thumbnail. O vídeo ganha uma URL pública única e passa a ser reproduzido via streaming com HTTP Range (`206 Partial Content`) e baixado pela API. Esta fase é a base sobre a qual a Fase 04 adiciona edição, visibilidade e publicação.

---

## Step Implementations

### SI-03.1 — Correção da baseline de qualidade (migrations spec + lint)

**Description:** Corrigir as falhas herdadas da Fase 02 que impedem o Definition of Done (`phase-03-videos/validation.md` → DG-1, resolvido por este SI) antes de qualquer código da fase.

**Technical actions:**

1. Corrigir `src/database/migrations.integration-spec.ts`: em vez de dropar as tabelas em paralelo (`Promise.all`, que pode causar deadlock e travar o Jest) e deixar o tipo `verification_tokens_type_enum` para trás, recriar o schema `public` de forma sequencial (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`) antes de aplicar as migrations e reaplicar todas no `afterAll`
2. Eliminar os 150 erros de `npm run lint` sem desativar regras: tipar corpos de resposta do supertest e mocks nos specs, tipar o erro do Postgres em `channels.service.ts` (`QueryFailedError & { code?: string; detail?: string }`), trocar `Function` por um construtor tipado em `src/test/create-test-data-source.ts` e remover variáveis não usadas

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Migrations | Integration: apply + revert | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `npm test -- --runInBand` passa duas vezes seguidas sem resetar o banco à mão
- `npm run lint` termina com 0 erros
- Nenhuma regra do `eslint.config.mjs` é desativada ou rebaixada

---

### SI-03.2 — Infraestrutura: MinIO, Redis, worker e configuração

**Description:** Adicionar ao Compose o storage S3-compatível, a fila e o serviço do worker, instalar as dependências e criar os namespaces de configuração validados por Joi, com os nomes de serviço como hosts.

**Technical actions:**

1. Instalar `@aws-sdk/client-s3@^3`, `@aws-sdk/s3-request-presigner@^3`, `bullmq@^6`, `@nestjs/bullmq@^12` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`; versões em `library-refs.md`)
2. `Dockerfile.dev`: instalar `ffmpeg` (inclui `ffprobe`) via `apt` (per `phase-03-videos/TD-06`)
3. `compose.yaml`:
   - `minio` (`cgr.dev/chainguard/minio`, `server /data --console-address :9001`, volume nomeado, portas 9000/9001, credenciais por env)
   - `redis` (`redis:8-alpine`, `--appendonly yes`, healthcheck `redis-cli ping`)
   - `video-worker`: mesma imagem do `Dockerfile.dev`, comando `npm run start:worker`, `depends_on` em `db` (healthy), `redis` (healthy) e `minio`, `restart: unless-stopped` (per `phase-03-videos/TD-04`)
   - `nestjs-api` passa a depender de `redis` e `minio`
4. Criar `src/config/storage.config.ts`: `registerAs('storage')` com `STORAGE_ENDPOINT` (default `http://minio:9000`), `STORAGE_PUBLIC_ENDPOINT` (endpoint usado para assinar URLs entregues ao cliente; default = `STORAGE_ENDPOINT`), `STORAGE_REGION` (`us-east-1`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` (obrigatórias), `STORAGE_BUCKET` (`streamtube-videos`) e `STORAGE_PRESIGNED_URL_EXPIRATION_SECONDS` (`3600`)
5. Criar `src/config/queue.config.ts`: `registerAs('queue')` com `REDIS_HOST` (`redis`), `REDIS_PORT` (`6379`) e `QUEUE_PREFIX` (`streamtube`)
6. Criar `src/config/video.config.ts`: `registerAs('video')` com:
   - `VIDEO_UPLOAD_MAX_SIZE_BYTES` (`10737418240`)
   - `VIDEO_UPLOAD_PART_SIZE_BYTES` (`67108864`; Joi entre 5MiB e 5GiB)
   - `VIDEO_PROCESSING_ATTEMPTS` (`3`)
   - `VIDEO_PROCESSING_BACKOFF_MS` (`5000`)

   Per `phase-03-videos/TD-09` e `phase-03-videos/TD-10`.
7. Estender `src/config/env.validation.ts` e `.env.example` com todas as variáveis novas; registrar os namespaces no `ConfigModule.forRoot`
8. Extrair as opções de `ConfigModule.forRoot` e a factory do `TypeOrmModule.forRootAsync` de `AppModule` para `src/config/config-module.options.ts` e `src/database/typeorm-options.factory.ts`, para que o `WorkerModule` (SI-03.10) reutilize exatamente a mesma configuração

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: required storage secrets, part-size bounds | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 — a suíte precisa estar verde antes de mudar a infraestrutura

**Acceptance criteria:**

- `docker compose up -d` sobe `db`, `mailpit`, `minio`, `redis`, `nestjs-api` e `video-worker`; `docker compose exec redis redis-cli ping` responde `PONG`
- `docker compose exec nestjs-api ffprobe -version` imprime a versão
- Boot sem `STORAGE_SECRET_KEY` falha na validação Joi
- `VIDEO_UPLOAD_PART_SIZE_BYTES=1024` é rejeitado pela validação
- Nenhum host de serviço é `localhost` em `.env.example`

---

### SI-03.3 — Entidade `Video` e migration `CreateVideos`

**Description:** Criar a tabela `videos`, ligada ao canal do dono, com status, chaves de storage, metadados e o identificador público único.

**Technical actions:**

1. Criar `src/videos/video-status.enum.ts`: `VideoStatus` com `draft`, `processing`, `ready` e `error` (per `phase-03-videos/TD-09`)
2. Criar `src/videos/entities/video.entity.ts` conforme a seção Data Model: relação `ManyToOne` com `Channel` (`channel_id`, `ON DELETE CASCADE`, indexado), `public_id` `varchar(11)` único (per `phase-03-videos/TD-07`), `size_bytes` `bigint` com transformer para `number`, `metadata` `jsonb`
3. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` (enum `videos_status_enum`, FK, índice único, índice em `channel_id`), com `down()` que remove a tabela **e** o enum
4. Registrar a migration em `src/database/migrations.integration-spec.ts`
5. Estender `cleanAllTables` em `src/test/create-test-data-source.ts` para apagar `videos` antes de `channels`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `public_id`, default `draft`, cascade on channel delete, bigint ↔ number | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` | Integration: apply + revert remove table and enum | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.2 — configuração e banco atualizados

**Acceptance criteria:**

- `npm run migration:run` cria `videos` e `videos_status_enum`
- `npm run migration:revert` remove ambos sem deixar resíduos
- Inserir dois vídeos com o mesmo `public_id` falha com `23505`
- Um `size_bytes` de 10GiB é lido de volta como `number` igual a `10737418240`

---

### SI-03.4 — `StorageModule` (cliente S3 para MinIO)

**Description:** Encapsular o acesso ao storage S3-compatível (multipart, presign, leitura com Range, escrita e remoção) atrás de um `StorageService`. O módulo é usado pela API e pelo worker.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` e `src/storage/storage.service.ts` com dois `S3Client` configurados por `storageConfig` (`forcePathStyle: true`): o interno (`STORAGE_ENDPOINT`), que executa comandos, e o de assinatura pública (`STORAGE_PUBLIC_ENDPOINT`), que só presigna URLs entregues ao cliente (per `phase-03-videos/TD-02`)
2. `onModuleInit`: `HeadBucket` e, em `NotFound`, `CreateBucket` (bootstrap idempotente do bucket — a imagem do MinIO não tem shell para um container de init)
3. Métodos (per `phase-03-videos/TD-01`, `phase-03-videos/TD-06`, `phase-03-videos/TD-08`):
   - `createMultipartUpload(key, contentType)`
   - `presignUploadPart(key, uploadId, partNumber)` — cliente público
   - `listUploadedParts(key, uploadId)` — paginando `ListParts`
   - `completeMultipartUpload(key, uploadId, parts)`
   - `headObject(key)`
   - `getObject(key, range?)` — retorna stream + `ContentRange`/`ContentLength`
   - `presignGetObject(key)` — cliente interno, usado pelo worker
   - `putObject(key, body, contentType)`
   - `deleteObject(key)`
4. Converter erros do S3 (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`, `NotFound`) em exceções de domínio do storage, sem vazar tipos do SDK para os serviços de vídeo

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (real MinIO): multipart via presigned `PUT`, `listUploadedParts` for resume, invalid ETag → domain error, Range read, put/delete | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.2 — MinIO no Compose e `storageConfig`

**Acceptance criteria:**

- Um arquivo de ~6MB enviado em 2 partes por URLs pré-assinadas (`fetch` PUT do container de testes direto para `minio:9000`) é concluído e `headObject` reporta o tamanho exato
- Após enviar só a parte 1, `listUploadedParts` retorna apenas a parte 1 com seu ETag
- `getObject(key, 'bytes=0-9')` retorna 10 bytes e `ContentRange` `bytes 0-9/<size>`
- Concluir com ETag inválido lança a exceção de domínio de partes inválidas

---

### SI-03.5 — Identificador público e criação do rascunho

**Description:** Gerar o `public_id` curto e não enumerável e persistir o rascunho com retry em colisão, garantindo a unicidade pelo banco.

**Technical actions:**

1. Criar `src/videos/public-id.util.ts`: `generatePublicId()` com 11 caracteres base64url a partir de `crypto.randomBytes(8)` (64 bits; 8 bytes codificam exatamente 11 caracteres base64url) (per `phase-03-videos/TD-07`)
2. Criar `src/videos/videos.service.ts` com `createDraft(...)`: insere o `Video` com status `draft` e, em violação `23505` no índice de `public_id`, gera um novo id (até 5 tentativas). O título é derivado automaticamente do nome do arquivo sem extensão, truncado em 100 caracteres (pré-cadastro automático, sem input extra do usuário)
3. Métodos de leitura usados pelas próximas SIs: `findByPublicId`, `findOwnedByPublicId(publicId, userId)` (join com `channels.user_id`) e `findById`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: length 11, base64url alphabet, distinct values | `src/videos/public-id.util.spec.ts` |
| `VideosService` | Unit: retry on `public_id` collision, title derivation | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: draft persisted, ownership lookup by `user_id` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.3 — entidade `Video`

**Acceptance criteria:**

- Com o gerador forçado a repetir um `public_id` existente na primeira tentativa, `createDraft` persiste com um segundo id
- `findOwnedByPublicId` com usuário de outro canal retorna `null`
- `"Minhas Férias.final.mp4"` gera o título `"Minhas Férias.final"`

---

### SI-03.6 — `POST /videos`: pré-cadastro e início do upload

**Description:** Endpoint autenticado que, ao iniciar o upload, cria o rascunho, abre o multipart no storage e devolve o layout de partes definido pelo servidor.

**Technical actions:**

1. Adicionar `ChannelsService.findByUserId(userId)` (o canal do usuário, 1:1)
2. Criar `src/videos/video-uploads.service.ts` com `startUpload(userId, dto)`:
   - calcula `partCount = ceil(fileSize / partSize)` (per `phase-03-videos/TD-10`)
   - cria o rascunho (`storage_key = videos/{publicId}/original`)
   - chama `createMultipartUpload` e salva o `upload_id` no vídeo (per `phase-03-videos/TD-01`)
3. Criar `src/videos/dto/create-video-upload.dto.ts`:
   - `fileName`: string, 1–255
   - `fileSize`: inteiro, `1..VIDEO_UPLOAD_MAX_SIZE_BYTES`, validado no service contra o config
   - `contentType`: deve casar com `^video/`
4. Criar `src/videos/videos.controller.ts` (`@ApiTags('videos')`, `@ApiBearerAuth('access-token')`, `@SkipThrottle()` — o throttler global da Fase 02 é exclusivo de auth) e registrar `VideosModule` em `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` | Unit: part layout, size limit branch | `src/videos/video-uploads.service.spec.ts` |
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |
| `POST /videos` | E2E: 201 shape, 400 validation wiring, 401 without token | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.4, SI-03.5

**Acceptance criteria:**

- `POST /videos` com `{ fileName: "a.mp4", fileSize: 10737418240, contentType: "video/mp4" }` retorna `201` com `status: "draft"`, `publicId` de 11 caracteres, `upload.partSize: 67108864` e `upload.partCount: 160`
- `fileSize: 10737418241` retorna `400` com `error: "VALIDATION_ERROR"`
- `contentType: "image/png"` retorna `400` com `error: "VALIDATION_ERROR"`
- Sem token retorna `401`
- O vídeo existe no banco com status `draft` e `upload_id` preenchido logo após a resposta

---

### SI-03.7 — URLs de partes e retomada do upload

**Description:** Permitir ao dono obter URLs pré-assinadas por lote de partes e consultar as partes já enviadas para retomar um upload interrompido.

**Technical actions:**

1. `VideoUploadsService.signParts(userId, publicId, partNumbers)` e `listUploadedParts(userId, publicId)`, ambos exigindo dono + status `draft` (per `phase-03-videos/TD-01`)
2. `POST /videos/:publicId/upload/parts` com `SignUploadPartsDto` (`partNumbers`: 1–100 inteiros únicos em `1..partCount`), retornando `{ parts: [{ partNumber, url }], expiresAt }`
3. `GET /videos/:publicId/upload/parts`, retornando `{ parts: [{ partNumber, etag, size }] }`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.signParts` | Unit: part range validation, status branch | `src/videos/video-uploads.service.spec.ts` |
| Parts endpoints | E2E: sign → PUT to MinIO → list shows part; 404 for non-owner; 400 out of range | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- `POST /videos/:publicId/upload/parts` com `{ partNumbers: [1] }` retorna uma URL. O `PUT` dos bytes nessa URL responde `200` com `ETag`, e `GET .../upload/parts` lista a parte 1
- `partNumbers: [0]` ou acima de `partCount` retorna `400` `INVALID_UPLOAD_PARTS`
- Outro usuário recebe `404` `VIDEO_NOT_FOUND`
- Em vídeo fora de `draft`, retorna `409` `VIDEO_UPLOAD_NOT_IN_PROGRESS`

---

### SI-03.8 — Conclusão do upload e enfileiramento do processamento

**Description:** Concluir o multipart, verificar o tamanho real contra o declarado e, sem passar bytes pela API, mover o vídeo para `processing` e publicar o job na fila.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync` (conexão e `prefix` de `queueConfig`) e `src/videos/video-processing.constants.ts` (fila `video-processing`, job `process-video`) (per `phase-03-videos/TD-03`)
2. Criar `src/videos/video-processing.producer.ts`: `enqueue(videoId)` com `jobId = videoId`, `attempts` e backoff exponencial de `videoConfig` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-09`)
3. `VideoUploadsService.completeUpload(userId, publicId, parts)` (per `phase-03-videos/TD-10`):
   - `completeMultipartUpload` e depois `headObject`
   - se o tamanho real diferir do declarado: apaga o objeto, marca `error` com o motivo e lança `UPLOAD_SIZE_MISMATCH`
   - senão: limpa `upload_id`, status `processing` e enfileira o job
4. `POST /videos/:publicId/upload/complete` com `CompleteVideoUploadDto` (`parts: [{ partNumber, etag }]`, 1..10000) → `202 Accepted` com o vídeo

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.completeUpload` | Unit: size mismatch branch, status guard | `src/videos/video-uploads.service.spec.ts` |
| `VideoProcessingProducer` | Integration (real Redis): job added with `jobId`, attempts, backoff | `src/videos/video-processing.producer.integration-spec.ts` |
| `QueueModule` | Unit: compilation | `src/queue/queue.module.spec.ts` |
| `POST .../upload/complete` | E2E: 202 + status `processing` + job waiting; 400 invalid ETag; 409 second call | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.7

**Acceptance criteria:**

- Após enviar todas as partes, `POST .../upload/complete` retorna `202` com `status: "processing"`, e existe um job `process-video` com `jobId` = id do vídeo
- Uma segunda chamada retorna `409` `VIDEO_UPLOAD_NOT_IN_PROGRESS` sem duplicar o job
- Um ETag inválido retorna `400` `INVALID_UPLOAD_PARTS` e o vídeo continua `draft`
- Tamanho real diferente do declarado retorna `422` `UPLOAD_SIZE_MISMATCH`, o objeto é removido e o vídeo fica `error`

---

### SI-03.9 — `MediaService`: inspeção com ffprobe e captura de thumbnail

**Description:** Encapsular as chamadas a `ffprobe`/`ffmpeg` via `spawn` (argumentos em array, sem shell), lendo o vídeo por URL HTTP e devolvendo metadados normalizados e a thumbnail JPEG em memória.

**Technical actions:**

1. Criar `src/media/media.module.ts` e `src/media/media.service.ts` (per `phase-03-videos/TD-06`):
   - `probe(input)`: roda `ffprobe -v error -print_format json -show_format -show_streams` e normaliza `durationSeconds`, `width`, `height` e o `metadata` (formato, bitrate, codecs de vídeo e áudio, frame rate)
   - `captureThumbnail(input, atSeconds)`: roda `ffmpeg -ss <t> -i <input> -frames:v 1 -vf scale='min(1280,iw)':-2 -f image2pipe -vcodec mjpeg -` e devolve um `Buffer`
2. Lançar `MediaInputInvalidException` (permanente) quando não houver stream de vídeo ou o ffprobe rejeitar o arquivo; para os demais erros, lançar `MediaProcessingException`. O processo é encerrado se exceder um timeout de segurança

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaService` | Integration (real ffmpeg): probe of a fixture generated with `ffmpeg -f lavfi testsrc` (2s, 320x240, with audio), JPEG magic bytes, non-video input → permanent error | `src/media/media.service.integration-spec.ts` |

**Dependencies:** SI-03.2 — ffmpeg na imagem

**Acceptance criteria:**

- Um vídeo de teste de 2s gera `durationSeconds ≈ 2`, `width: 320`, `height: 240` e `metadata.videoCodec: "h264"`
- `captureThumbnail` devolve um buffer iniciado por `FF D8 FF`
- Um arquivo de texto lança `MediaInputInvalidException`

---

### SI-03.10 — Worker de processamento (container separado)

**Description:** Consumir os jobs `process-video` num processo Nest sem HTTP, rodando no serviço `video-worker` do Compose. Ele extrai metadados, gera e grava a thumbnail e conclui o ciclo `processing → ready | error` com retries.

**Technical actions:**

1. Criar `src/video-processing/video-processing.processor.ts` (`@Processor('video-processing')` + `WorkerHost`), seguindo o fluxo (per `phase-03-videos/TD-04`, `phase-03-videos/TD-06`, `phase-03-videos/TD-09`):
   1. carrega o vídeo; se não existir, falha sem retry; se já estiver `ready`, encerra (idempotente — entrega at-least-once)
   2. gera a URL interna com `presignGetObject`, roda `probe` e captura o frame em 10% da duração
   3. grava a thumbnail em `videos/{publicId}/thumbnail.jpg` e chama `VideosService.markReady`
   4. em erro: `MediaInputInvalidException` vira `UnrecoverableError`; na última tentativa (ou erro permanente) chama `VideosService.markError` com a mensagem; o erro é sempre relançado para o BullMQ registrar a falha
2. Adicionar `markReady` e `markError` ao `VideosService` (a escrita do `Video` continua no `VideosModule`)
3. Criar `src/video-processing/video-processing.module.ts` e `src/worker.module.ts` (Config + TypeORM via as factories extraídas na SI-03.2, `QueueModule`, `StorageModule`, `MediaModule`, `VideosModule`, processor)
4. Criar `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks`) e o script `start:worker`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProcessor` | Unit: idempotent skip, permanent vs transient failure, last-attempt `markError` | `src/video-processing/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` | Integration (real DB + MinIO + ffmpeg): `ready` with duration, metadata and thumbnail object; non-video file → `error` | `src/video-processing/video-processing.processor.integration-spec.ts` |
| `WorkerModule` | Unit: compilation | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.8, SI-03.9

**Acceptance criteria:**

- Um job para um vídeo válido leva o status a `ready`, com `duration_seconds`, `width`, `height`, `metadata`, `thumbnail_key` e `processed_at` preenchidos, e o objeto da thumbnail existe no MinIO
- Um arquivo que não é vídeo termina em `error` com `processing_error`, sem novas tentativas
- `docker compose logs video-worker` mostra o worker conectado à fila e processando um upload feito pela API

---

### SI-03.11 — `GET /videos/:publicId`: acompanhamento pelo dono

**Description:** Permitir ao dono consultar o vídeo e seu status de processamento (polling após o upload).

**Technical actions:**

1. `GET /videos/:publicId` (autenticado, dono) retornando `VideoResponseDto` (Data Model → campos expostos); vídeos de outros donos ou inexistentes retornam `404` `VIDEO_NOT_FOUND`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `GET /videos/:publicId` | E2E: 200 shape for owner, 404 for other user, 401 anonymous | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- O dono recebe `200` com `publicId`, `title`, `status`, `sizeBytes`, `durationSeconds`, `width`, `height`, `processingError` e as URLs relativas de stream, download e thumbnail
- Outro usuário autenticado recebe `404` `VIDEO_NOT_FOUND`

---

### SI-03.12 — Streaming com HTTP Range e entrega da thumbnail

**Description:** Reproduzir vídeos `ready` sem download completo: a API repassa o header `Range` ao storage e responde `206 Partial Content` (per `phase-03-videos/TD-08`). Também serve a thumbnail gerada, já que o bucket é privado.

**Technical actions:**

1. Criar `src/videos/range.util.ts`: `parseRange(header, size)` para um único intervalo (`bytes=a-b`, `bytes=a-` e sufixo `bytes=-n`). Retorna `undefined` quando o header está ausente, tem sintaxe inválida ou pede múltiplos intervalos (nesses casos responde-se `200` completo) e `unsatisfiable` quando o início ≥ tamanho
2. Criar `src/videos/video-delivery.service.ts`: `openVideo(publicId, rangeHeader)` (só vídeos `ready`; os demais → `404` `VIDEO_NOT_FOUND`) e `openThumbnail(publicId)`
3. `GET /videos/:publicId/stream` (`@Public()`, `@Res()`):
   - sem Range: `200` com `Accept-Ranges: bytes`, `Content-Length` e `Content-Type`
   - com Range: `206` com `Content-Range`
   - Range insatisfatível: `416` `RANGE_NOT_SATISFIABLE` com `Content-Range: bytes */<size>`
   - o corpo do `GetObject` é encaminhado por `pipeline`
4. `GET /videos/:publicId/thumbnail` (`@Public()`): `image/jpeg`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `parseRange` | Unit: open/closed/suffix ranges, clamping, multi-range, unsatisfiable | `src/videos/range.util.spec.ts` |
| `GET /videos/:publicId/stream` | E2E: 206 + exact bytes, 200 without Range, 416, 404 for `processing` video, anonymous access | `test/videos.e2e-spec.ts` |
| `GET /videos/:publicId/thumbnail` | E2E: 200 `image/jpeg` | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.10, SI-03.11

**Acceptance criteria:**

- `GET /videos/:publicId/stream` com `Range: bytes=0-1023` retorna `206`, `Content-Range: bytes 0-1023/<size>` e exatamente os primeiros 1024 bytes do arquivo enviado, sem token
- Sem `Range` retorna `200` com `Accept-Ranges: bytes`
- `Range: bytes=<size>-` retorna `416`
- Um vídeo em `processing` retorna `404`

---

### SI-03.13 — Download do vídeo

**Description:** Permitir ao usuário baixar o arquivo original com o nome original, reutilizando a entrega por Range (downloads retomáveis).

**Technical actions:**

1. `GET /videos/:publicId/download` (`@Public()`): mesma entrega da SI-03.12 com `Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<encoded original_file_name>` (per `phase-03-videos/TD-08`)
2. Teste e2e do fluxo completo: `POST /videos` → parts → `PUT` no MinIO → complete → processor executado no próprio teste (fila com `QUEUE_PREFIX` de teste, isolada do `video-worker` do Compose) → `GET` mostra `ready` → stream e download

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `GET /videos/:publicId/download` | E2E: 200 attachment + full bytes, 206 with Range | `test/videos.e2e-spec.ts` |
| Full flow | E2E: upload → process → stream → download | `test/videos-flow.e2e-spec.ts` |

**Dependencies:** SI-03.12

**Acceptance criteria:**

- `GET /videos/:publicId/download` retorna `200`, `Content-Disposition` com `attachment` e o nome original, e um corpo byte a byte igual ao arquivo enviado
- O fluxo completo termina com o vídeo `ready`, `durationSeconds > 0` e thumbnail `image/jpeg`

---

### SI-03.14 — Contrato OpenAPI e documentação

**Description:** Manter o contrato FE↔BE e a documentação de arquitetura consistentes com o código entregue (per `openapi-docs-nestjs/TD-02` e IC-2 resolvido em `phase-03-videos/TD-08`).

**Technical actions:**

1. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export`
2. Atualizar `docs/diagrams/software-arch.mermaid`: a fila passa de `TBD` para `BullMQ (Redis)` e o frontend faz streaming pela API (em vez de direto do storage)
3. Atualizar o `CLAUDE.md` raiz (Architecture, fila definida, streaming via API) e o `nestjs-project/CLAUDE.md`:
   - serviços `minio`, `redis` e `video-worker`, com verificação de prontidão
   - comandos do worker
   - seção do módulo de vídeos: endpoints, ciclo de status, chaves de storage e isolamento dos testes por `QUEUE_PREFIX`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `openapi.json` | Integration: export includes `/videos` paths | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.13

**Acceptance criteria:**

- `openapi.json` contém os caminhos `/videos`, `/videos/{publicId}/upload/parts`, `/videos/{publicId}/upload/complete`, `/videos/{publicId}/stream` e `/videos/{publicId}/download`
- Os comandos e serviços citados nos `CLAUDE.md` existem no `compose.yaml` e no `package.json`

---

## Technical Specifications

### Data Model

#### Video (`videos`)

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| `id` | `uuid` | PK, generated | Internal id; used as the queue `jobId` |
| `public_id` | `varchar(11)` | NOT NULL, UNIQUE | base64url, 66 bits (per `phase-03-videos/TD-07`) |
| `channel_id` | `uuid` | NOT NULL, FK → `channels.id` ON DELETE CASCADE, indexed | Owner channel (1:1 with user) |
| `title` | `varchar(100)` | NOT NULL | Derived from the file name at pre-registration |
| `status` | `videos_status_enum` (`draft`, `processing`, `ready`, `error`) | NOT NULL, default `draft` | per `phase-03-videos/TD-09` |
| `original_file_name` | `varchar(255)` | NOT NULL | Used in the download `Content-Disposition` |
| `content_type` | `varchar(100)` | NOT NULL | `video/*`, sent as stream `Content-Type` |
| `size_bytes` | `bigint` | NOT NULL | Declared at start, verified at completion; transformer → `number` |
| `storage_key` | `varchar(255)` | NOT NULL | `videos/{public_id}/original` |
| `upload_id` | `varchar(255)` | NULL | S3 multipart `UploadId` while `draft`; cleared on completion |
| `thumbnail_key` | `varchar(255)` | NULL | `videos/{public_id}/thumbnail.jpg` when `ready` |
| `duration_seconds` | `double precision` | NULL | From ffprobe `format.duration` |
| `width` | `integer` | NULL | Video stream width |
| `height` | `integer` | NULL | Video stream height |
| `metadata` | `jsonb` | NULL | `{ formatName, bitRate, videoCodec, audioCodec, frameRate }` |
| `processing_error` | `text` | NULL | Last failure message when `error` |
| `processed_at` | `timestamptz` | NULL | When it became `ready` |
| `created_at` / `updated_at` | `timestamp` | NOT NULL | `CreateDateColumn` / `UpdateDateColumn` |

Status transitions: `draft → processing` (upload completed, SI-03.8); `draft → error` (size mismatch, SI-03.8); `processing → ready` (SI-03.10); `processing → error` (attempts exhausted or permanent input error, SI-03.10).

### API Contracts

#### POST /videos (SI-03.6)

Request:

```json
{ "fileName": "ferias.mp4", "fileSize": 10737418240, "contentType": "video/mp4" }
```

Response `201`:

```json
{
  "video": { "...": "VideoResponse" },
  "upload": { "partSize": 67108864, "partCount": 160, "maxPartsPerRequest": 100 }
}
```

#### POST /videos/{publicId}/upload/parts (SI-03.7)

Request: `{ "partNumbers": [1, 2, 3] }` → `200`:

```json
{ "parts": [{ "partNumber": 1, "url": "http://minio:9000/streamtube-videos/videos/aB3...?X-Amz-..." }], "expiresAt": "2026-12-09T22:00:00.000Z" }
```

The client sends `PUT <url>` with the part bytes (`partSize`, except the last one) directly to the storage and keeps the `ETag` response header.

#### GET /videos/{publicId}/upload/parts (SI-03.7)

`200`: `{ "parts": [{ "partNumber": 1, "etag": "\"9b2c...\"", "size": 67108864 }] }`. The client re-uploads only the missing parts (resume).

#### POST /videos/{publicId}/upload/complete (SI-03.8)

Request: `{ "parts": [{ "partNumber": 1, "etag": "\"9b2c...\"" }] }` → `202` with `VideoResponse` (`status: "processing"`).

#### GET /videos/{publicId} (SI-03.11)

`200` `VideoResponse`:

```json
{
  "id": "uuid",
  "publicId": "aB3dE5fG7hJ",
  "title": "ferias",
  "status": "ready",
  "originalFileName": "ferias.mp4",
  "contentType": "video/mp4",
  "sizeBytes": 10737418240,
  "durationSeconds": 125.4,
  "width": 1920,
  "height": 1080,
  "metadata": { "formatName": "mov,mp4,m4a,3gp,3g2,mj2", "bitRate": 685000, "videoCodec": "h264", "audioCodec": "aac", "frameRate": 30 },
  "processingError": null,
  "streamUrl": "/videos/aB3dE5fG7hJ/stream",
  "downloadUrl": "/videos/aB3dE5fG7hJ/download",
  "thumbnailUrl": "/videos/aB3dE5fG7hJ/thumbnail",
  "createdAt": "2026-12-09T21:00:00.000Z",
  "processedAt": "2026-12-09T21:01:10.000Z"
}
```

`thumbnailUrl` is `null` until the video is `ready`.

#### GET /videos/{publicId}/stream (SI-03.12)

- Request header `Range: bytes=<start>-<end>` (optional, single range).
- `206`: `Content-Range: bytes <start>-<end>/<size>`, `Content-Length`, `Accept-Ranges: bytes`, `Content-Type: <content_type>`, partial body.
- `200`: full body (no or ignored `Range`).
- `416`: `Content-Range: bytes */<size>` + error envelope.

#### GET /videos/{publicId}/download (SI-03.13)

Same as `/stream` plus `Content-Disposition: attachment; filename="<ascii fallback>"; filename*=UTF-8''<percent-encoded original name>`.

#### GET /videos/{publicId}/thumbnail (SI-03.12)

`200` `image/jpeg` body; `404` `VIDEO_NOT_FOUND` when the video is not `ready`.

#### Validation Rules

| Field | Rule |
|-------|------|
| `fileName` | string, 1–255 chars |
| `fileSize` | integer ≥ 1 and ≤ `VIDEO_UPLOAD_MAX_SIZE_BYTES` (10GiB) |
| `contentType` | matches `^video/[a-z0-9.+-]+$` |
| `partNumbers` | 1–100 unique integers within `1..partCount` |
| `parts` | 1–10000 items, `partNumber` integer ≥ 1, `etag` non-empty string |

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| `POST /videos` | 401 | 201 (creates in own channel) | 201 |
| `POST /videos/:publicId/upload/parts` | 401 | 404 | 200 |
| `GET /videos/:publicId/upload/parts` | 401 | 404 | 200 |
| `POST /videos/:publicId/upload/complete` | 401 | 404 | 202 |
| `GET /videos/:publicId` | 401 | 404 | 200 |
| `GET /videos/:publicId/stream` | 200/206 (`ready` only) | 200/206 (`ready` only) | 200/206 (`ready` only) |
| `GET /videos/:publicId/download` | 200/206 (`ready` only) | 200/206 (`ready` only) | 200/206 (`ready` only) |
| `GET /videos/:publicId/thumbnail` | 200 (`ready` only) | 200 (`ready` only) | 200 (`ready` only) |

Non-owners receive `404` (not `403`) so the existence of another user's drafts is not revealed. Visibility rules (public/unlisted/published) are Phase 04; until then every `ready` video is reachable by its unique URL. All `/videos` routes use `@SkipThrottle()` (the throttler is scoped to auth per `phase-02-auth/TD-08`).

### Error Catalog

| `error` | HTTP | When |
|---------|------|------|
| `VALIDATION_ERROR` | 400 | DTO validation (size above 10GiB, non-`video/*`, malformed parts) |
| `INVALID_UPLOAD_PARTS` | 400 | Part number outside `1..partCount`, or storage rejects the parts (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`) |
| `VIDEO_NOT_FOUND` | 404 | Unknown `publicId`, not the owner, or (public delivery) not `ready` |
| `CHANNEL_NOT_FOUND` | 404 | Authenticated user without a channel (data inconsistency) |
| `VIDEO_UPLOAD_NOT_IN_PROGRESS` | 409 | Parts/complete on a video that is not `draft` |
| `UPLOAD_SIZE_MISMATCH` | 422 | Stored object size differs from the declared `fileSize` |
| `RANGE_NOT_SATISFIABLE` | 416 | `Range` start beyond the object size |
| `INVALID_TOKEN` | 401 | Missing/invalid access token (inherited guard) |

Worker-side failure reasons (stored in `processing_error`, not HTTP): invalid media (no video stream / unreadable — permanent, no retry) and processing failures after all attempts.

### Events/Messages

#### `video-processing` / `process-video`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoProcessingProducer` (per `phase-03-videos/TD-05`)
**Consumer:** `VideoProcessingProcessor` in the `video-worker` container (per `phase-03-videos/TD-04`)
**Trigger:** successful `POST /videos/:publicId/upload/complete` after the size check
**Job options:** `jobId = videoId` (deduplication), `attempts = VIDEO_PROCESSING_ATTEMPTS` (3), `backoff = { type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS }`, `removeOnComplete`/`removeOnFail` bounded (per `phase-03-videos/TD-09`)
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-03`); the processor is idempotent (a `ready` video is skipped)
**Key isolation:** Redis keys use `QUEUE_PREFIX` (`streamtube`); test suites use their own prefix so the Compose worker never consumes test jobs.

---

## Dependency Map

```
SI-03.1 (no deps)
└── SI-03.2
    ├── SI-03.3
    │   └── SI-03.5
    ├── SI-03.4
    └── SI-03.9

SI-03.4 + SI-03.5
└── SI-03.6
    ├── SI-03.7
    │   └── SI-03.8
    └── SI-03.11

SI-03.8 + SI-03.9
└── SI-03.10

SI-03.10 + SI-03.11
└── SI-03.12
    └── SI-03.13
        └── SI-03.14
```

Linearized implementation order: SI-03.1 → SI-03.2 → SI-03.3, SI-03.4, SI-03.9 (parallel) → SI-03.5 → SI-03.6 → SI-03.7, SI-03.11 (parallel) → SI-03.8 → SI-03.10 → SI-03.12 → SI-03.13 → SI-03.14

## Deliverables

- [ ] Baseline green: migrations spec idempotent and `npm run lint` with 0 errors
- [ ] `minio`, `redis` and `video-worker` services in `compose.yaml`; ffmpeg in the image
- [ ] `videos` table via `CreateVideos` migration, linked to the owner channel
- [ ] Upload up to 10GB through presigned S3 multipart — no video byte through the API; resumable via `GET .../upload/parts`
- [ ] Automatic draft pre-registration when the upload starts
- [ ] Automatic processing in the worker: duration, metadata and thumbnail; lifecycle `draft → processing → ready | error` with retries
- [ ] Unique 11-char public id per video (DB-enforced)
- [ ] Streaming with HTTP Range (`206 Partial Content`) and download with the original file name
- [ ] `openapi.json`, C4 diagram and both `CLAUDE.md` consistent with the code
- [ ] All tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
