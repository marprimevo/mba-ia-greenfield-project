export interface VideoMetadata {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  codec: string | null;
  bitrate: number | null;
}

export interface ProcessVideoJob {
  videoId: string;
}

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}
