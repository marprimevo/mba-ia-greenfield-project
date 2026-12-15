import { Module } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module';
import redisConfig from '../config/redis.config';
import { Video } from './entities/video.entity';
import { StorageService } from './storage.service';
import { VIDEO_PROCESSING_QUEUE } from './video.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    ChannelsModule,
    BullModule.forRootAsync({
      inject: [redisConfig.KEY],
      useFactory: (redis: ConfigType<typeof redisConfig>) => ({
        connection: {
          host: redis.host,
          port: redis.port,
        },
      }),
    }),
    BullModule.registerQueue({
      name: VIDEO_PROCESSING_QUEUE,
      forceDisconnectOnShutdown: true,
    }),
  ],
  controllers: [VideosController],
  providers: [StorageService, VideosService, VideoProcessingService],
  exports: [StorageService, VideoProcessingService, TypeOrmModule],
})
export class VideosModule {}
