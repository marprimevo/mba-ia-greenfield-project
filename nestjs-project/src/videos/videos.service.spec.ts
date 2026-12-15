/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
import { QueryFailedError } from 'typeorm';
import { VideosService } from './videos.service';
import { VideoNotReadyException } from './video.exceptions';
import { PART_SIZE_BYTES } from './video.constants';

describe('VideosService', () => {
  const channel = { id: 'channel-1', user_id: 'user-1' };
  const storage = {
    createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
    presignUploadParts: jest
      .fn()
      .mockResolvedValue([{ partNumber: 1, url: 'http://minio/part-1' }]),
    completeMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignGet: jest.fn().mockResolvedValue('http://minio/get'),
    expiresIn: 3600,
  };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const channels = { findByUserId: jest.fn().mockResolvedValue(channel) };

  function savedVideo(overrides: Record<string, unknown> = {}) {
    return {
      id: 'video-1',
      channel_id: channel.id,
      public_id: 'abc12345678',
      title: 'clip',
      status: 'draft',
      mime_type: 'video/mp4',
      size_bytes: 100,
      upload_id: 'upload-1',
      original_key: 'channels/channel-1/videos/video-1/original.mp4',
      thumbnail_key: null,
      duration_seconds: null,
      metadata: null,
      error_message: null,
      ...overrides,
    };
  }

  function createService(video: ReturnType<typeof savedVideo>) {
    const repository = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ ...video, ...value })),
      delete: jest.fn(),
      findOne: jest.fn().mockResolvedValue(video),
    };
    const service = new VideosService(
      repository as any,
      channels as any,
      storage as any,
      queue as any,
    );
    return { service, repository };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    channels.findByUserId.mockResolvedValue(channel);
    storage.createMultipartUpload.mockResolvedValue('upload-1');
    storage.presignUploadParts.mockResolvedValue([
      { partNumber: 1, url: 'http://minio/part-1' },
    ]);
    queue.add.mockResolvedValue(undefined);
  });

  it('creates a draft and returns presigned parts without accepting the file', async () => {
    const video = savedVideo({ upload_id: null, original_key: null });
    const { service } = createService(video);

    const result = await service.initiate('user-1', {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 100,
    });

    expect(result.status).toBe('draft');
    expect(result.partSize).toBe(PART_SIZE_BYTES);
    expect(result.parts).toEqual([
      { partNumber: 1, url: 'http://minio/part-1' },
    ]);
    expect(storage.createMultipartUpload).toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('enqueues processing after the multipart upload is completed', async () => {
    const video = savedVideo();
    const { service } = createService(video);

    const result = await service.complete('user-1', video.public_id, {
      parts: [{ partNumber: 1, etag: '"etag"' }],
    });

    expect(result.status).toBe('processing');
    expect(storage.completeMultipartUpload).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      'process-video',
      { videoId: video.id },
      expect.objectContaining({ attempts: 3 }),
    );
  });

  it('refuses playback until the video is ready', async () => {
    const { service } = createService(savedVideo({ status: 'processing' }));

    await expect(
      service.playbackUrl('user-1', 'abc12345678'),
    ).rejects.toBeInstanceOf(VideoNotReadyException);
  });

  it('retries a failed video by enqueueing another job', async () => {
    const { service } = createService(
      savedVideo({ status: 'error', error_message: 'ffmpeg failed' }),
    );

    const result = await service.retry('user-1', 'abc12345678');

    expect(result.status).toBe('processing');
    expect(queue.add).toHaveBeenCalled();
  });

  it('retries public id generation after a unique violation', async () => {
    const video = savedVideo({ upload_id: null, original_key: null });
    const conflict = new QueryFailedError('INSERT', [], new Error()) as any;
    conflict.code = '23505';
    conflict.detail = 'Key (public_id)=(dup) already exists.';
    const repository = {
      create: jest.fn((value) => value),
      save: jest
        .fn()
        .mockRejectedValueOnce(conflict)
        .mockImplementation(async (value) => ({ ...video, ...value })),
      delete: jest.fn(),
      findOne: jest.fn(),
    };
    const service = new VideosService(
      repository as any,
      channels as any,
      storage as any,
      queue as any,
    );

    const result = await service.initiate('user-1', {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 100,
    });

    expect(result.publicId).toHaveLength(11);
    expect(repository.save).toHaveBeenCalledTimes(3);
  });
});
