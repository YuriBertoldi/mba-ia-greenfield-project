import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import {
  MEDIA_BINARIES,
  MEDIA_TIMEOUTS_MS,
  NON_VIDEO_FORMAT_PATTERN,
  STDERR_TAIL_LENGTH,
  THUMBNAIL_MAX_WIDTH,
} from './media.constants';
import {
  MediaInputInvalidException,
  MediaProcessingException,
} from './media.exceptions';
import type { FfprobeOutput, ProbeResult } from './media.types';

interface ProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/** ffprobe messages that mean "this is not a readable media file". */
const INVALID_INPUT_STDERR =
  /Invalid data found when processing input|could not find codec parameters|moov atom not found|End of file/i;

function parseNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `"30000/1001"` → 29.97; `"0/0"` → null. */
function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split('/').map(Number);
  if (!den || !Number.isFinite(num) || !Number.isFinite(den) || num === 0) {
    return null;
  }
  return Math.round((num / den) * 1000) / 1000;
}

function tail(text: string): string {
  return text.trim().slice(-STDERR_TAIL_LENGTH);
}

/**
 * FFmpeg integration (phase-03-videos/TD-06): spawns `ffprobe`/`ffmpeg` with
 * array arguments (no shell). `input` is a local path or an HTTP(S) URL —
 * the worker passes a presigned GET URL, so the file is never copied.
 */
@Injectable()
export class MediaService {
  async probe(input: string): Promise<ProbeResult> {
    const result = await this.run(
      MEDIA_BINARIES.FFPROBE,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        input,
      ],
      MEDIA_TIMEOUTS_MS.PROBE,
    );
    if (result.code !== 0) {
      if (INVALID_INPUT_STDERR.test(result.stderr)) {
        throw new MediaInputInvalidException(
          `Not a readable video: ${tail(result.stderr)}`,
        );
      }
      throw new MediaProcessingException(
        `ffprobe failed (exit ${result.code}): ${tail(result.stderr)}`,
      );
    }

    let output: FfprobeOutput;
    try {
      output = JSON.parse(result.stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new MediaProcessingException('ffprobe returned invalid JSON');
    }
    return this.normalize(output);
  }

  /** One JPEG frame at `atSeconds`, scaled down to at most 1280px wide. */
  async captureThumbnail(input: string, atSeconds: number): Promise<Buffer> {
    const result = await this.run(
      MEDIA_BINARIES.FFMPEG,
      [
        '-v',
        'error',
        '-ss',
        atSeconds.toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-2`,
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-',
      ],
      MEDIA_TIMEOUTS_MS.THUMBNAIL,
    );
    if (result.code !== 0 || result.stdout.length === 0) {
      throw new MediaProcessingException(
        `ffmpeg thumbnail failed (exit ${result.code}): ${tail(result.stderr)}`,
      );
    }
    return result.stdout;
  }

  private normalize(output: FfprobeOutput): ProbeResult {
    const streams = output.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    const formatName = output.format?.format_name ?? null;

    if (!video || !video.width || !video.height) {
      throw new MediaInputInvalidException('The file has no video stream');
    }
    if (formatName && NON_VIDEO_FORMAT_PATTERN.test(formatName)) {
      throw new MediaInputInvalidException(
        `Unsupported input format: ${formatName}`,
      );
    }
    const durationSeconds =
      parseNumber(output.format?.duration) ?? parseNumber(video.duration);
    if (!durationSeconds || durationSeconds <= 0) {
      throw new MediaInputInvalidException('The video has no duration');
    }

    return {
      durationSeconds,
      width: video.width,
      height: video.height,
      metadata: {
        formatName,
        bitRate: parseNumber(output.format?.bit_rate),
        videoCodec: video.codec_name ?? null,
        audioCodec: audio?.codec_name ?? null,
        frameRate:
          parseFrameRate(video.avg_frame_rate) ??
          parseFrameRate(video.r_frame_rate),
      },
    };
  }

  private run(
    command: string,
    args: string[],
    timeoutMs: number,
  ): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(
          -STDERR_TAIL_LENGTH * 4,
        );
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(
          new MediaProcessingException(
            `Could not run ${command}: ${error.message}`,
          ),
        );
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(
            new MediaProcessingException(
              `${command} exceeded ${timeoutMs}ms and was killed`,
            ),
          );
          return;
        }
        resolve({ code, stdout: Buffer.concat(stdout), stderr });
      });
    });
  }
}
