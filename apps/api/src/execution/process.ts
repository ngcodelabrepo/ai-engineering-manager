/**
 * A ticket run end to end, as a deterministic process: implement, then fix until the gates pass
 * or the loop escalates. Runs inside a Temporal workflow or, in tests, directly.
 * Workflow-sandbox rule: no Node imports here.
 */
import type { NextStep } from "./fix-loop.js";
import type { TicketRunInput } from "./types.js";

export interface TicketRunActivities {
  executeRun(input: TicketRunInput): Promise<string>;
  nextStep(input: TicketRunInput): Promise<NextStep>;
  fixCycle(args: {
    input: TicketRunInput;
    cycle: number;
    trigger: "review" | "qa" | "analysis" | "build" | "ci";
  }): Promise<string>;
  escalate(args: { input: TicketRunInput; reason: string }): Promise<void>;
}

/** Hard ceiling on loop iterations, whatever the policy says. */
export const MAX_LOOP_STEPS = 12;

export async function ticketRunProcess(
  acts: TicketRunActivities,
  input: TicketRunInput,
): Promise<string> {
  const status = await acts.executeRun(input);
  if (status !== "pr_opened") return status;
  for (let i = 0; i < MAX_LOOP_STEPS; i++) {
    const next = await acts.nextStep(input);
    if (next.action === "done") return "pr_opened";
    if (next.action === "escalate") {
      await acts.escalate({ input, reason: next.reason });
      return "escalated";
    }
    await acts.fixCycle({ input, cycle: next.cycle, trigger: next.trigger });
  }
  await acts.escalate({ input, reason: "the fix loop did not settle" });
  return "escalated";
}
