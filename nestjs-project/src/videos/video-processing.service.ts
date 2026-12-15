import { spawn } from 'child_process';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Repository } from 'typeorm';
import { Video } from './entities/video.entity';
import { StorageService } from './storage.service';
import { thumbnailObjectKey } from './video.constants';
import { VideoMetadata } from './video.types';

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface ProbeResult {
  streams?: ProbeStream[];
  format?: { duration?: string; bit_rate?: string };
}

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
  ) {}

  async process(videoId: string): Promise<void> {
    const video = await this.videos.findOne({ where: { id: videoId } });
    if (!video) {
      throw new Error(`Video ${videoId} was not found`);
    }
    if (video.status === 'ready') {
      return;
    }
    if (!video.original_key) {
      throw new Error(`Video ${videoId} has no original object`);
    }

    video.status = 'processing';
    video.error_message = null;
    await this.videos.save(video);

    const workDir = await mkdtemp(join(tmpdir(), 'streamtube-'));
    const sourcePath = join(workDir, 'original');
    const thumbnailPath = join(workDir, 'thumbnail.jpg');

    try {
      await this.storage.downloadToFile(video.original_key, sourcePath);
      const metadata = await this.probe(sourcePath);
      await this.extractThumbnail(sourcePath, thumbnailPath);
      const thumbnailKey = thumbnailObjectKey(video.channel_id, video.id);
      await this.storage.uploadFile(thumbnailKey, thumbnailPath, 'image/jpeg');

      video.thumbnail_key = thumbnailKey;
      video.duration_seconds = Math.round(metadata.durationSeconds);
      video.metadata = metadata;
      video.status = 'ready';
      video.error_message = null;
      await this.videos.save(video);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  async markFailed(videoId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    await this.videos.update(
      { id: videoId },
      { status: 'error', error_message: message.slice(0, 2000) },
    );
    this.logger.error(`Video ${videoId} failed processing: ${message}`);
  }

  private async probe(sourcePath: string): Promise<VideoMetadata> {
    const stdout = await runCommand('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      sourcePath,
    ]);
    const parsed = JSON.parse(stdout) as ProbeResult;
    const videoStream = parsed.streams?.find(
      (stream) => stream.codec_type === 'video',
    );
    const durationSeconds = Number(parsed.format?.duration ?? '0');
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new Error('Video duration could not be read');
    }
    const bitrate = Number(parsed.format?.bit_rate ?? '0');
    return {
      durationSeconds,
      width: videoStream?.width ?? null,
      height: videoStream?.height ?? null,
      codec: videoStream?.codec_name ?? null,
      bitrate: Number.isFinite(bitrate) && bitrate > 0 ? bitrate : null,
    };
  }

  private async extractThumbnail(
    sourcePath: string,
    thumbnailPath: string,
  ): Promise<void> {
    await runCommand('ffmpeg', [
      '-y',
      '-i',
      sourcePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2',
      thumbnailPath,
    ]);
  }
}

function runCommand(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(new Error(`${command} exited with code ${code}: ${stderr}`));
    });
  });
}
