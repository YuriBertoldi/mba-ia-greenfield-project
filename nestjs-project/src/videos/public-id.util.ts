import { randomBytes } from 'node:crypto';

/** 8 random bytes (64 bits) encode to exactly 11 base64url characters (phase-03-videos/TD-07). */
const PUBLIC_ID_BYTES = 8;

export const PUBLIC_ID_LENGTH = 11;
export const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
