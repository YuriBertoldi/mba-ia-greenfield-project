export const STORAGE_CLIENTS = {
  /** Executes commands against the storage (Compose service name). */
  INTERNAL: Symbol('STORAGE_INTERNAL_S3_CLIENT'),
  /** Only signs URLs that are handed to clients (browser-facing endpoint). */
  PUBLIC_SIGNER: Symbol('STORAGE_PUBLIC_SIGNER_S3_CLIENT'),
} as const;

/** S3 error names that mean "the multipart part list is not acceptable". */
export const INVALID_PARTS_ERROR_NAMES = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
  'NoSuchUpload',
] as const;

export const NOT_FOUND_ERROR_NAMES = ['NotFound', 'NoSuchKey'] as const;
