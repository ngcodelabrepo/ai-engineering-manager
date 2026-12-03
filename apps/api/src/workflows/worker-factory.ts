import { NativeConnection, Worker } from "@temporalio/worker";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ArchitectureActivitiesService } from "../architecture/architecture.activities.js";
import { ARCHITECTURE_TASK_QUEUE } from "../architecture/runner.js";
import type { ExecutionActivitiesService } from "../execution/execution.activities.js";
import type { PlanningActivitiesService } from "../planning/planning.activities.js";

/** Workflow entry file: the .ts source under Vitest, the compiled .js in dist. */
function workflowsPath(): string {
  for (const ext of ["ts", "js"]) {
    const path = fileURLToPath(new URL(`./index.${ext}`, import.meta.url));
    if (existsSync(path)) return path;
  }
  throw new Error("workflows/index not found");
}

/** Builds the API worker: architecture and (when given) planning workflows and their activities. */
export function createArchitectureWorker(opts: {
  connection: NativeConnection;
  namespace: string;
  activities: ArchitectureActivitiesService;
  planning?: PlanningActivitiesService;
  execution?: ExecutionActivitiesService;
  taskQueue?: string;
  identity?: string;
}): Promise<Worker> {
  const a = opts.activities;
  const p = opts.planning;
  const e = opts.execution;
  return Worker.create({
    connection: opts.connection,
    namespace: opts.namespace,
    taskQueue: opts.taskQueue ?? ARCHITECTURE_TASK_QUEUE,
    ...(opts.identity ? { identity: opts.identity } : {}),
    workflowsPath: workflowsPath(),
    // Workflow sources import "./x.js"; let the bundler find the .ts file when running from source.
    bundlerOptions: {
      webpackConfigHook: (config) => {
        config.resolve = { ...config.resolve, extensionAlias: { ".js": [".ts", ".js"] } };
        return config;
      },
    },
    activities: {
      loadContext: a.loadContext.bind(a),
      runAgent: a.runAgent.bind(a),
      recordMessage: a.recordMessage.bind(a),
      complete: a.complete.bind(a),
      fail: a.fail.bind(a),
      ...(p
        ? {
            loadPlanningContext: p.loadPlanningContext.bind(p),
            runPlanner: p.runPlanner.bind(p),
            savePlan: p.savePlan.bind(p),
            failPlan: p.failPlan.bind(p),
          }
        : {}),
      ...(e
        ? {
            executeRun: e.executeRun.bind(e),
            nextStep: e.nextStep.bind(e),
            fixCycle: e.fixCycle.bind(e),
            escalate: e.escalate.bind(e),
          }
        : {}),
    },
  });
}
