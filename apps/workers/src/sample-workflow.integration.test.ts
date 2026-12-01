import { randomUUID } from "node:crypto";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import type { Client } from "@temporalio/client";
import { NativeConnection, type Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "./client.js";
import { createTracing } from "./telemetry.js";
import { temporalConfig } from "./temporal/config.js";
import { createWorker } from "./worker.js";
import { progressQuery, proceedSignal, sampleWorkflow } from "./workflows/index.js";

// Needs a Temporal server: `pnpm infra:up` locally, the compose service in CI.
const enabled = Boolean(process.env.TEMPORAL_ADDRESS);
const config = temporalConfig();

async function waitFor(check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("condition not met in time");
}

describe.skipIf(!enabled)("sampleWorkflow on a real Temporal server", () => {
  let connection: NativeConnection;
  let client: Client;
  const exporter = new InMemorySpanExporter();
  const tracing = createTracing("aiem-workers-test", { exporter });

  beforeAll(async () => {
    connection = await NativeConnection.connect({ address: config.address });
    client = await createClient(config);
  });

  afterAll(async () => {
    await client?.connection.close();
    await connection?.close();
  });

  function startWorker(taskQueue: string, executions: number[], identity: string): Promise<Worker> {
    return createWorker({
      connection,
      namespace: config.namespace,
      taskQueue,
      tracing,
      identity,
      observer: { onStep: (step) => executions.push(step) },
    });
  }

  it(
    "survives a worker restart mid-run without re-running completed steps",
    { timeout: 120_000 },
    async () => {
      const taskQueue = `test-${randomUUID()}`;
      const executions: number[] = [];

      // 1. Worker A runs step 1, then the workflow pauses waiting for a signal.
      const workerA = await startWorker(taskQueue, executions, "worker-a");
      const runA = workerA.run();
      const handle = await client.workflow.start(sampleWorkflow, {
        taskQueue,
        workflowId: `sample-restart-${randomUUID()}`,
        args: [{ steps: 3, pauseAfterStep: 1 }],
      });
      await waitFor(async () => (await handle.query(progressQuery)) === 1);

      // 2. Worker A goes away while the workflow is mid-run.
      workerA.shutdown();
      await runA;

      // 3. The signal arrives while no worker is running; Temporal stores it.
      await handle.signal(proceedSignal);

      // 4. A brand-new worker replays history and finishes the remaining steps.
      const workerB = await startWorker(taskQueue, executions, "worker-b");
      const result = await workerB.runUntil(handle.result());

      expect(result).toEqual(["step-1-done", "step-2-done", "step-3-done"]);
      // Each step's activity ran exactly once: step 1 was not repeated after the restart.
      expect(executions).toEqual([1, 2, 3]);

      // 5. Tracing: workflow and activity spans were produced and share one trace.
      await tracing.spanProcessor.forceFlush();
      const spans = exporter.getFinishedSpans();
      const names = spans.map((s) => s.name);
      expect(names.some((n) => n.includes("sampleWorkflow"))).toBe(true);
      expect(names.some((n) => n.includes("performStep"))).toBe(true);
      const activitySpan = spans.find((s) => s.name.includes("performStep"));
      const workflowSpan = spans.find((s) => s.name.includes("sampleWorkflow"));
      expect(activitySpan?.spanContext().traceId).toBe(workflowSpan?.spanContext().traceId);
    },
  );
});
