import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Object storage used for attachments, reports and transcripts. */
export interface Storage {
  /** Returns a short-lived URL the client uses to PUT the file directly to storage. */
  presignPut(key: string, contentType: string, sizeBytes: number): Promise<string>;
  /** Size of a stored object, or null if it does not exist. */
  head(key: string): Promise<{ sizeBytes: number } | null>;
  /** Deletes an object; succeeds if it is already gone. */
  delete(key: string): Promise<void>;
  /** MD-2: stores an object the platform produced (a build artifact). */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** MD-2: a short-lived URL to download an object, saved under `filename`. */
  presignGet(key: string, filename: string): Promise<string>;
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

  async head(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return { sizeBytes: res.ContentLength ?? 0 };
    } catch (err) {
      if (err instanceof NotFound || (err as { name?: string }).name === "NotFound") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
      }),
    );
  }

  presignGet(key: string, filename: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\\r\n]/g, "_")}"`,
      }),
      { expiresIn: 900 },
    );
  }
}
