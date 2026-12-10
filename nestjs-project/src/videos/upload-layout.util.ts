import { MAX_UPLOAD_PARTS } from './videos.constants';

export interface UploadLayout {
  partSize: number;
  partCount: number;
}

/**
 * Server-defined part layout (phase-03-videos/TD-10): fixed-size parts, the
 * last one smaller. The part size grows only if the configured size would
 * exceed the S3 limit of 10,000 parts.
 */
export function computeUploadLayout(
  fileSize: number,
  configuredPartSize: number,
): UploadLayout {
  const partSize = Math.max(
    configuredPartSize,
    Math.ceil(fileSize / MAX_UPLOAD_PARTS),
  );
  return { partSize, partCount: Math.ceil(fileSize / partSize) };
}
