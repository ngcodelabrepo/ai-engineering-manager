import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry";
import { Worker, type NativeConnection } from "@temporalio/worker";
import { createActivities, type StepObserver } from "./activities/index.js";
import type { Tracing } from "./telemetry.js";

const require = createRequire(import.meta.url);

/** Workflow entry file: the .ts source under Vitest, the compiled .js in dist. */
export function workflowsPath(): string {
  for (const ext of ["ts", "js"]) {
    const path = fileURLToPath(new URL(`./workflows/index.${ext}`, import.meta.url));
    if (existsSync(path)) return path;
  }
  throw new Error("workflows/index not found next to worker.ts");
}

/** Workflow-side OpenTelemetry interceptors (bundled into the workflow sandbox). */
export const workflowInterceptorModules = [
  require.resolve("@temporalio/interceptors-opentelemetry/lib/workflow-interceptors"),
];

export interface CreateWorkerOptions {
  connection: NativeConnection;
  namespace: string;
  taskQueue: string;
  tracing: Tracing;
  observer?: StepObserver;
  /** A unique identity per process; Temporal shows it in the UI and history. */
  identity?: string;
}

export function createWorker(options: CreateWorkerOptions): Promise<Worker> {
  const { tracing } = options;
  return Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: options.taskQueue,
    identity: options.identity,
    workflowsPath: workflowsPath(),
    activities: createActivities(options.observer),
    interceptors: {
      workflowModules: workflowInterceptorModules,
      activity: [(ctx) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(ctx) })],
    },
    sinks: {
      exporter: makeWorkflowExporter(tracing.spanProcessor, tracing.resource),
    },
  });
}
