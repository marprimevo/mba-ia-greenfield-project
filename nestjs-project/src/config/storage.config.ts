import { registerAs } from '@nestjs/config';
import { PRESIGN_EXPIRES_SECONDS } from '../videos/video.constants';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  region: process.env.S3_REGION || 'us-east-1',
  bucket: process.env.S3_BUCKET || 'streamtube',
  accessKeyId: process.env.S3_ACCESS_KEY_ID || 'streamtube',
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || 'streamtube-secret',
  forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') === 'true',
  presignExpiresSeconds: parseInt(
    process.env.S3_PRESIGN_EXPIRES_SECONDS || String(PRESIGN_EXPIRES_SECONDS),
    10,
  ),
}));
