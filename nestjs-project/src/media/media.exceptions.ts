/** The input is not a readable video (no video stream, not a media file). Permanent: retrying cannot fix it. */
export class MediaInputInvalidException extends Error {
  constructor(message: string) {
    super(message);
    this.name = MediaInputInvalidException.name;
  }
}

/** ffprobe/ffmpeg failed for a reason that may be transient (I/O, timeout, crash). */
export class MediaProcessingException extends Error {
  constructor(message: string) {
    super(message);
    this.name = MediaProcessingException.name;
  }
}
