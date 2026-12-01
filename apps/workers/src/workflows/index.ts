// Workflow code runs in Temporal's deterministic sandbox: no I/O, clocks or randomness here.
// Only type-only imports from outside this folder, so the bundle stays self-contained.
import {
  condition,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";
import type { Activities } from "../activities/index.js";

/** Default activity policy for platform workflows: bounded retries with backoff. */
const { performStep } = proxyActivities<Activities>({
  startToCloseTimeout: "1 minute",
  retry: {
    initialInterval: "1 second",
    backoffCoefficient: 2,
    maximumInterval: "30 seconds",
    maximumAttempts: 3,
  },
});

export const proceedSignal = defineSignal("proceed");
export const progressQuery = defineQuery<number>("progress");

export interface SampleWorkflowInput {
  steps: number;
  /** If set, the workflow waits for the `proceed` signal after this step. */
  pauseAfterStep?: number;
}

/**
 * Sample workflow proving the platform's durability model: it runs N activity steps in order,
 * can pause for a signal, and resumes exactly where it stopped after a worker restart.
 */
export async function sampleWorkflow(input: SampleWorkflowInput): Promise<string[]> {
  let completed = 0;
  let proceed = input.pauseAfterStep === undefined;
  setHandler(proceedSignal, () => {
    proceed = true;
  });
  setHandler(progressQuery, () => completed);

  const results: string[] = [];
  for (let step = 1; step <= input.steps; step++) {
    results.push(await performStep(step));
    completed = step;
    if (step === input.pauseAfterStep) {
      await condition(() => proceed);
    }
  }
  return results;
}
