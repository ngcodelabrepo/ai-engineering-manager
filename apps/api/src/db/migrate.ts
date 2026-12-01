import { createPool, runMigrations } from "./client.js";

/**
 * Applies pending SQL migrations. Run as its own step (locally: pnpm --filter @aiem/api
 * db:migrate; in deploys: a gated job before the new API version starts), never on API boot.
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const pool = createPool(url);
  try {
    await runMigrations(pool);
    console.log("migrations applied");
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
