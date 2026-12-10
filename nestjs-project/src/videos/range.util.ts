export interface ByteRange {
  start: number;
  end: number;
}

export const RANGE_UNSATISFIABLE = 'unsatisfiable' as const;

export type ParsedRange = ByteRange | typeof RANGE_UNSATISFIABLE | undefined;

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Parses a single-range `Range` header against an object of `size` bytes
 * (phase-03-videos/TD-08):
 * - `undefined` when absent, malformed or multi-range → serve the whole body (200);
 * - `'unsatisfiable'` when the start is past the end of the object → 416;
 * - otherwise the inclusive byte range, with `end` clamped to `size - 1`.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ParsedRange {
  if (!header) return undefined;
  const match = SINGLE_RANGE.exec(header.trim());
  if (!match) return undefined;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return undefined;

  if (rawStart === '') {
    // Suffix range: the last N bytes.
    const length = Number(rawEnd);
    if (length === 0 || size === 0) return RANGE_UNSATISFIABLE;
    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(rawStart);
  if (start >= size) return RANGE_UNSATISFIABLE;
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (end < start) return undefined;
  return { start, end };
}

export function toRangeHeader(range: ByteRange): string {
  return `bytes=${range.start}-${range.end}`;
}
