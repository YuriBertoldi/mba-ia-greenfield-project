import { DomainException } from '../common/exceptions/domain.exception';

/** The storage rejected the multipart part list (bad ETag, order, size or upload id). */
export class InvalidUploadPartsException extends DomainException {
  constructor(message = 'Uploaded parts are invalid or incomplete') {
    super('INVALID_UPLOAD_PARTS', 400, message);
  }
}

/** The requested object does not exist in the bucket. */
export class StorageObjectNotFoundException extends DomainException {
  constructor() {
    super('STORAGE_OBJECT_NOT_FOUND', 404, 'Stored object not found');
  }
}
