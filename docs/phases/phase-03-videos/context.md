---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-14T18:30:00-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T18:30:00-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-14T18:30:00-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Depends on:** Fase 01 — Configuração Base do Projeto; Fase 02 — Cadastro, Login e Gerenciamento de Conta (backend slice `phase-02-auth`).

**Subprojects:** `nestjs-project/` only. `next-frontend/` already has the auth screens (`phase-02-auth-frontend`, completed). Video screens are not part of this phase.

**Capabilities:**

- Object storage for video files and thumbnails
- Background processing queue and a worker
- Upload up to 10GB that does not hold the file inside the API
- Draft row created when the upload starts
- Automatic processing: duration and metadata
- Automatic thumbnail from a frame
- Unique URL per video
- Streaming without a full download
- Download for the channel owner

**Neighbors:** Fase 04 edits title, description, category, visibility, and custom thumbnails. Fase 05 is the anonymous player. This phase does not publish videos or open them to anonymous callers.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Background queue | decided | A (BullMQ + Redis) | @nestjs/bullmq, bullmq |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | 10GB upload | decided | A (presigned multipart) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Worker and FFmpeg | decided | A (separate container + system ffmpeg) | — |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Unique URL | decided | A (11-char base62 public id) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Streaming and download | decided | A (presigned GET, storage serves Range) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Status cycle | decided | A (draft → processing → ready \| error) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Infra | Local S3 image | decided | A (pgsty/silo) | — |

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-07 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-03 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-06 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-06 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-03 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-04 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-05 |
| Download do vídeo pelo usuário | phase-03-videos/TD-05 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis. The work is a job with retries, and the NestJS queue skill already documents `@nestjs/bullmq`.

**Libraries:** `@nestjs/bullmq`, `bullmq`

### phase-03-videos/TD-02

**Recommendation:** Presigned S3 multipart upload. The API stores metadata and an upload id; the file goes to object storage.

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

### phase-03-videos/TD-03

**Recommendation:** A second Compose service runs the Nest worker. The dev image installs Debian `ffmpeg` / `ffprobe`. The processor spawns those binaries.

**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** 11-character base62 id from `crypto.randomBytes`, unique index, retry on `23505`.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Presigned GET. Object storage answers `206 Partial Content`. Download adds `Content-Disposition: attachment`. Owner-only until Phase 05.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** `draft → processing → ready | error`. Three attempts, exponential backoff, owner retry from `error`, abort deletes the draft.

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** `pgsty/silo` as the local S3 server because `minio/minio` and `quay.io/minio/minio` no longer allow anonymous pulls. The AWS SDK and bucket layout stay the same.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** `@nestjs/config` with `registerAs` factories.

**Libraries:** `@nestjs/config`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi schema in `env.validation.ts`.

**Libraries:** `joi`

### phase-01-configuracao-base/TD-03

**Recommendation:** One namespaced config file per domain.

**Libraries:** —

### phase-02-auth/TD-06

**Recommendation:** class-validator DTOs and the global ValidationPipe.

**Libraries:** `class-validator`, `class-transformer`

### phase-02-auth/TD-07

**Recommendation:** `DomainException` mapped to `{ statusCode, error, message }`.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** `@nestjs/throttler`. The implementation registers `ThrottlerGuard` as a global `APP_GUARD` at 10 requests per minute. Video routes raise that limit because status polling and part refresh are chatty.

**Libraries:** `@nestjs/throttler`

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs` factories in `src/config/`. _(from phase 01)_
- Env variables are validated by Joi in `src/config/env.validation.ts`. _(from phase 01)_
- `synchronize: false`. Schema changes ship as migrations. _(from phase 01)_
- HTTP errors use `{ statusCode, error, message }` and a domain error code. _(from phase 02)_
- DTOs use class-validator. Unknown properties are rejected. _(from phase 02)_
- `JwtAuthGuard` is global. Protected routes read `@CurrentUser()`. _(from phase 02)_
- Compose service names are the hosts (`db`, `redis`, `minio`). _(from CLAUDE.md)_
- Tests follow `testing-guide-nestjs-project`: `*.spec.ts`, `*.integration-spec.ts`, `*.e2e-spec.ts`. _(from phase 02)_
- OpenAPI decorators on controllers match `AuthController` (`@ApiTags`, `@ApiBearerAuth('access-token')`, `ApiErrorEnvelope`). _(from task openapi-docs-nestjs)_

## Inherited Deferred Capabilities

_No inherited deferred capabilities. The auth screens deferred by `phase-02-auth` were delivered by `phase-02-auth-frontend`._

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Video player, anonymous watch, view count | deferred | Phase 05 | — |
| Edit title, description, category, visibility, custom thumbnail | deferred | Phase 04 | — |
| Comments, likes, subscriptions | deferred | Phase 06 | — |

## Testing Requirements

Refer to `testing-guide-nestjs-project`. New behavior is covered by unit tests for helpers and `VideosService`, integration tests that use the real database and object storage, and an e2e test that uploads a tiny MP4 through a presigned URL, waits for the worker, and requests a byte range from storage. Do not mock MinIO, Redis, Postgres, or FFmpeg when the Compose services are up.
