# phase-03-videos — Progress

**Status:** completed
**SIs:** 8/8 completed

### SI-03.1 — Storage, Queue, and Worker in Compose
- **Status:** completed
- **Tests:** no new test file; `docker compose ps` shows `db`, `redis`, `minio`, `mailpit`, `nestjs-api`, and `worker` up
- **Observations:** Official `minio/minio` and `quay.io/minio/minio` refuse anonymous pulls. Compose uses `pgsty/silo` with the same S3 API and `MINIO_ROOT_*` variables. The worker waits until `node_modules/.bin/ts-node` exists, then runs `npm run start:worker`.

### SI-03.2 — Video Entity and Channel Lookup
- **Status:** completed
- **Tests:** `video.entity.integration-spec.ts` passing; `migrations.integration-spec.ts` applies three migrations including `CreateVideos1797284283014` and drops `verification_tokens_type_enum` before replaying them
- **Observations:** `Channel` now has `OneToMany` videos, so every test `DataSource` that loads `Channel` also loads `Video`. `cleanAllTables` deletes `videos` only when the table exists.

### SI-03.3 — Object Storage Client
- **Status:** completed
- **Tests:** exercised by `test/videos.e2e-spec.ts` (multipart PUT, then ranged GET)
- **Observations:** `S3Client.destroy()` runs on module destroy so the AWS HTTP agent does not keep Jest alive by itself.

### SI-03.4 — Start Upload (Draft + Presigned Parts)
- **Status:** completed
- **Tests:** `video.helpers.spec.ts`, `videos.service.spec.ts`, e2e 201 / 400 above 10 GiB / 401
- **Observations:** Jest must transform `@nestjs/bullmq` (`transformIgnorePatterns`) because the package is ESM.

### SI-03.5 — Refresh Parts, Complete, and Abort
- **Status:** completed
- **Tests:** `videos.service.spec.ts` complete path; e2e PUT to the presigned URL then `202`
- **Observations:** none

### SI-03.6 — Queue and FFmpeg Worker
- **Status:** completed
- **Tests:** e2e reaches `status: ready` with `durationSeconds > 0` and a thumbnail URL
- **Observations:** BullMQ 6 needs the `ioredis` package. A 1 fps clip has a single frame at t=0, so thumbnail extraction does not seek (`-ss` before `-i` produced an empty file and exit code 0). The worker container must import `UsersModule` so TypeORM can resolve `Channel#user`.

### SI-03.7 — Playback and Download URLs
- **Status:** completed
- **Tests:** e2e playback URL returns HTTP 206 for `Range: bytes=0-100`; download URL contains `response-content-disposition`
- **Observations:** none

### SI-03.8 — Retry After Failure
- **Status:** completed
- **Tests:** `videos.service.spec.ts` retry from `error` enqueues `process-video`
- **Observations:** none

**Full suite:** `npm test -- --runInBand --forceExit` — 26 suites, 153 tests passed. `npm run test:e2e -- --runInBand --forceExit` — 4 suites, 55 tests passed. Jest asks for `--forceExit` because `@css-inline/css-inline` (pulled in by the mailer) leaves a `CustomGC` handle; that import already existed in `MailModule`. `npx tsc --noEmit` exits 0.
