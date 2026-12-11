import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateTestVideo } from '../test/media-fixtures';
import { MediaInputInvalidException } from './media.exceptions';
import { MediaService } from './media.service';

describe('MediaService (integration, real ffmpeg)', () => {
  const service = new MediaService();
  let dir: string;
  let videoPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'media-spec-'));
    videoPath = join(dir, 'clip.mp4');
    generateTestVideo(videoPath);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('should extract duration, dimensions and codecs', async () => {
    const result = await service.probe(videoPath);

    expect(result.durationSeconds).toBeCloseTo(2, 0);
    expect(result.width).toBe(320);
    expect(result.height).toBe(240);
    expect(result.metadata).toEqual(
      expect.objectContaining({
        videoCodec: 'h264',
        audioCodec: 'aac',
        frameRate: 30,
      }),
    );
    expect(result.metadata.formatName).toContain('mp4');
  });

  it('should capture a JPEG thumbnail', async () => {
    const jpeg = await service.captureThumbnail(videoPath, 0.2);

    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it('should reject a text file as an invalid input', async () => {
    const textPath = join(dir, 'notes.bin');
    writeFileSync(textPath, 'this is definitely not a video\n'.repeat(50));

    await expect(service.probe(textPath)).rejects.toBeInstanceOf(
      MediaInputInvalidException,
    );
  });

  it('should reject a still image as an invalid input', async () => {
    const imagePath = join(dir, 'frame.jpg');
    writeFileSync(imagePath, await service.captureThumbnail(videoPath, 0));

    await expect(service.probe(imagePath)).rejects.toBeInstanceOf(
      MediaInputInvalidException,
    );
  });
});
