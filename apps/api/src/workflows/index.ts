// Temporal workflows hosted by the API's worker process (src/worker.ts). Deterministic sandbox:
// no I/O here; all side effects are activities.
import { proxyActivities } from "@temporalio/workflow";
import {
  architectureProcess,
  type ArchitectureActivities,
  type ArchitectureInput,
} from "../architecture/process.js";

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
