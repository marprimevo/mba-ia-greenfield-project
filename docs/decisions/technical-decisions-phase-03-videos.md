---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-14
scope_description: "Backend video upload and processing: object storage layout, direct upload of files up to 10GB, background queue, FFmpeg worker, unique public URL, ranged streaming, download, and the draft-to-ready status cycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — video module, migration, MinIO-compatible object storage, BullMQ queue, and the FFmpeg worker container.
- `next-frontend/` — out of scope. Phase 03 delivers the API, storage, queue, and worker. The video player UI belongs to Phase 05.

---

## TD-01: Background Queue

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as TBD. Video processing (ffprobe + thumbnail) is a long job that must not run inside the HTTP request. The NestJS best-practices skill already points at `@nestjs/bullmq` for this kind of work. The queue has to be its own Compose service.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)

A job queue with retries, exponential backoff, and a separate Worker process. Redis is one small container.

- **Pros:** First-class NestJS integration (`BullModule`, `@Processor`, `WorkerHost`). Job attempts and backoff match the failure cycle. The API only publishes; a second container consumes.
- **Cons:** Adds Redis. Job payloads should stay small (video id only); the bytes live in object storage.

### Option B: RabbitMQ + `@nestjs/microservices`

A broker with competing consumers.

- **Pros:** Strong at fan-out between many services.
- **Cons:** Retry, backoff, and delayed jobs are extra work on top of the broker. Heavier than this phase needs. No existing NestJS microservice transport in the codebase.

### Option C: Database-backed queue (pg-boss or Postgres LISTEN/NOTIFY)

Reuse PostgreSQL so Compose gains no new service.

- **Pros:** One less container.
- **Cons:** Long FFmpeg jobs sit on the same database that serves the API. The phase acceptance asks for a queue service that comes up in Compose beside storage and the worker.

**Recommendation:** **Option A (BullMQ + Redis).** The work is a job, not a multi-service event bus, and the project skill already documents this path.

**Decision:** A (BullMQ + Redis)

**Libraries:** `@nestjs/bullmq`, `bullmq`, Redis 7 in Compose (`redis`)

---

## TD-02: Upload of Files up to 10GB

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** The project plan says a 10GB upload must not stall the system and must be resumable after a dropped connection. The global `ThrottlerGuard` allows 10 requests per minute. The API already uses a JSON body limit suitable for metadata, not for multi-gigabyte bodies.

**Options:**

### Option A: S3 multipart upload with presigned part URLs

`POST /videos` creates the draft row and a multipart upload, then returns presigned `PUT` URLs. The client sends bytes to object storage. `POST /videos/:publicId/complete` finalizes the upload and enqueues processing. A refresh endpoint re-signs part numbers so an expired URL can be resumed. The `uploadId` is stored on the draft.

- **Pros:** The API never holds the file. S3 multipart is resumable per part. One initiate call returns every part URL, so a 10GB object does not spend the 10 req/min budget on signing. Presigned URLs expire and can be refreshed.
- **Cons:** The client must speak the multipart protocol (part numbers and ETags). Part size must respect the S3 minimum (5MB except the last part).

### Option B: Proxy the file through the NestJS API

A single `multipart/form-data` request streamed to storage.

- **Pros:** One HTTP call for the client.
- **Cons:** The API process holds the connection for the whole transfer. A 10GB body stalls workers and fails the phase acceptance ("passar o arquivo de 10GB pela API").

### Option C: tus resumable protocol

A dedicated tus server or `@tus/server` in front of storage.

- **Pros:** Resume is a product of the protocol.
- **Cons:** A second upload protocol beside S3, which the storage client would still have to finish with multipart or a single PUT. More moving parts than this phase needs.

**Recommendation:** **Option A.** It is the S3-native way to move 10GB without occupying the API, and the stored `uploadId` is what makes a dropped connection resumable.

**Decision:** A (presigned multipart upload)

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-03: Worker Process and Media Tooling

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); geração automática de thumbnail a partir de um frame do vídeo

**Context:** The container diagram shows a Video Worker that consumes the queue, reads and writes storage, and updates the database. The dev image is `node:25.6.0-slim` and today only installs `procps` and `curl`.

**Options:**

### Option A: Separate Compose service, same codebase, system `ffmpeg` / `ffprobe`

`worker` runs `npm run start:worker`, a Nest application context with the BullMQ processor. The dev image installs Debian `ffmpeg` (which ships `ffprobe`). The processor downloads the object to a temp file, runs `ffprobe -print_format json`, extracts one JPEG frame with `ffmpeg`, uploads the thumbnail, and updates the row. Commands are spawned with an argument array, not a shell.

- **Pros:** One codebase and one image. The API process does not run FFmpeg. `ffprobe` JSON is enough for duration, codec, dimensions, and bitrate.
- **Cons:** The image grows by the FFmpeg packages. The worker must wait until `node_modules` exists on the shared volume.

### Option B: `fluent-ffmpeg` inside the API process

Call FFmpeg from the request that completes the upload.

- **Pros:** No second process.
- **Cons:** The HTTP request waits on FFmpeg. A wrapper library drifts from the CLI. This contradicts the container diagram.

### Option C: A standalone worker image with its own Node project

- **Pros:** The API image stays smaller.
- **Cons:** Two Dockerfiles and duplicated config for a phase that shares entities, storage, and the queue.

**Recommendation:** **Option A.** It matches the diagram (API publishes, worker consumes) and keeps media commands on the system binaries.

**Decision:** A (separate worker container + system ffmpeg/ffprobe)

---

## TD-04: Unique Public URL

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** The project plan asks for a short URL that never collides. Internal row ids are UUIDs. Channel nicknames already retry on Postgres unique violations (`23505`).

**Options:**

### Option A: 11-character base62 id from `crypto.randomBytes`

Alphabet `0-9A-Za-z`, length 11, unique index on `videos.public_id`, retry up to 5 times on unique violation. Routes use this id (`/videos/:publicId`).

- **Pros:** Short and URL-safe. No new dependency. The Nest project compiles as CommonJS, so an ESM-only id library would be a build hazard. Collision space is 62^11.
- **Cons:** `byte % 62` has a small modulo bias. Irrelevant at this length for a course platform.

### Option B: UUID in the public path

- **Pros:** Uniqueness is built into the generator. No retry loop.
- **Cons:** The plan asks for a short URL. A UUID is 36 characters.

### Option C: `nanoid`

- **Pros:** Well-known, unbiased.
- **Cons:** nanoid 5 is ESM-only and this package runs through `ts-node` CommonJS. Pinning nanoid 3 adds a dependency the standard library already covers.

**Recommendation:** **Option A.** Same retry idea as nicknames, no extra package.

**Decision:** A (11-character base62 public id)

---

## TD-05: Streaming and Download

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo); download do vídeo pelo usuário

**Context:** The container diagram connects the client to object storage for streaming, not through the API. Phase 03 has no player UI. The API must still give the caller a URL that supports HTTP Range. Playback and download in this phase are limited to the channel owner; anonymous viewing is Phase 05.

**Options:**

### Option A: Presigned GET, storage answers Range itself

`GET /videos/:publicId/playback` returns a short-lived presigned GET. Object storage answers `206 Partial Content` when the client sends `Range`. Download is the same GET with `ResponseContentDisposition=attachment`. The SDK uses `forcePathStyle: true` and endpoint `http://minio:9000` inside Compose.

- **Pros:** The API does not proxy 10GB. Range support is part of the S3 API. Matches the diagram.
- **Cons:** The URL host must be reachable by the caller. Inside Compose that host is `minio`. A later frontend will need a public endpoint; that is not this phase.

### Option B: API proxy with `Accept-Ranges`

The Nest handler reads the object and writes a 206 response.

- **Pros:** One hostname for the client.
- **Cons:** Video bytes flow through the API again. That repeats the problem TD-02 removed.

**Recommendation:** **Option A.** Streaming means the storage server, not the API, slices the object.

**Decision:** A (presigned GET; storage serves Range)

---

## TD-06: Status Cycle and Processing Failure

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho; processamento automático após o upload

**Context:** The phase needs a visible lifecycle: draft, then processing, then ready or error. A failed FFmpeg run must not leave the row stuck in `processing` after retries are exhausted. The owner needs a way to run the job again.

**Options:**

### Option A: `draft → processing → ready | error`, three BullMQ attempts, owner retry

Initiate creates `draft`. Complete moves the row to `processing` only after `CompleteMultipartUpload` succeeds, then enqueues `{ videoId }` with 3 attempts and exponential backoff (2s). The worker is idempotent when status is already `ready`. On the final failed attempt the worker sets `error` and stores `error_message`. `POST /videos/:publicId/retry` is owner-only and only accepted from `error`. Abort deletes a draft and its multipart upload.

- **Pros:** Each state maps to a real step. Retries cover transient ffprobe/storage failures. The owner is not stuck after the final failure. Abort does not leave an orphan draft.
- **Cons:** A crash between complete and enqueue can leave `processing` without a job. Complete catches that and writes `error`, which retry can pick up.

### Option B: Two states only (`draft`, `ready`) and a synchronous process call

- **Pros:** Smaller schema.
- **Cons:** No place to record a failure, and the complete request would wait on FFmpeg.

**Recommendation:** **Option A.**

**Decision:** A (`draft | processing | ready | error`, 3 attempts, owner retry, abort deletes the draft)

---

## TD-07: Local S3 Server Image

**Scope:** Repo-wide / Infra

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage product is fixed: S3-compatible object storage, MinIO locally. On 2026-12-14 `docker pull minio/minio` returns "repository does not exist" and `quay.io/minio/minio` returns 401 for anonymous pulls. The SDK code does not change if the server speaks the S3 API.

**Options:**

### Option A: `pgsty/silo` (MinIO fork, same server command and env)

Image `pgsty/silo:latest`, command `server /data --console-address ":9001"`, `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`. One bucket `streamtube`. Keys `channels/{channelId}/videos/{videoId}/original.{ext}` and `.../thumbnail.jpg`. The API creates the bucket and a CORS rule that exposes `ETag` so a browser can read part ETags later.

- **Pros:** Pulls anonymously. Same env vars and `server` command as MinIO. The AWS SDK with `forcePathStyle` talks to it as S3.
- **Cons:** It is a fork, not the MinIO-published image. Production can still point `S3_ENDPOINT` at AWS S3 or at MinIO if that registry becomes reachable again.

### Option B: Build MinIO from source inside the repo

- **Pros:** Bit-for-bit upstream.
- **Cons:** A Go build on every Compose start. Out of proportion for this phase.

**Recommendation:** **Option A.** The phase needs a real S3 server in Compose today.

**Decision:** A (`pgsty/silo` as the local S3 server; AWS SDK unchanged)

---

## Decisions Summary

| ID | Decision | Recommendation | Choice |
|----|----------|----------------|--------|
| TD-01 | Background queue | BullMQ + Redis | A |
| TD-02 | 10GB upload | Presigned multipart | A |
| TD-03 | Worker and media tools | Separate container + system ffmpeg | A |
| TD-04 | Unique URL | 11-char base62 public id | A |
| TD-05 | Streaming and download | Presigned GET, storage serves Range | A |
| TD-06 | Status cycle | draft → processing → ready \| error, retry | A |
| TD-07 | Local S3 image | pgsty/silo | A |
