import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => {
  const endpoint = process.env.STORAGE_ENDPOINT || 'http://minio:9000';
  return {
    endpoint,
    // Endpoint used only to sign URLs handed to clients (browser uploads).
    // Defaults to the internal endpoint so containers can use the URLs too.
    publicEndpoint: process.env.STORAGE_PUBLIC_ENDPOINT || endpoint,
    region: process.env.STORAGE_REGION || 'us-east-1',
    accessKey: process.env.STORAGE_ACCESS_KEY ?? '',
    secretKey: process.env.STORAGE_SECRET_KEY ?? '',
    bucket: process.env.STORAGE_BUCKET || 'streamtube-videos',
    presignedUrlExpirationSeconds: parseInt(
      process.env.STORAGE_PRESIGNED_URL_EXPIRATION_SECONDS || '3600',
      10,
    ),
  };
});
