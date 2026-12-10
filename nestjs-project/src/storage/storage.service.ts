import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';
import storageConfig from '../config/storage.config';
import {
  INVALID_PARTS_ERROR_NAMES,
  NOT_FOUND_ERROR_NAMES,
  STORAGE_CLIENTS,
} from './storage.constants';
import {
  InvalidUploadPartsException,
  StorageObjectNotFoundException,
} from './storage.exceptions';

export interface UploadedPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface StoredObjectHead {
  size: number;
  contentType: string | null;
}

export interface StoredObjectStream {
  body: Readable;
  contentLength: number;
  contentRange: string | null;
  contentType: string | null;
}

/**
 * S3-compatible object storage (MinIO locally) — phase-03-videos/TD-02.
 * The API never moves video bytes through itself: it signs part URLs for the
 * client (TD-01) and only reads objects for Range delivery (TD-08).
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(STORAGE_CLIENTS.INTERNAL) private readonly client: S3Client,
    @Inject(STORAGE_CLIENTS.PUBLIC_SIGNER)
    private readonly publicSigner: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  get bucket(): string {
    return this.config.bucket;
  }

  get presignedUrlExpirationSeconds(): number {
    return this.config.presignedUrlExpirationSeconds;
  }

  /** Idempotent bucket bootstrap (the MinIO image has no shell for an init job). */
  async onModuleInit(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      if (!this.isNotFound(error)) throw error;
      try {
        await this.client.send(
          new CreateBucketCommand({ Bucket: this.bucket }),
        );
        this.logger.log(`Created bucket "${this.bucket}"`);
      } catch (createError) {
        // Another process (API or worker) created it concurrently.
        if (
          !(createError instanceof S3ServiceException) ||
          createError.name !== 'BucketAlreadyOwnedByYou'
        ) {
          throw createError;
        }
      }
    }
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const output = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!output.UploadId) {
      throw new Error('Storage did not return an UploadId');
    }
    return output.UploadId;
  }

  /** Presigned `PUT` for one part, signed with the browser-facing endpoint. */
  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicSigner,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: this.presignedUrlExpirationSeconds },
    );
  }

  /** Parts already stored for a multipart upload — used to resume uploads. */
  async listUploadedParts(
    key: string,
    uploadId: string,
  ): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;
    try {
      do {
        const output = await this.client.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const part of output.Parts ?? []) {
          parts.push({
            partNumber: part.PartNumber ?? 0,
            etag: part.ETag ?? '',
            size: part.Size ?? 0,
          });
        }
        marker = output.IsTruncated ? output.NextPartNumberMarker : undefined;
      } while (marker);
    } catch (error) {
      throw this.translatePartsError(error);
    }
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: ordered.map((part) => ({
              PartNumber: part.partNumber,
              ETag: part.etag,
            })),
          },
        }),
      );
    } catch (error) {
      throw this.translatePartsError(error);
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  async headObject(key: string): Promise<StoredObjectHead> {
    try {
      const output = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: output.ContentLength ?? 0,
        contentType: output.ContentType ?? null,
      };
    } catch (error) {
      if (this.isNotFound(error)) throw new StorageObjectNotFoundException();
      throw error;
    }
  }

  /** Streams an object (optionally a byte range, e.g. `bytes=0-1023`). */
  async getObject(key: string, range?: string): Promise<StoredObjectStream> {
    try {
      const output = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range }),
      );
      return {
        body: output.Body as Readable,
        contentLength: output.ContentLength ?? 0,
        contentRange: output.ContentRange ?? null,
        contentType: output.ContentType ?? null,
      };
    } catch (error) {
      if (this.isNotFound(error)) throw new StorageObjectNotFoundException();
      throw error;
    }
  }

  /** Short-lived internal URL, used by FFmpeg in the worker (TD-06). */
  async presignGetObject(key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: this.presignedUrlExpirationSeconds },
    );
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  private isNotFound(error: unknown): boolean {
    return (
      error instanceof S3ServiceException &&
      (NOT_FOUND_ERROR_NAMES as readonly string[]).includes(error.name)
    );
  }

  private translatePartsError(error: unknown): unknown {
    if (
      error instanceof S3ServiceException &&
      (INVALID_PARTS_ERROR_NAMES as readonly string[]).includes(error.name)
    ) {
      return new InvalidUploadPartsException(error.message);
    }
    return error;
  }
}
