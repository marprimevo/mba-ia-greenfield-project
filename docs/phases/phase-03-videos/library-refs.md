---
libs:
  - "@aws-sdk/client-s3"
  - "@aws-sdk/s3-request-presigner"
  - "@nestjs/bullmq"
  - bullmq
  - ioredis
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-14T18:30:00-03:00"
---

# phase-03-videos — Library References

Versions installed in `nestjs-project/package.json`:

- `@aws-sdk/client-s3` `^3.1190.0`
- `@aws-sdk/s3-request-presigner` `^3.1190.0`
- `@nestjs/bullmq` `^12.0.2`
- `bullmq` `^6.7.14`
- `ioredis` `^5.11.1` (BullMQ 6 loads this driver only when the connection is expressed as host/port options)

## @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner

`S3Client` is constructed with `endpoint`, `region`, `forcePathStyle: true`, and static credentials so MinIO-compatible servers (local Silo) accept path-style URLs.

Multipart flow:

- `CreateMultipartUploadCommand` → `UploadId`
- `UploadPartCommand` signed with `getSignedUrl(client, command, { expiresIn })`. The signed request is a `PUT`. The client must send the ETag back unchanged.
- `CompleteMultipartUploadCommand` with `MultipartUpload.Parts` sorted by `PartNumber`, each `{ PartNumber, ETag }`
- `AbortMultipartUploadCommand` for drafts
- `GetObjectCommand` signed for playback. `ResponseContentDisposition` is set only for download
- `HeadBucketCommand` / `CreateBucketCommand` on startup
- `PutBucketCorsCommand` allows `GET`, `PUT`, `HEAD` and exposes `ETag`
- `GetObject` body is piped to disk in the worker. `PutObjectCommand` uploads the JPEG thumbnail

The last multipart part may be smaller than 5MB. Earlier parts in a real 10GB upload use 16MB, which is above the S3 minimum.

## @nestjs/bullmq

`BullModule.forRootAsync` receives `{ connection: { host, port } }` from the `redis` config namespace. Host inside Compose is `redis`, not `localhost`.

`BullModule.registerQueue({ name: 'video-processing' })` creates the producer used by the API.

The consumer is a class decorated with `@Processor('video-processing')` that extends `WorkerHost` and implements `process(job)`. It is registered only in `WorkerModule`, which boots from `src/worker.ts` via `NestFactory.createApplicationContext`. The HTTP app does not host the processor.

`onApplicationBootstrap` runs after the worker is assigned, so `this.worker.on('failed', ...)` can mark the video `error` when `job.attemptsMade >= job.opts.attempts`.

## bullmq

Jobs are added as:

```ts
queue.add('process-video', { videoId }, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
});
```

Exponential backoff waits `2^(attempt-1) * delay` milliseconds between retries. Without `attempts`, a thrown error would not be retried.
