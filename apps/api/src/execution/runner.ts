import { Logger } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import { ARCHITECTURE_TASK_QUEUE } from "../architecture/runner.js";
import type { ExecutionActivitiesService } from "./execution.activities.js";
import { ticketRunProcess } from "./process.js";
import type { TicketRunInput } from "./types.js";

export const TICKET_RUNNER = Symbol("TICKET_RUNNER");

export interface TicketRunner {
  readonly durable: boolean;
  start(input: TicketRunInput): Promise<string>;
  /** Resolves when the run's process (implementation, fix loop, escalation) has finished. */
  settled(workflowId: string): Promise<void>;
}

/** Durable: a Temporal workflow on the API worker (same task queue as the other workflows). */
export class TemporalTicketRunner implements TicketRunner {
  readonly durable = true;
  constructor(private readonly client: Client) {}

  async start(input: TicketRunInput): Promise<string> {
    const workflowId = `ticket-run-${input.runId}`;
    await this.client.workflow.start("ticketRunWorkflow", {
      taskQueue: ARCHITECTURE_TASK_QUEUE,
      workflowId,
      args: [input],
    });
    return workflowId;
  }

  async settled(workflowId: string): Promise<void> {
    await this.client.workflow
      .getHandle(workflowId)
      .result()
      .catch(() => undefined);
  }
}

/** Tests and local trials: the same process (implement, fix loop, escalation) in this process. */
export class InProcessTicketRunner implements TicketRunner {
  readonly durable = false;
  private readonly log = new Logger("InProcessTicketRunner");
  last: Promise<unknown> = Promise.resolve();
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(private readonly activities: ExecutionActivitiesService) {}

  async start(input: TicketRunInput): Promise<string> {
    const a = this.activities;
    this.last = ticketRunProcess(
      {
        executeRun: (i) => a.executeRun(i),
        nextStep: (i) => a.nextStep(i),
        fixCycle: (x) => a.fixCycle(x),
        escalate: (x) => a.escalate(x),
      },
      input,
    ).catch((err: unknown) => {
      this.log.error(`ticket run ${input.runId} crashed: ${String(err)}`);
    });
    this.running.set(`in-process-${input.runId}`, this.last);
    return `in-process-${input.runId}`;
  }

  async settled(workflowId: string): Promise<void> {
    await this.running.get(workflowId);
    this.running.delete(workflowId);
  }
}
