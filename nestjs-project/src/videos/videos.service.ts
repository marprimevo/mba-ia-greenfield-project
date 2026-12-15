import { Inject, Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { Video } from './entities/video.entity';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { RefreshPartsDto } from './dto/refresh-parts.dto';
import { createPublicId } from './public-id.util';
import { StorageService } from './storage.service';
import {
  PROCESS_VIDEO_JOB,
  PROCESSING_ATTEMPTS,
  PART_SIZE_BYTES,
  PROCESSING_BACKOFF_MS,
  VIDEO_PROCESSING_QUEUE,
  VideoContentType,
  extensionFor,
  originalObjectKey,
  partCountFor,
  titleFromFilename,
} from './video.constants';
import {
  ChannelNotFoundException,
  InvalidVideoUploadException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './video.exceptions';
import { VideoMetadata } from './video.types';

const PUBLIC_ID_RETRIES = 5;
const PG_UNIQUE_VIOLATION = '23505';

export interface VideoView {
  id: string;
  publicId: string;
  title: string;
  status: Video['status'];
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  metadata: VideoMetadata | null;
  errorMessage: string | null;
  thumbnailUrl: string | null;
}

export interface InitiateUploadResult {
  id: string;
  publicId: string;
  status: 'draft';
  uploadId: string;
  partSize: number;
  partCount: number;
  expiresIn: number;
  parts: { partNumber: number; url: string }[];
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    @Inject(ChannelsService)
    private readonly channels: ChannelsService,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue,
  ) {}

  async initiate(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResult> {
    const channel = await this.requireChannel(userId);
    const contentType = dto.contentType;
    const video = await this.insertDraft(
      channel.id,
      dto.title?.trim() || titleFromFilename(dto.filename),
      contentType,
      dto.sizeBytes,
    );
    const key = originalObjectKey(
      channel.id,
      video.id,
      extensionFor(contentType),
    );
    let uploadId: string | null = null;
    try {
      uploadId = await this.storage.createMultipartUpload(key, contentType);
      video.original_key = key;
      video.upload_id = uploadId;
      await this.videos.save(video);
      const count = partCountFor(dto.sizeBytes);
      const parts = await this.storage.presignUploadParts(
        key,
        uploadId,
        range(1, count),
      );
      return {
        id: video.id,
        publicId: video.public_id,
        status: 'draft',
        uploadId,
        partSize: PART_SIZE_BYTES,
        partCount: count,
        expiresIn: this.storage.expiresIn,
        parts,
      };
    } catch (error) {
      if (uploadId) {
        await this.storage
          .abortMultipartUpload(key, uploadId)
          .catch(() => undefined);
      }
      await this.videos.delete({ id: video.id });
      throw error;
    }
  }

  async refreshParts(userId: string, publicId: string, dto: RefreshPartsDto) {
    const video = await this.requireDraftUpload(userId, publicId);
    const count = partCountFor(video.size_bytes);
    for (const partNumber of dto.partNumbers) {
      if (partNumber > count) {
        throw new InvalidVideoUploadException(
          `Part ${partNumber} is outside the upload`,
        );
      }
    }
    const parts = await this.storage.presignUploadParts(
      video.original_key as string,
      video.upload_id as string,
      dto.partNumbers,
    );
    return { expiresIn: this.storage.expiresIn, parts };
  }

  async complete(userId: string, publicId: string, dto: CompleteUploadDto) {
    const video = await this.requireDraftUpload(userId, publicId);
    const count = partCountFor(video.size_bytes);
    const numbers = new Set(dto.parts.map((part) => part.partNumber));
    if (numbers.size !== count || numbers.size !== dto.parts.length) {
      throw new InvalidVideoUploadException(
        'Every part of the upload must be confirmed exactly once',
      );
    }
    for (let partNumber = 1; partNumber <= count; partNumber++) {
      if (!numbers.has(partNumber)) {
        throw new InvalidVideoUploadException(
          `Part ${partNumber} is missing from the completed upload`,
        );
      }
    }

    await this.storage.completeMultipartUpload(
      video.original_key as string,
      video.upload_id as string,
      dto.parts,
    );
    video.status = 'processing';
    video.error_message = null;
    await this.videos.save(video);
    try {
      await this.enqueue(video.id);
    } catch (error) {
      video.status = 'error';
      video.error_message = 'Failed to enqueue video processing';
      await this.videos.save(video);
      throw error;
    }
    return {
      id: video.id,
      publicId: video.public_id,
      status: 'processing' as const,
    };
  }

  async abort(userId: string, publicId: string): Promise<void> {
    const video = await this.requireOwned(userId, publicId);
    if (video.status !== 'draft') {
      throw new InvalidVideoUploadException(
        'Only draft uploads can be aborted',
      );
    }
    if (video.upload_id && video.original_key) {
      await this.storage
        .abortMultipartUpload(video.original_key, video.upload_id)
        .catch(() => undefined);
    }
    await this.videos.delete({ id: video.id });
  }

  async retry(userId: string, publicId: string) {
    const video = await this.requireOwned(userId, publicId);
    if (video.status !== 'error') {
      throw new InvalidVideoUploadException(
        'Only failed videos can be retried',
      );
    }
    if (!video.original_key) {
      throw new InvalidVideoUploadException('Original file is missing');
    }
    video.status = 'processing';
    video.error_message = null;
    await this.videos.save(video);
    try {
      await this.enqueue(video.id);
    } catch (error) {
      video.status = 'error';
      video.error_message = 'Failed to enqueue video processing';
      await this.videos.save(video);
      throw error;
    }
    return {
      id: video.id,
      publicId: video.public_id,
      status: 'processing' as const,
    };
  }

  async getByPublicId(userId: string, publicId: string): Promise<VideoView> {
    const video = await this.requireOwned(userId, publicId);
    const thumbnailUrl = video.thumbnail_key
      ? await this.storage.presignGet(video.thumbnail_key)
      : null;
    return this.toView(video, thumbnailUrl);
  }

  async playbackUrl(userId: string, publicId: string) {
    const video = await this.requireReady(userId, publicId);
    return {
      url: await this.storage.presignGet(video.original_key as string),
      expiresIn: this.storage.expiresIn,
    };
  }

  async downloadUrl(userId: string, publicId: string) {
    const video = await this.requireReady(userId, publicId);
    const filename = `${video.public_id}.${extensionFor(video.mime_type as VideoContentType)}`;
    return {
      url: await this.storage.presignGet(
        video.original_key as string,
        `attachment; filename="${filename}"`,
      ),
      expiresIn: this.storage.expiresIn,
    };
  }

  private async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      {
        attempts: PROCESSING_ATTEMPTS,
        backoff: { type: 'exponential', delay: PROCESSING_BACKOFF_MS },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    );
  }

  private async insertDraft(
    channelId: string,
    title: string,
    contentType: VideoContentType,
    sizeBytes: number,
  ): Promise<Video> {
    for (let attempt = 0; attempt < PUBLIC_ID_RETRIES; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({
            channel_id: channelId,
            public_id: createPublicId(),
            title,
            status: 'draft',
            mime_type: contentType,
            size_bytes: sizeBytes,
            upload_id: null,
            original_key: null,
            thumbnail_key: null,
            duration_seconds: null,
            metadata: null,
            error_message: null,
          }),
        );
      } catch (error) {
        if (!isPublicIdConflict(error) || attempt === PUBLIC_ID_RETRIES - 1) {
          throw error;
        }
      }
    }
    throw new Error('Public id conflict could not be resolved');
  }

  private async requireChannel(userId: string) {
    const channel = await this.channels.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }
    return channel;
  }

  private async requireOwned(userId: string, publicId: string): Promise<Video> {
    const channel = await this.requireChannel(userId);
    const video = await this.videos.findOne({ where: { public_id: publicId } });
    if (!video || video.channel_id !== channel.id) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async requireDraftUpload(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.requireOwned(userId, publicId);
    if (video.status !== 'draft' || !video.upload_id || !video.original_key) {
      throw new InvalidVideoUploadException(
        'Upload is not awaiting completion',
      );
    }
    return video;
  }

  private async requireReady(userId: string, publicId: string): Promise<Video> {
    const video = await this.requireOwned(userId, publicId);
    if (video.status !== 'ready' || !video.original_key) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private toView(video: Video, thumbnailUrl: string | null): VideoView {
    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      mimeType: video.mime_type,
      sizeBytes: video.size_bytes,
      durationSeconds: video.duration_seconds,
      metadata: video.metadata,
      errorMessage: video.error_message,
      thumbnailUrl,
    };
  }
}

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function isPublicIdConflict(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error as QueryFailedError & {
    code?: string;
    detail?: string;
  };
  return (
    driverError.code === PG_UNIQUE_VIOLATION &&
    typeof driverError.detail === 'string' &&
    driverError.detail.includes('public_id')
  );
}
