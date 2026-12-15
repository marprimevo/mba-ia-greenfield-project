---
kind: phase
name: phase-03-videos
test_specs_aware: false
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-14T18:35:00-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-14T18:36:00-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T18:30:00-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Accept video uploads up to 10GB without holding the file in the API, persist a draft owned by the caller's channel, process the object in a background worker (duration, metadata, thumbnail), and expose a unique URL plus presigned playback and download URLs.

---

## Step Implementations

### SI-03.1 — Storage, Queue, and Worker in Compose

**Description:** Add Redis, the S3-compatible server, and the worker service. Install FFmpeg in the dev image. Add `storage` and `redis` config namespaces and Joi keys.

**Technical actions:**

- Extend `Dockerfile.dev` with the Debian `ffmpeg` package (provides `ffmpeg` and `ffprobe`)
- Add Compose services `redis` (`redis:7-alpine`), `minio` (`pgsty/silo`, command `server /data --console-address ":9001"`), and `worker`
- Point `nestjs-api` and `worker` at `DB_HOST=db`, `REDIS_HOST=redis`, `S3_ENDPOINT=http://minio:9000` with `S3_FORCE_PATH_STYLE=true`
- Worker command waits until `node_modules/@nestjs/bullmq` exists, then runs `npm run start:worker`
- Add `src/config/storage.config.ts` and `src/config/redis.config.ts` via `registerAs`
- Extend `env.validation.ts` and `.env.example` with `S3_*` and `REDIS_*`

**Tests:** No new test file. Existing e2e still boots once the new services are healthy.

**Dependencies:** None

**Acceptance criteria:**

- `docker compose up -d` starts `db`, `redis`, `minio`, `mailpit`, `nestjs-api`, and `worker`
- Inside the network, `redis` and `minio` resolve as hostnames
- `ffmpeg -version` and `ffprobe -version` succeed in the API image

---

### SI-03.2 — Video Entity and Channel Lookup

**Description:** Persist videos owned by a channel. Generate `public_id` with a unique index. Add `ChannelsService.findByUserId`.

**Technical actions:**

- Create `Video` in `src/videos/entities/video.entity.ts` with `channel_id`, `public_id`, `title`, `status`, `mime_type`, `size_bytes`, `upload_id`, `original_key`, `thumbnail_key`, `duration_seconds`, `metadata` jsonb, `error_message`, timestamps
- `@ManyToOne` to `Channel` and `@OneToMany` back. `onDelete: CASCADE`
- Migration `CreateVideos`
- `ChannelsService.findByUserId`
- Include `Video` in test data sources that already load `Channel`
- `cleanAllTables` deletes `videos` when the table exists

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | Unique `public_id`, FK to channels, nullable processing columns |
| `src/database/migrations.integration-spec.ts` | Integration | The new migration is part of the chain |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `videos.channel_id` references `channels.id`
- Two rows cannot share `public_id`
- `status` stores `draft`, `processing`, `ready`, or `error`

---

### SI-03.3 — Object Storage Client

**Description:** Wrap the AWS SDK for one bucket: ensure bucket, multipart upload, presigned part URLs, complete, abort, presigned GET, download, and upload.

**Technical actions:**

- `StorageService` builds an `S3Client` with `forcePathStyle: true` and the `storage` config
- On init, `HeadBucket` / `CreateBucket` for `streamtube`, then `PutBucketCors` exposing `ETag`
- Keys from `originalObjectKey` and `thumbnailObjectKey`
- Part size `16 MiB`. Presign expiry from `S3_PRESIGN_EXPIRES_SECONDS` (default 3600)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/storage.service.integration-spec.ts` | Integration | Multipart upload of a small payload against the Compose S3 server, then a ranged GET |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- A completed multipart object can be read back with `Range: bytes=0-100` and status 206
- The API process does not receive the object bytes on the Nest route

---

### SI-03.4 — Start Upload (Draft + Presigned Parts)

**Description:** `POST /videos` creates a draft for the authenticated user's channel and returns presigned part URLs.

**Technical actions:**

- `InitiateUploadDto`: `filename`, `contentType` in `video/mp4 | video/webm | video/quicktime`, `sizeBytes` from 1 to 10 GiB, optional `title`
- Title defaults to the filename without extension
- Insert draft, `CreateMultipartUpload`, store `upload_id` and `original_key`, presign parts `1..partCount`
- Retry `public_id` on unique violation
- Controller is JWT-protected. `@Throttle` limit 300/min so polling fits under the global guard
- Swagger tag `videos`, bearer `access-token`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video.helpers.spec.ts` | Unit | Title, part count, public id shape |
| `src/videos/videos.service.spec.ts` | Unit | Initiate returns URLs and does not enqueue |
| `test/videos.e2e-spec.ts` | e2e | 201 draft; 400 above 10 GiB; 401 without a token |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- Authenticated `POST /videos` returns `status: draft`, an 11-character `publicId`, and at least one part URL
- `sizeBytes` above 10 GiB returns `VALIDATION_ERROR` and does not create a row

---

### SI-03.5 — Refresh Parts, Complete, and Abort

**Description:** The client can re-sign parts, finish the multipart upload, or drop a draft.

**Technical actions:**

- `POST /videos/:publicId/parts` re-signs the requested part numbers while status is `draft`
- `POST /videos/:publicId/complete` requires every part number exactly once, calls `CompleteMultipartUpload`, sets `processing`, enqueues the job. Returns 202
- If enqueue fails, status becomes `error`
- `POST /videos/:publicId/abort` aborts the multipart upload and deletes the draft. Returns 204
- Another channel's `publicId` is `VIDEO_NOT_FOUND` (404), same as a missing id

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Complete enqueues `process-video` with 3 attempts |
| `test/videos.e2e-spec.ts` | e2e | PUT to the presigned URL, then complete returns 202 |

**Dependencies:** SI-03.4, SI-03.6 for the queue name used by complete

**Acceptance criteria:**

- Complete does not run FFmpeg inside the request
- Abort removes the draft row

---

### SI-03.6 — Queue and FFmpeg Worker

**Description:** Publish `process-video` jobs and consume them in the worker container.

**Technical actions:**

- Queue name `video-processing`. Payload `{ videoId }`. Attempts 3. Backoff exponential, delay 2000
- `VideoProcessingService` downloads the original, runs ffprobe, extracts one JPEG (`scale=640:-1`), uploads the thumbnail, sets `duration_seconds`, `metadata`, `thumbnail_key`, `status: ready`
- Idempotent when status is already `ready`
- `VideoProcessor` listens for the final BullMQ `failed` event and sets `status: error` plus `error_message`
- `src/worker.ts` boots `WorkerModule` (no HTTP server). The API module does not register the processor

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos.e2e-spec.ts` | e2e | After complete, the row reaches `ready` with `durationSeconds > 0` and a thumbnail URL |

**Dependencies:** SI-03.1, SI-03.3, SI-03.5

**Acceptance criteria:**

- The worker container logs processing for the e2e object
- A ready video has duration, metadata, and `thumbnail_key`

---

### SI-03.7 — Playback and Download URLs

**Description:** Owner-only presigned URLs. Playback lets storage serve a range. Download sets attachment disposition.

**Technical actions:**

- `GET /videos/:publicId` returns the view, including `thumbnailUrl` when present
- `GET /videos/:publicId/playback` returns `{ url, expiresIn }` only when status is `ready`, else `VIDEO_NOT_READY` (409)
- `GET /videos/:publicId/download` returns a presigned GET with `Content-Disposition: attachment`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Playback of a non-ready video throws `VideoNotReadyException` |
| `test/videos.e2e-spec.ts` | e2e | Playback URL responds 206 to `Range: bytes=0-100` and the body is shorter than the file. Download URL contains `response-content-disposition` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- A ready video can be read from the first 101 bytes without downloading the whole object
- A draft or processing video cannot be played

---

### SI-03.8 — Retry After Failure

**Description:** The owner can enqueue processing again when status is `error`.

**Technical actions:**

- `POST /videos/:publicId/retry` requires status `error` and a stored `original_key`
- Sets `processing`, clears `error_message`, enqueues the same job
- Any other status returns `INVALID_VIDEO_UPLOAD`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Retry from `error` enqueues another job |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- Retry from `ready` or `draft` is rejected
- Retry from `error` returns 202 and status `processing`

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | |
| channel_id | uuid | FK → channels.id, ON DELETE CASCADE, not null | Owner channel |
| public_id | varchar(11) | unique, not null | URL id |
| title | varchar(200) | not null | From the request or the filename |
| status | varchar(20) | not null | `draft`, `processing`, `ready`, `error` |
| mime_type | varchar(120) | not null | Allowed video types |
| size_bytes | bigint | not null | Declared size, max 10 GiB |
| upload_id | varchar | nullable | S3 multipart id while draft |
| original_key | varchar | nullable | Object key of the video |
| thumbnail_key | varchar | nullable | Object key of the JPEG |
| duration_seconds | int | nullable | Rounded probe duration |
| metadata | jsonb | nullable | durationSeconds, width, height, codec, bitrate |
| error_message | text | nullable | Last processing error |
| created_at | timestamp | not null | |
| updated_at | timestamp | not null | |

**Relations:** Video → Channel (many-to-one). Channel → Video (one-to-many).

**Indexes:** unique `(public_id)`.

### API Contracts

All routes require `Authorization: Bearer <access token>` except where noted. Unknown JSON fields are rejected.

#### POST /videos (SI-03.4)

**Body:** `filename` string, `contentType` one of `video/mp4`, `video/webm`, `video/quicktime`, `sizeBytes` integer 1..10737418240, optional `title`.

**201:** `{ id, publicId, status: "draft", uploadId, partSize, partCount, expiresIn, parts: [{ partNumber, url }] }`

**Errors:** 400 `VALIDATION_ERROR`. 401 missing/invalid token. 404 `CHANNEL_NOT_FOUND` if the user has no channel.

#### POST /videos/:publicId/parts (SI-03.5)

**Body:** `{ partNumbers: number[] }`

**200:** `{ expiresIn, parts: [{ partNumber, url }] }`

**Errors:** 400 `INVALID_VIDEO_UPLOAD` when the video is not an active draft or a part number is out of range. 404 `VIDEO_NOT_FOUND`.

#### POST /videos/:publicId/complete (SI-03.5)

**Body:** `{ parts: [{ partNumber, etag }] }` covering every part exactly once.

**202:** `{ id, publicId, status: "processing" }`

**Errors:** 400 `INVALID_VIDEO_UPLOAD`. 404 `VIDEO_NOT_FOUND`.

#### POST /videos/:publicId/abort (SI-03.5)

**204** empty body. Draft only.

#### POST /videos/:publicId/retry (SI-03.8)

**202:** `{ id, publicId, status: "processing" }` from `error` only.

#### GET /videos/:publicId (SI-03.7)

**200:** `{ id, publicId, title, status, mimeType, sizeBytes, durationSeconds, metadata, errorMessage, thumbnailUrl }`

#### GET /videos/:publicId/playback (SI-03.7)

**200:** `{ url, expiresIn }` when `ready`.

**409** `VIDEO_NOT_READY` otherwise.

#### GET /videos/:publicId/download (SI-03.7)

**200:** `{ url, expiresIn }` with attachment disposition when `ready`.

### Authorization Matrix

| Endpoint | Public | Channel owner | Other authenticated user |
|----------|--------|---------------|--------------------------|
| POST /videos | | yes | |
| POST /videos/:publicId/parts | | yes | 404 |
| POST /videos/:publicId/complete | | yes | 404 |
| POST /videos/:publicId/abort | | yes | 404 |
| POST /videos/:publicId/retry | | yes | 404 |
| GET /videos/:publicId | | yes | 404 |
| GET /videos/:publicId/playback | | yes, if ready | 404 |
| GET /videos/:publicId/download | | yes, if ready | 404 |

Anonymous callers receive 401 from the global JWT guard.

### Error Catalog

**Error response format:** `{ statusCode, error, message }` from Phase 02. Validation errors use `error: "VALIDATION_ERROR"` and `message` as the field-error array.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VALIDATION_ERROR | 400 | field errors | DTO validation, including size above 10 GiB |
| INVALID_VIDEO_UPLOAD | 400 | specific message | Wrong status, missing parts, retry of a non-error video |
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown public id, or the video belongs to another channel |
| CHANNEL_NOT_FOUND | 404 | Channel not found | Authenticated user without a channel |
| VIDEO_NOT_READY | 409 | Video is not ready | Playback or download before `ready` |

### Events / Messages

| Queue | Job name | Payload | Attempts | Backoff | Producer | Consumer |
|-------|----------|---------|----------|---------|----------|----------|
| `video-processing` | `process-video` | `{ videoId: string }` | 3 | exponential, delay 2000 ms | `VideosService` after complete or retry | `VideoProcessor` in the worker container |

The worker no-ops when the row is already `ready`. The final `failed` event sets `status` to `error` and stores `error_message`. Temp files are removed after each attempt.

## Dependency Map

```
SI-03.1
  ├── SI-03.2
  │     └── SI-03.4
  │           └── SI-03.5
  │                 └── SI-03.6
  │                       ├── SI-03.7
  │                       └── SI-03.8
  └── SI-03.3
        └── SI-03.4
```

## Deliverables

- Upload of up to 10GB via presigned multipart URLs, with a draft row created at start
- Automatic processing: duration, metadata, thumbnail
- Unique `publicId` per video
- Playback URL whose storage response supports HTTP Range, and a download URL
- Status cycle `draft → processing → ready | error` stored on `videos`
- `minio` (Silo), `redis`, and `worker` in `compose.yaml`
- Migration for `videos`
- Unit, integration, and e2e tests green, plus `tsc --noEmit` and `npm run lint`
