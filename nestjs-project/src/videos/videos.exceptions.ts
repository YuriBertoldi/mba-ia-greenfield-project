import { DomainException } from '../common/exceptions/domain.exception';

/** Unknown id, not the owner, or (public delivery) not ready — never reveals which. */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoUploadNotInProgressException extends DomainException {
  constructor() {
    super(
      'VIDEO_UPLOAD_NOT_IN_PROGRESS',
      409,
      'The upload of this video is not in progress',
    );
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor(declared: number, actual: number) {
    super(
      'UPLOAD_SIZE_MISMATCH',
      422,
      `Uploaded size (${actual} bytes) differs from the declared size (${declared} bytes)`,
    );
  }
}

export class RangeNotSatisfiableException extends DomainException {
  constructor(public readonly totalSize: number) {
    super('RANGE_NOT_SATISFIABLE', 416, 'Requested range not satisfiable');
  }
}

/** Declared size above the configured limit (reported as a validation error). */
export class UploadTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      'VALIDATION_ERROR',
      400,
      `fileSize must not be greater than ${maxBytes}`,
    );
  }
}
