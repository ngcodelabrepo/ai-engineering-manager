import { AuditService } from "../audit/audit.service.js";
import { createDb, createPool } from "../db/client.js";
import { S3Storage, s3ConfigFromEnv } from "../storage/storage.js";
import { ProjectsService } from "./projects.service.js";

/**
 * Cleanup job: deletes attachment records (and partial objects) still pending after 1 hour.
 * Run on a schedule: DATABASE_URL=... pnpm --filter @aiem/api attachments:cleanup
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const pool = createPool(url);
  try {
    const db = createDb(pool);
    const service = new ProjectsService(db, new S3Storage(s3ConfigFromEnv()), new AuditService(db));
    console.log(JSON.stringify({ expired: await service.expirePendingAttachments() }));
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
