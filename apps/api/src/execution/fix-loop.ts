/**
 * The fix loop's decisions (spec 10.4), pure so every branch is unit-tested:
 * fix until the gates pass, within an attempt limit, then escalate to a person.
 */

export type NextStep =
  | { action: "done"; reason: string }
  | { action: "fix"; cycle: number; trigger: FixTrigger }
  | { action: "escalate"; reason: string };

export type FixTrigger = "review" | "qa" | "analysis" | "build" | "ci";

export interface LoopFacts {
  runOpen: boolean;
  ready: boolean;
  review: {
    status: "running" | "completed" | "failed";
    outcome: string | null;
    error: string | null;
  } | null;
  /** Unresolved comments of a blocking severity in the latest round. */
  blockingComments: number;
  /** Failed critical CI checks on the PR head. */
  failedChecks: number;
  /** MB-4: the QA agent's tests fail ("failed"), or it could not write them ("error"). */
  qa?: "failed" | "error" | null;
  /** MC-4: required static analysis has findings. */
  analysis?: "failed" | null;
  /** MD-2: a required Android build failed. */
  build?: "failed" | null;
  cyclesDone: number;
  maxCycles: number;
  /** False when real credits are in use and the ticket's budget is spent. */
  budgetLeft: boolean;
}

export function decideNext(f: LoopFacts): NextStep {
  if (!f.runOpen) return { action: "done", reason: "the run has no open pull request" };
  if (f.ready) return { action: "done", reason: "every quality gate passed" };
  if (!f.review || f.review.status === "running")
    return { action: "done", reason: "waiting for the review" };
  if (f.review.status === "failed") {
    return {
      action: "escalate",
      reason: `the review could not be completed (${f.review.error ?? "unknown error"})`,
    };
  }
  if (f.review.outcome === "rejected") {
    return {
      action: "escalate",
      reason: "the reviewer rejected the change: a new implementation is needed",
    };
  }
  if (f.qa === "error") {
    return { action: "escalate", reason: "the QA agent could not write tests for this ticket" };
  }
  // Review findings first (they may also explain failing tests), then QA's tests, then the
  // analyser's findings, then CI.
  const trigger: FixTrigger | null =
    f.blockingComments > 0
      ? "review"
      : f.qa === "failed"
        ? "qa"
        : f.analysis === "failed"
          ? "analysis"
          : f.build === "failed"
            ? "build"
            : f.failedChecks > 0
              ? "ci"
              : null;
  if (!trigger) return { action: "done", reason: "waiting for CI checks to finish" };
  if (f.cyclesDone >= f.maxCycles) {
    return {
      action: "escalate",
      reason:
        f.maxCycles === 0
          ? "automatic fixes are switched off for this project"
          : `the quality gates still fail after ${f.cyclesDone} fix cycle${f.cyclesDone === 1 ? "" : "s"}`,
    };
  }
  if (!f.budgetLeft) return { action: "escalate", reason: "the ticket's model budget is spent" };
  return { action: "fix", cycle: f.cyclesDone + 1, trigger };
}

export interface SummaryInput {
  ticket: { key: string; title: string };
  branch: string;
  prUrl: string | null;
  reason: string;
  openComments: { severity: string; path: string; line: number; body: string }[];
  failedChecks: { name: string; summary: string }[];
  cycles: {
    cycle: number;
    trigger: string;
    status: string;
    headShaAfter: string | null;
    testExitCode: number | null;
    error: string | null;
    reviewOutcome: string | null;
  }[];
}

/** What a person needs to pick the ticket up: why it stopped, what is open, what was tried. */
export function escalationSummary(s: SummaryInput): string {
  const where = (c: { path: string; line: number }) =>
    c.path ? ` \`${c.path}${c.line ? `:${c.line}` : ""}\`` : "";
  const open = [
    ...s.openComments.slice(0, 10).map((c) => `- **${c.severity}**${where(c)}: ${oneLine(c.body)}`),
    ...(s.openComments.length > 10 ? [`- …and ${s.openComments.length - 10} more comments`] : []),
    ...s.failedChecks.map((c) => `- **CI** ${c.name}: ${c.summary}`),
  ];
  const tried = s.cycles.map((c) => {
    const result =
      c.status === "pushed"
        ? `pushed ${c.headShaAfter?.slice(0, 7) ?? ""}, tests passed${c.reviewOutcome ? `; review: ${c.reviewOutcome.replaceAll("_", " ")}` : ""}`
        : `failed: ${oneLine(c.error ?? "unknown")}`;
    return `${c.cycle}. Fixing ${TRIGGER_LABEL[c.trigger] ?? "review findings"}: ${result}`;
  });
  return [
    `**${s.ticket.key}: ${s.ticket.title}** needs a person: ${s.reason}.`,
    "",
    "Still open:",
    ...(open.length ? open : ["- Nothing specific recorded; see the review and gates."]),
    "",
    "Fix cycles:",
    ...(tried.length ? tried : ["- None ran."]),
    "",
    `Branch \`${s.branch}\`${s.prUrl ? ` · ${s.prUrl}` : ""}`,
    "",
    "Next: fix it on the branch and request another review, waive findings that are acceptable (approvers, with a reason), or unblock the ticket and start a new run.",
  ].join("\n");
}

const TRIGGER_LABEL: Record<string, string> = {
  review: "review findings",
  qa: "failing QA tests",
  analysis: "static analysis findings",
  build: "a failing Android build",
  ci: "CI failures",
};

function oneLine(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 300 ? `${t.slice(0, 297)}...` : t;
}
