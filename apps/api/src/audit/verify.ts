import { AuditService } from "./audit.service.js";
import { createDb, createPool } from "../db/client.js";

/**
 * Verifier job: recomputes the whole audit hash chain and exits non-zero if it is broken.
 * Run on a schedule (nightly in staging/production) and before each release:
 *   DATABASE_URL=... pnpm --filter @aiem/api audit:verify
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const pool = createPool(url);
  try {
    const result = await new AuditService(createDb(pool)).verify();
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
