import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { NativeConnection, Worker } from "@temporalio/worker";
import { hostname } from "node:os";
import { AppModule } from "./app.module.js";
import { ArchitectureActivitiesService } from "./architecture/architecture.activities.js";
import { ARCHITECTURE_TASK_QUEUE } from "./architecture/runner.js";
import { loadConfig } from "./config.js";
import { ExecutionActivitiesService } from "./execution/execution.activities.js";
import { PlanningActivitiesService } from "./planning/planning.activities.js";
import { buildDeps } from "./deps.js";
import { createArchitectureWorker } from "./workflows/worker-factory.js";

/**
 * Temporal worker for the API's workflows (architecture discussion, planning). Runs the same Nest
 * services as the API, without the HTTP server: pnpm --filter @aiem/api worker
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const { deps, pool } = await buildDeps(config);
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(deps));
  const connection = await NativeConnection.connect({
    address: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233",
  });
  let worker: Worker | undefined;
  try {
    worker = await createArchitectureWorker({
      connection,
      namespace: process.env.TEMPORAL_NAMESPACE ?? "default",
      activities: app.get(ArchitectureActivitiesService),
      planning: app.get(PlanningActivitiesService),
      execution: app.get(ExecutionActivitiesService),
      identity: `aiem-api-worker@${hostname()}:${process.pid}`,
    });
    console.log(`api worker polling '${ARCHITECTURE_TASK_QUEUE}'`);
    await worker.run();
  } finally {
    await connection.close();
    await app.close();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
