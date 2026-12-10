import { computeUploadLayout } from './upload-layout.util';

const MIB = 1024 ** 2;

describe('computeUploadLayout', () => {
  it('should use the configured part size and a smaller last part', () => {
    expect(computeUploadLayout(100 * MIB + 1, 64 * MIB)).toEqual({
      partSize: 64 * MIB,
      partCount: 2,
    });
  });

  it('should grow the part size to stay within 10,000 parts', () => {
    const layout = computeUploadLayout(1024 ** 4, 64 * MIB);

    expect(layout.partCount).toBeLessThanOrEqual(10000);
    expect(layout.partSize * layout.partCount).toBeGreaterThanOrEqual(
      1024 ** 4,
    );
  });
});
