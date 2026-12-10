/** Video lifecycle (phase-03-videos/TD-09). */
export enum VideoStatus {
  /** Pre-registered when the upload starts; upload in progress. */
  DRAFT = 'draft',
  /** Upload completed and the processing job was enqueued. */
  PROCESSING = 'processing',
  /** Duration, metadata and thumbnail extracted; streamable. */
  READY = 'ready',
  /** Upload rejected or processing failed after all attempts. */
  ERROR = 'error',
}
