import { registerAs } from '@nestjs/config';

export const VIDEO_UPLOAD_DEFAULTS = {
  MAX_SIZE_BYTES: 10 * 1024 ** 3,
  PART_SIZE_BYTES: 64 * 1024 ** 2,
  MIN_PART_SIZE_BYTES: 5 * 1024 ** 2,
  MAX_PART_SIZE_BYTES: 5 * 1024 ** 3,
} as const;

export default registerAs('video', () => ({
  uploadMaxSizeBytes: parseInt(
    process.env.VIDEO_UPLOAD_MAX_SIZE_BYTES ||
      String(VIDEO_UPLOAD_DEFAULTS.MAX_SIZE_BYTES),
    10,
  ),
  uploadPartSizeBytes: parseInt(
    process.env.VIDEO_UPLOAD_PART_SIZE_BYTES ||
      String(VIDEO_UPLOAD_DEFAULTS.PART_SIZE_BYTES),
    10,
  ),
  processingAttempts: parseInt(
    process.env.VIDEO_PROCESSING_ATTEMPTS || '3',
    10,
  ),
  processingBackoffMs: parseInt(
    process.env.VIDEO_PROCESSING_BACKOFF_MS || '5000',
    10,
  ),
}));
