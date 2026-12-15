import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { RefreshPartsDto } from './dto/refresh-parts.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Throttle({ default: { limit: 300, ttl: 60000 } })
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates a draft video and returns presigned URLs so the file is uploaded directly to object storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and parts presigned',
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  initiate(@CurrentUser() user: JwtPayload, @Body() dto: InitiateUploadDto) {
    return this.videosService.initiate(user.sub, dto);
  }

  @Post(':publicId/parts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh presigned URLs for upload parts' })
  refreshParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: RefreshPartsDto,
  ) {
    return this.videosService.refreshParts(user.sub, publicId, dto);
  }

  @Post(':publicId/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete the upload and enqueue processing',
  })
  complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ) {
    return this.videosService.complete(user.sub, publicId, dto);
  }

  @Post(':publicId/abort')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Abort a draft upload' })
  abort(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<void> {
    return this.videosService.abort(user.sub, publicId);
  }

  @Post(':publicId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Retry processing after a failure' })
  retry(@CurrentUser() user: JwtPayload, @Param('publicId') publicId: string) {
    return this.videosService.retry(user.sub, publicId);
  }

  @Get(':publicId/playback')
  @ApiOperation({
    summary: 'Get a presigned URL that supports ranged streaming',
  })
  playback(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ) {
    return this.videosService.playbackUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @ApiOperation({ summary: 'Get a presigned download URL' })
  download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ) {
    return this.videosService.downloadUrl(user.sub, publicId);
  }

  @Get(':publicId')
  @ApiOperation({ summary: 'Get a video owned by the current channel' })
  getOne(@CurrentUser() user: JwtPayload, @Param('publicId') publicId: string) {
    return this.videosService.getByPublicId(user.sub, publicId);
  }
}
