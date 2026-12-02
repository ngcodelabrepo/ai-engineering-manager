import { Logger } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import { ARCHITECTURE_TASK_QUEUE } from "../architecture/runner.js";
import type { PlanningActivitiesService } from "./planning.activities.js";
import { planningProcess, type PlanningInput } from "./process.js";

export const PLANNING_RUNNER = Symbol("PLANNING_RUNNER");

export interface PlanningRunner {
  readonly durable: boolean;
  startPlanning(input: PlanningInput): Promise<string>;
}

/** Durable: runs as a Temporal workflow on the API worker (same task queue as architecture). */
export class TemporalPlanningRunner implements PlanningRunner {
  readonly durable = true;
  constructor(private readonly client: Client) {}

  async startPlanning(input: PlanningInput): Promise<string> {
    const workflowId = `planning-${input.planId}`;
    await this.client.workflow.start("planningWorkflow", {
      taskQueue: ARCHITECTURE_TASK_QUEUE,
      workflowId,
      args: [input],
    });
    return workflowId;
  }
}

/** Tests and local trials: same process, in this process, not durable. */
export class InProcessPlanningRunner implements PlanningRunner {
  readonly durable = false;
  private readonly log = new Logger("InProcessPlanningRunner");
  /** Settles when the latest started process finishes (tests await it). */
  last: Promise<unknown> = Promise.resolve();

  constructor(private readonly activities: PlanningActivitiesService) {}

  async startPlanning(input: PlanningInput): Promise<string> {
    this.last = planningProcess(this.activities, input).catch(async (err: unknown) => {
      this.log.error(`planning ${input.planId} crashed: ${String(err)}`);
      await this.activities.failPlan({ input, reason: `internal error: ${String(err)}` });
    });
    return `in-process-${input.planId}`;
  }
}
