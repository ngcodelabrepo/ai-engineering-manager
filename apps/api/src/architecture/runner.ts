import { Logger } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import type { ArchitectureActivitiesService } from "./architecture.activities.js";
import { architectureProcess, type ArchitectureInput } from "./process.js";

export const WORKFLOW_RUNNER = Symbol("WORKFLOW_RUNNER");
export const ARCHITECTURE_TASK_QUEUE = "architecture";

/** Starts long-running processes. Returns the workflow ID to store on the version. */
export interface WorkflowRunner {
  readonly durable: boolean;
  startArchitecture(input: ArchitectureInput): Promise<string>;
}

/** Durable: the process runs as a Temporal workflow on the API worker (src/worker.ts). */
export class TemporalRunner implements WorkflowRunner {
  readonly durable = true;
  constructor(private readonly client: Client) {}

  async startArchitecture(input: ArchitectureInput): Promise<string> {
    const workflowId = `architecture-${input.versionId}`;
    await this.client.workflow.start("architectureWorkflow", {
      taskQueue: ARCHITECTURE_TASK_QUEUE,
      workflowId,
      args: [input],
    });
    return workflowId;
  }
}

/**
 * Tests and dry runs only: the same process in this process, not durable across restarts.
 * main.ts uses TemporalRunner whenever TEMPORAL_ADDRESS is set.
 */
export class InProcessRunner implements WorkflowRunner {
  readonly durable = false;
  private readonly log = new Logger("InProcessRunner");
  /** Settles when the latest started process finishes (tests await it). */
  last: Promise<unknown> = Promise.resolve();

  constructor(private readonly activities: ArchitectureActivitiesService) {}

  async startArchitecture(input: ArchitectureInput): Promise<string> {
    this.last = architectureProcess(this.activities, input).catch(async (err: unknown) => {
      this.log.error(`architecture ${input.versionId} crashed: ${String(err)}`);
      await this.activities.fail({ input, reason: `internal error: ${String(err)}` });
    });
    return `in-process-${input.versionId}`;
  }
}
