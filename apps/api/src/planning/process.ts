/**
 * Planning as a deterministic process (spec Part 8.1): the Project Manager plans from the
 * locked architecture, the platform validates the dependency graph, and a plan with problems
 * goes back once with the exact errors. Runs inside a Temporal workflow or, in tests, directly.
 * Workflow-sandbox rule: no Node imports; dag.js is pure.
 */
import { validatePlan, type DraftPlan } from "./dag.js";

export interface PlanningInput {
  orgId: string;
  projectId: string;
  planId: string;
  userId?: string;
}

export interface PlannerResult {
  runId: string;
  ok: boolean;
  output?: Record<string, unknown>;
  error?: string;
}

export interface PlanningActivities {
  /** Project, requirements, user stories and the locked architecture. */
  loadPlanningContext(input: PlanningInput): Promise<Record<string, unknown>>;
  /** One planner run; `step` makes it idempotent across workflow retries. */
  runPlanner(args: {
    input: PlanningInput;
    step: string;
    payload: Record<string, unknown>;
  }): Promise<PlannerResult>;
  /** Saves a validated plan (validates again; no-op if already saved). */
  savePlan(args: { input: PlanningInput; plan: DraftPlan }): Promise<void>;
  failPlan(args: { input: PlanningInput; reason: string }): Promise<void>;
}

/** Planner attempts: the first plan plus one correction with the validation errors. */
export const PLANNER_ATTEMPTS = 2;

export async function planningProcess(
  acts: PlanningActivities,
  input: PlanningInput,
): Promise<"ready" | "failed"> {
  let context: Record<string, unknown>;
  try {
    context = await acts.loadPlanningContext(input);
  } catch (err) {
    await acts.failPlan({ input, reason: `loading the project: ${errorMessage(err)}` });
    return "failed";
  }

  let previous: { plan: Record<string, unknown>; errors: string[] } | undefined;
  for (let attempt = 1; attempt <= PLANNER_ATTEMPTS; attempt++) {
    const run = await acts.runPlanner({
      input,
      step: `plan:${attempt}`,
      payload: previous
        ? {
            ...context,
            previousPlan: previous.plan,
            validationErrors: previous.errors,
            instruction: "Your previous plan failed validation. Return a corrected full plan.",
          }
        : context,
    });
    if (!run.ok) {
      await acts.failPlan({ input, reason: `planner: ${run.error ?? "agent run failed"}` });
      return "failed";
    }
    const plan = run.output as unknown as DraftPlan;
    const errors = validatePlan(plan);
    if (errors.length === 0) {
      await acts.savePlan({ input, plan });
      return "ready";
    }
    previous = { plan: run.output!, errors };
  }
  await acts.failPlan({
    input,
    reason: `the plan failed validation: ${previous!.errors.slice(0, 5).join("; ")}`,
  });
  return "failed";
}

function errorMessage(err: unknown): string {
  const e = err as { message?: string; cause?: { message?: string } } | undefined;
  return e?.cause?.message ?? e?.message ?? String(err);
}
