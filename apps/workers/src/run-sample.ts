import { randomUUID } from "node:crypto";
import { TASK_QUEUES } from "./task-queues.js";
import { createClient } from "./client.js";
import { temporalConfig } from "./temporal/config.js";
import { sampleWorkflow } from "./workflows/index.js";

/** Starts one sample workflow against a running worker: pnpm --filter @aiem/workers sample */
async function main(): Promise<void> {
  const client = await createClient(temporalConfig());
  const result = await client.workflow.execute(sampleWorkflow, {
    taskQueue: TASK_QUEUES.system,
    workflowId: `sample-${randomUUID()}`,
    args: [{ steps: 3 }],
  });
  console.log(result);
  await client.connection.close();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
