export const MEDIA_BINARIES = {
  FFPROBE: 'ffprobe',
  FFMPEG: 'ffmpeg',
} as const;

/** Safety timeouts: the process is killed if it runs longer (phase-03-videos/TD-06). */
export const MEDIA_TIMEOUTS_MS = {
  PROBE: 2 * 60 * 1000,
  THUMBNAIL: 5 * 60 * 1000,
} as const;

export const THUMBNAIL_MAX_WIDTH = 1280;

/** Demuxers that read still images or text, never a video. */
export const NON_VIDEO_FORMAT_PATTERN = /(^|,)(tty|image2|[a-z0-9]+_pipe)(,|$)/;

/** Keep only the tail of stderr in error messages. */
export const STDERR_TAIL_LENGTH = 500;
