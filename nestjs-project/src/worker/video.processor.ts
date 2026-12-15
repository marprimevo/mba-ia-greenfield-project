import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { VideoProcessingService } from '../videos/video-processing.service';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video.constants';
import { ProcessVideoJob } from '../videos/video.types';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(private readonly processing: VideoProcessingService) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker.on('failed', (job, error) => {
      if (!job || job.name !== PROCESS_VIDEO_JOB) {
        return;
      }
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade >= attempts) {
        const payload = job.data as ProcessVideoJob;
        void this.processing.markFailed(payload.videoId, error);
      }
    });
  }

  async process(job: Job<ProcessVideoJob>): Promise<void> {
    if (job.name !== PROCESS_VIDEO_JOB) {
      return;
    }
    this.logger.log(`Processing video ${job.data.videoId}`);
    await this.processing.process(job.data.videoId);
  }
}
