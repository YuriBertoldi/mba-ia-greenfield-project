import {
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { VIDEO_UPLOAD_DEFAULTS } from '../../config/video.config';
import { VIDEO_CONTENT_TYPE_PATTERN } from '../videos.constants';

export class CreateVideoUploadDto {
  /** Original file name, used to derive the draft title. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** Declared file size in bytes (up to 10GiB). */
  @IsInt()
  @Min(1)
  @Max(VIDEO_UPLOAD_DEFAULTS.MAX_SIZE_BYTES)
  fileSize: number;

  /** MIME type of the file; must be `video/*`. */
  @IsString()
  @Matches(VIDEO_CONTENT_TYPE_PATTERN)
  contentType: string;
}
