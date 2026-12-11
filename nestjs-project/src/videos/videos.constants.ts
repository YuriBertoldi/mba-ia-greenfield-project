export const VIDEO_TITLE_MAX_LENGTH = 100;

/** Attempts to find a free `public_id` before giving up (phase-03-videos/TD-07). */
export const PUBLIC_ID_MAX_ATTEMPTS = 5;

export const VIDEO_STORAGE_KEYS = {
  original: (publicId: string): string => `videos/${publicId}/original`,
  thumbnail: (publicId: string): string => `videos/${publicId}/thumbnail.jpg`,
} as const;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

export const VIDEO_CONTENT_TYPE_PATTERN = /^video\/[a-z0-9.+-]+$/;

/** Upper bound of part URLs signed per request (phase-03-videos/TD-10). */
export const MAX_PARTS_PER_REQUEST = 100;

/** S3 multipart limit on the number of parts of one upload. */
export const MAX_UPLOAD_PARTS = 10000;
