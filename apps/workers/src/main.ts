import { hostname } from "node:os";
import { NativeConnection } from "@temporalio/worker";
import { TASK_QUEUES } from "./task-queues.js";
import { createTracing } from "./telemetry.js";
import { temporalConfig } from "./temporal/config.js";
import { createWorker } from "./worker.js";

/**
 * Worker process entry point. Polls the `system` queue (sample workflow) for now; ticket and
 * architecture queues are added with their workflows. SIGINT/SIGTERM trigger a graceful
 * shutdown: in-flight activities finish, workflows continue on another worker.
 */
async function main(): Promise<void> {
  const config = temporalConfig();
  const tracing = createTracing("aiem-workers");
  const connection = await NativeConnection.connect({ address: config.address });
  try {
    const worker = await createWorker({
      connection,
      namespace: config.namespace,
      taskQueue: TASK_QUEUES.system,
      tracing,
      identity: `aiem-workers@${hostname()}:${process.pid}`,
    });
    console.log(`worker polling '${TASK_QUEUES.system}' on ${config.address}/${config.namespace}`);
    await worker.run();
  } finally {
    await connection.close();
    await tracing.spanProcessor.shutdown();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
