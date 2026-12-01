import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Object storage used for attachments, reports and transcripts. */
export interface Storage {
  /** Returns a short-lived URL the client uses to PUT the file directly to storage. */
  presignPut(key: string, contentType: string, sizeBytes: number): Promise<string>;
}

/** Nest injection token for the Storage implementation. */
export const STORAGE = Symbol("STORAGE");

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export function s3ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3StorageConfig {
  return {
    endpoint: env.S3_ENDPOINT || undefined,
    region: env.S3_REGION ?? "us-east-1",
    bucket: env.S3_BUCKET ?? "aiem-local",
    accessKeyId: env.S3_ACCESS_KEY || undefined,
    secretAccessKey: env.S3_SECRET_KEY || undefined,
  };
}

/** S3 (AWS in staging/production, SeaweedFS locally). Presigned URLs expire after 15 minutes. */
export class S3Storage implements Storage {
  private readonly client: S3Client;

  constructor(private readonly config: S3StorageConfig) {
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      credentials:
        config.accessKeyId && config.secretAccessKey
          ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }
          : undefined,
    });
  }

  presignPut(key: string, contentType: string, sizeBytes: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
      }),
      { expiresIn: 900 },
    );
  }
}
