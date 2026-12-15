export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export const MAX_VIDEO_BYTES = 10 * 1024 * 1024 * 1024;
export const PART_SIZE_BYTES = 16 * 1024 * 1024;
export const PUBLIC_ID_LENGTH = 11;
export const PRESIGN_EXPIRES_SECONDS = 3600;
export const PROCESSING_ATTEMPTS = 3;
export const PROCESSING_BACKOFF_MS = 2000;

export const ALLOWED_VIDEO_CONTENT_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const;

export type VideoContentType = (typeof ALLOWED_VIDEO_CONTENT_TYPES)[number];

export const VIDEO_STATUSES = [
  'draft',
  'processing',
  'ready',
  'error',
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

const EXTENSION_BY_CONTENT_TYPE: Record<VideoContentType, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

export function extensionFor(contentType: VideoContentType): string {
  return EXTENSION_BY_CONTENT_TYPE[contentType];
}

export function partCountFor(sizeBytes: number): number {
  return Math.max(1, Math.ceil(sizeBytes / PART_SIZE_BYTES));
}

export function originalObjectKey(
  channelId: string,
  videoId: string,
  extension: string,
): string {
  return `channels/${channelId}/videos/${videoId}/original.${extension}`;
}

export function thumbnailObjectKey(channelId: string, videoId: string): string {
  return `channels/${channelId}/videos/${videoId}/thumbnail.jpg`;
}

export function titleFromFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const withoutExtension = base.replace(/\.[^.]+$/, '').trim();
  const title = withoutExtension.length > 0 ? withoutExtension : 'Untitled';
  return title.slice(0, 200);
}
