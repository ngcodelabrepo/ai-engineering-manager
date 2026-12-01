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
  /** Static credentials for local SeaweedFS; omit in AWS to use the task role. */
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/** Environment variable names for the local S3 credentials. */
const CREDENTIAL_ENV = { id: "S3_ACCESS_KEY", pw: "S3_SECRET_KEY" } as const;

export function s3ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3StorageConfig {
  const id = env[CREDENTIAL_ENV.id];
  const pw = env[CREDENTIAL_ENV.pw];
  return {
    endpoint: env.S3_ENDPOINT || undefined,
    region: env.S3_REGION ?? "us-east-1",
    bucket: env.S3_BUCKET ?? "aiem-local",
    credentials: id && pw ? { accessKeyId: id, secretAccessKey: pw } : undefined,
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
      credentials: config.credentials,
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
