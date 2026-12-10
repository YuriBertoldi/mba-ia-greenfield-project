import { ApiProperty } from '@nestjs/swagger';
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
  @ApiProperty({
    description: 'Original file name, used to derive the draft title',
    example: 'ferias.mp4',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  @ApiProperty({
    description: 'Declared file size in bytes (up to 10GiB)',
    example: 10737418240,
    minimum: 1,
    maximum: VIDEO_UPLOAD_DEFAULTS.MAX_SIZE_BYTES,
  })
  @IsInt()
  @Min(1)
  @Max(VIDEO_UPLOAD_DEFAULTS.MAX_SIZE_BYTES)
  fileSize: number;

  @ApiProperty({
    description: 'MIME type of the file; must be video/*',
    example: 'video/mp4',
    pattern: VIDEO_CONTENT_TYPE_PATTERN.source,
  })
  @IsString()
  @Matches(VIDEO_CONTENT_TYPE_PATTERN)
  contentType: string;
}
