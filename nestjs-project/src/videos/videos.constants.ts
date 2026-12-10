export const VIDEO_TITLE_MAX_LENGTH = 100;

/** Attempts to find a free `public_id` before giving up (phase-03-videos/TD-07). */
export const PUBLIC_ID_MAX_ATTEMPTS = 5;

export const VIDEO_STORAGE_KEYS = {
  original: (publicId: string): string => `videos/${publicId}/original`,
  thumbnail: (publicId: string): string => `videos/${publicId}/thumbnail.jpg`,
} as const;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';
