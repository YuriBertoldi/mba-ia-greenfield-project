import { ApiProperty } from '@nestjs/swagger';
import { VideoResponseDto } from './video-response.dto';

export class UploadLayoutDto {
  @ApiProperty({
    example: 67108864,
    description: 'Bytes per part (the last one may be smaller)',
  })
  partSize: number;

  @ApiProperty({ example: 160 })
  partCount: number;

  @ApiProperty({
    example: 100,
    description: 'Max part numbers per signing request',
  })
  maxPartsPerRequest: number;
}

export class VideoUploadResponseDto {
  @ApiProperty({ type: VideoResponseDto })
  video: VideoResponseDto;

  @ApiProperty({ type: UploadLayoutDto })
  upload: UploadLayoutDto;
}
