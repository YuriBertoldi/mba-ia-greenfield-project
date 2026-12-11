import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
  UseFilters,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiProduces,
  ApiExtraModels,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { attachmentDisposition } from './content-disposition.util';
import { CompleteVideoUploadDto } from './dto/complete-video-upload.dto';
import { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { SignUploadPartsDto } from './dto/sign-upload-parts.dto';
import {
  SignedUploadPartsResponseDto,
  UploadedPartsResponseDto,
} from './dto/upload-parts-response.dto';
import { toVideoResponse, VideoResponseDto } from './dto/video-response.dto';
import { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { RangeNotSatisfiableFilter } from './range-not-satisfiable.filter';
import {
  VideoDeliveryService,
  type DeliveredContent,
} from './video-delivery.service';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

const ERROR_SCHEMA = { $ref: getSchemaPath(ApiErrorEnvelope) };
const BINARY_SCHEMA = { type: 'string', format: 'binary' };

/** The global throttler is scoped to auth (phase-02-auth/TD-08). */
@SkipThrottle()
@ApiTags('videos')
@ApiExtraModels(ApiErrorEnvelope)
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    private readonly videosService: VideosService,
    private readonly videoDeliveryService: VideoDeliveryService,
  ) {}

  @Post()
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft in the caller channel and opens a multipart upload in the object storage. The file bytes never go through the API: request part URLs next and PUT the parts directly to the storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload opened',
    type: VideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (size above the limit, non-video type)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'The authenticated user has no channel',
    schema: ERROR_SCHEMA,
  })
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoUploadDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videoUploadsService.startUpload(user.sub, dto);
  }

  @Post(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign upload part URLs',
    description:
      'Returns presigned URLs to PUT the given parts directly to the object storage. Only the owner can sign parts, and only while the video is a draft.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned part URLs',
    type: SignedUploadPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part number outside 1..partCount',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload is not in progress',
    schema: ERROR_SCHEMA,
  })
  async signParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: SignUploadPartsDto,
  ): Promise<SignedUploadPartsResponseDto> {
    return this.videoUploadsService.signParts(
      user.sub,
      publicId,
      dto.partNumbers,
    );
  }

  @Get(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List uploaded parts',
    description:
      'Lists the parts already stored for the upload in progress, so an interrupted upload can resume by sending only the missing parts.',
  })
  @ApiResponse({
    status: 200,
    description: 'Parts already uploaded',
    type: UploadedPartsResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload is not in progress',
    schema: ERROR_SCHEMA,
  })
  async listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadedPartsResponseDto> {
    return this.videoUploadsService.listUploadedParts(user.sub, publicId);
  }

  @Post(':publicId/upload/complete')
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Completes the multipart upload with the ETags of every part, checks the stored size against the declared one and enqueues the video for processing (duration, metadata and thumbnail). Processing is asynchronous: poll GET /videos/{publicId} until the status is ready or error.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; the video is now processing',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or the storage rejected the parts',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload is not in progress',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 422,
    description: 'Stored size differs from the declared size',
    schema: ERROR_SCHEMA,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteVideoUploadDto,
  ): Promise<VideoResponseDto> {
    return this.videoUploadsService.completeUpload(
      user.sub,
      publicId,
      dto.parts,
    );
  }

  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a video of the caller',
    description:
      'Returns the video with its processing status and extracted metadata, for the owner to follow the upload and processing (poll until ready or error).',
  })
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: ERROR_SCHEMA,
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    return toVideoResponse(
      await this.videosService.getOwnedByPublicId(publicId, user.sub),
    );
  }

  @Public()
  @Get(':publicId/stream')
  @UseFilters(RangeNotSatisfiableFilter)
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Plays a ready video by its unique URL without downloading it first. Supports a single HTTP Range (206 Partial Content) so players can seek. No authentication is required.',
  })
  @ApiHeader({
    name: 'Range',
    required: false,
    description: 'Single byte range, e.g. bytes=0-1048575',
  })
  @ApiProduces('video/*')
  @ApiResponse({
    status: 200,
    description: 'Whole video (no or ignored Range)',
    schema: BINARY_SCHEMA,
  })
  @ApiResponse({
    status: 206,
    description: 'Requested byte range',
    schema: BINARY_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 416,
    description: 'Range start beyond the video size',
    schema: ERROR_SCHEMA,
  })
  async stream(
    @Param('publicId') publicId: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const content = await this.videoDeliveryService.openVideo(publicId, range);
    await this.send(res, content);
  }

  @Public()
  @Get(':publicId/download')
  @UseFilters(RangeNotSatisfiableFilter)
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Downloads the original file of a ready video with its original name (Content-Disposition: attachment). Supports a single HTTP Range so downloads can resume. No authentication is required.',
  })
  @ApiHeader({
    name: 'Range',
    required: false,
    description: 'Single byte range to resume a download, e.g. bytes=1048576-',
  })
  @ApiProduces('video/*')
  @ApiResponse({
    status: 200,
    description: 'Whole file as an attachment',
    schema: BINARY_SCHEMA,
  })
  @ApiResponse({
    status: 206,
    description: 'Requested byte range',
    schema: BINARY_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 416,
    description: 'Range start beyond the video size',
    schema: ERROR_SCHEMA,
  })
  async download(
    @Param('publicId') publicId: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const content = await this.videoDeliveryService.openVideo(publicId, range);
    await this.send(res, content, {
      'Content-Disposition': attachmentDisposition(content.fileName),
    });
  }

  @Public()
  @Get(':publicId/thumbnail')
  @ApiOperation({
    summary: 'Get a video thumbnail',
    description:
      'Returns the JPEG thumbnail generated while processing a ready video. No authentication is required.',
  })
  @ApiProduces('image/jpeg')
  @ApiResponse({
    status: 200,
    description: 'JPEG thumbnail',
    schema: BINARY_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  async thumbnail(
    @Param('publicId') publicId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.send(
      res,
      await this.videoDeliveryService.openThumbnail(publicId),
    );
  }

  /** Writes the headers and pipes the storage body without buffering it. */
  private async send(
    res: Response,
    content: DeliveredContent,
    extraHeaders: Record<string, string> = {},
  ): Promise<void> {
    res.status(content.statusCode);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', content.contentType);
    res.setHeader('Content-Length', String(content.contentLength));
    if (content.contentRange) {
      res.setHeader('Content-Range', content.contentRange);
    }
    for (const [name, value] of Object.entries(extraHeaders)) {
      res.setHeader(name, value);
    }
    try {
      await pipeline(content.body, res);
    } catch {
      // The client aborted (seek, closed tab): stop reading from the storage.
      content.body.destroy();
    }
  }
}
