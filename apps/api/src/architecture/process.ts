/**
 * The architecture discussion as a deterministic process (plan doc, Section 3: bounded
 * discussion protocol). It only orchestrates; every side effect is an activity. The same
 * function runs inside a Temporal workflow (durable) or, in tests, with direct activities.
 * Workflow-sandbox rule: no Node imports and only type imports here.
 */

export interface ArchitectureInput {
  orgId: string;
  projectId: string;
  versionId: string;
  userId?: string;
}

export interface AgentStepResult {
  runId: string;
  ok: boolean;
  output?: Record<string, unknown>;
  error?: string;
}

export interface ArchitectureActivities {
  /** Project, requirements, tech preferences and the Product Manager's analysis. */
  loadContext(input: ArchitectureInput): Promise<Record<string, unknown>>;
  /** Runs one agent role; `step` makes the call idempotent across workflow retries. */
  runAgent(args: {
    input: ArchitectureInput;
    step: string;
    roleKey: string;
    payload: Record<string, unknown>;
  }): Promise<AgentStepResult>;
  recordMessage(args: {
    versionId: string;
    round: number;
    role: string;
    kind: "proposal" | "objections" | "revision" | "consolidation";
    agentRunId: string;
    body: Record<string, unknown>;
  }): Promise<void>;
  complete(args: {
    input: ArchitectureInput;
    consolidation: Record<string, unknown>;
  }): Promise<void>;
  fail(args: { input: ArchitectureInput; reason: string }): Promise<void>;
}

export const ARCHITECTS = [
  "solution_architect",
  "backend_architect",
  "database_architect",
] as const;

interface Objection {
  id: string;
  to: string;
}

export async function architectureProcess(
  acts: ArchitectureActivities,
  input: ArchitectureInput,
): Promise<"draft" | "failed"> {
  const failIf = async (results: AgentStepResult[], stage: string) => {
    const bad = results.find((r) => !r.ok);
    if (!bad) return false;
    await acts.fail({ input, reason: `${stage}: ${bad.error ?? "agent run failed"}` });
    return true;
  };

  let context: Record<string, unknown>;
  try {
    context = await acts.loadContext(input);
  } catch (err) {
    await acts.fail({ input, reason: `loading the project: ${errorMessage(err)}` });
    return "failed";
  }

  // Round 1: independent proposals, in parallel.
  const proposals = await Promise.all(
    ARCHITECTS.map((roleKey) =>
      acts.runAgent({ input, step: `r1:${roleKey}`, roleKey, payload: { round: 1, ...context } }),
    ),
  );
  if (await failIf(proposals, "proposals")) return "failed";
  for (const [i, roleKey] of ARCHITECTS.entries()) {
    await acts.recordMessage({
      versionId: input.versionId,
      round: 1,
      role: roleKey,
      kind: "proposal",
      agentRunId: proposals[i]!.runId,
      body: proposals[i]!.output!,
    });
  }
  const byRole = Object.fromEntries(ARCHITECTS.map((r, i) => [r, proposals[i]!.output!]));

  // Challenge: the Technical Lead reviews all proposals at once.
  const review = await acts.runAgent({
    input,
    step: "r1:technical_lead_review",
    roleKey: "technical_lead_review",
    payload: { ...context, proposals: byRole },
  });
  if (await failIf([review], "technical lead review")) return "failed";
  await acts.recordMessage({
    versionId: input.versionId,
    round: 1,
    role: "technical_lead_review",
    kind: "objections",
    agentRunId: review.runId,
    body: review.output!,
  });
  const objections = (review.output!.objections ?? []) as Objection[];

  // Round 2: one revision each, answering only the objections addressed to that architect.
  const revisions = await Promise.all(
    ARCHITECTS.map((roleKey) =>
      acts.runAgent({
        input,
        step: `r2:${roleKey}`,
        roleKey,
        payload: {
          round: 2,
          ...context,
          yourProposal: byRole[roleKey],
          objections: objections.filter((o) => o.to === roleKey),
          otherProposals: Object.fromEntries(Object.entries(byRole).filter(([r]) => r !== roleKey)),
        },
      }),
    ),
  );
  if (await failIf(revisions, "revisions")) return "failed";
  for (const [i, roleKey] of ARCHITECTS.entries()) {
    await acts.recordMessage({
      versionId: input.versionId,
      round: 2,
      role: roleKey,
      kind: "revision",
      agentRunId: revisions[i]!.runId,
      body: revisions[i]!.output!,
    });
  }

  // Consolidation: one set of decisions; anything unresolved becomes an open risk. No round 3.
  const consolidation = await acts.runAgent({
    input,
    step: "r2:technical_lead_consolidation",
    roleKey: "technical_lead_consolidation",
    payload: {
      ...context,
      objections,
      revisedProposals: Object.fromEntries(ARCHITECTS.map((r, i) => [r, revisions[i]!.output!])),
    },
  });
  if (await failIf([consolidation], "consolidation")) return "failed";
  await acts.recordMessage({
    versionId: input.versionId,
    round: 2,
    role: "technical_lead_consolidation",
    kind: "consolidation",
    agentRunId: consolidation.runId,
    body: consolidation.output!,
  });
  await acts.complete({ input, consolidation: consolidation.output! });
  return "draft";
}

/** Message of an error, unwrapping Temporal's ActivityFailure (whose cause holds the real error). */
function errorMessage(err: unknown): string {
  const e = err as { message?: string; cause?: { message?: string } } | undefined;
  return e?.cause?.message ?? e?.message ?? String(err);
}
