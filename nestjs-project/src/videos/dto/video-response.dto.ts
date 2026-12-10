import { ApiProperty } from '@nestjs/swagger';
import type { Video, VideoMetadata } from '../entities/video.entity';
import { VideoStatus } from '../video-status.enum';

export class VideoMetadataDto implements VideoMetadata {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
  })
  formatName: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 685000 })
  bitRate: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 30 })
  frameRate: number | null;
}

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'aB3dE5fG7hJ' })
  publicId: string;

  @ApiProperty({ example: 'ferias' })
  title: string;

  @ApiProperty({ enum: VideoStatus, enumName: 'VideoStatus' })
  status: VideoStatus;

  @ApiProperty({ example: 'ferias.mp4' })
  originalFileName: string;

  @ApiProperty({ example: 'video/mp4' })
  contentType: string;

  @ApiProperty({ example: 10737418240 })
  sizeBytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 125.4 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ type: String, nullable: true })
  processingError: string | null;

  @ApiProperty({ example: '/videos/aB3dE5fG7hJ/stream' })
  streamUrl: string;

  @ApiProperty({ example: '/videos/aB3dE5fG7hJ/download' })
  downloadUrl: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '/videos/aB3dE5fG7hJ/thumbnail',
    description: 'null until the video is ready',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  processedAt: Date | null;
}

export function toVideoResponse(video: Video): VideoResponseDto {
  const base = `/videos/${video.public_id}`;
  return {
    id: video.id,
    publicId: video.public_id,
    title: video.title,
    status: video.status,
    originalFileName: video.original_file_name,
    contentType: video.content_type,
    sizeBytes: video.size_bytes,
    durationSeconds: video.duration_seconds ?? null,
    width: video.width ?? null,
    height: video.height ?? null,
    metadata: video.metadata ?? null,
    processingError: video.processing_error ?? null,
    streamUrl: `${base}/stream`,
    downloadUrl: `${base}/download`,
    thumbnailUrl:
      video.status === VideoStatus.READY && video.thumbnail_key
        ? `${base}/thumbnail`
        : null,
    createdAt: video.created_at,
    processedAt: video.processed_at ?? null,
  };
}
