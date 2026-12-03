// Temporal workflows hosted by the API's worker process (src/worker.ts). Deterministic sandbox:
// no I/O here; all side effects are activities.
import type { TicketRunInput } from "../execution/types.js";
import { proxyActivities } from "@temporalio/workflow";
import {
  architectureProcess,
  type ArchitectureActivities,
  type ArchitectureInput,
} from "../architecture/process.js";
import {
  planningProcess,
  type PlanningActivities,
  type PlanningInput,
} from "../planning/process.js";

/** Agent steps: long, and each one already retries inside the agent run. */
const agentSteps = proxyActivities<Pick<ArchitectureActivities, "loadContext" | "runAgent">>({
  startToCloseTimeout: "30 minutes",
  retry: { initialInterval: "10 seconds", backoffCoefficient: 2, maximumAttempts: 3 },
});

/** Database steps: short and idempotent, so retried freely. */
const dbSteps = proxyActivities<
  Pick<ArchitectureActivities, "recordMessage" | "complete" | "fail">
>({
  startToCloseTimeout: "1 minute",
  retry: { initialInterval: "1 second", backoffCoefficient: 2, maximumAttempts: 10 },
});

/** Architecture discussion: proposals -> challenge -> one revision -> consolidation. */
export async function architectureWorkflow(input: ArchitectureInput): Promise<"draft" | "failed"> {
  // proxyActivities returns a Proxy with no own keys, so spreading it yields {}: list each one.
  return architectureProcess(
    {
      loadContext: agentSteps.loadContext,
      runAgent: agentSteps.runAgent,
      recordMessage: dbSteps.recordMessage,
      complete: dbSteps.complete,
      fail: dbSteps.fail,
    },
    input,
  );
}

const plannerSteps = proxyActivities<
  Pick<PlanningActivities, "loadPlanningContext" | "runPlanner">
>({
  startToCloseTimeout: "30 minutes",
  retry: { initialInterval: "10 seconds", backoffCoefficient: 2, maximumAttempts: 3 },
});
const planDbSteps = proxyActivities<Pick<PlanningActivities, "savePlan" | "failPlan">>({
  startToCloseTimeout: "2 minutes",
  retry: { initialInterval: "1 second", backoffCoefficient: 2, maximumAttempts: 10 },
});

/** Planning: Project Manager plans from the locked architecture; the platform validates. */
export async function planningWorkflow(input: PlanningInput): Promise<"ready" | "failed"> {
  return planningProcess(
    {
      loadPlanningContext: plannerSteps.loadPlanningContext,
      runPlanner: plannerSteps.runPlanner,
      savePlan: planDbSteps.savePlan,
      failPlan: planDbSteps.failPlan,
    },
    input,
  );
}

const ticketRunSteps = proxyActivities<{ executeRun(input: TicketRunInput): Promise<string> }>({
  // One sandbox per run: the whole run is one activity, bounded by the run's own timeouts.
  startToCloseTimeout: "80 minutes",
  // Not retried automatically: a run spends money and pushes code; a person starts another.
  retry: { maximumAttempts: 1 },
});

/** A ticket run: agent in a sandbox -> tests -> ai/ branch -> pull request. */
export async function ticketRunWorkflow(input: TicketRunInput): Promise<string> {
  return ticketRunSteps.executeRun(input);
}
