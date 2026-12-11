export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

/** Bounded retention of finished jobs in Redis (phase-03-videos/TD-09). */
export const VIDEO_PROCESSING_JOB_RETENTION = {
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
} as const;

export interface ProcessVideoJobData {
  videoId: string;
}
