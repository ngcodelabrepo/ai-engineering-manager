/**
 * Scoring (MA-14). A case scores 1 when the agent's pull request passed every quality gate
 * without help, less for each fix cycle it needed, 0.25 when it opened a pull request that
 * never passed (or escalated), and 0 when it produced no pull request.
 */
export type CaseResult = "passed" | "partial" | "failed";

export interface CaseFacts {
  prOpened: boolean;
  gatesPassed: boolean;
  escalated: boolean;
  fixCycles: number;
}

/**
 * MD-4: why a case that needs an integration test does not count as passing its gates, or null
 * when it does (or does not need one). QA's integration tests are the qa:integration gate.
 */
export function integrationTestShortfall(
  needsIntegrationTest: boolean | undefined,
  gates: { key: string; status: string }[],
): string | null {
  if (!needsIntegrationTest) return null;
  const gate = gates.find((g) => g.key === "qa:integration");
  if (!gate) return "The case needs an integration test, and QA wrote none.";
  if (gate.status !== "passed") return `The case needs an integration test: it is ${gate.status}.`;
  return null;
}

/**
 * MD-6: why a case of a suite that scores builds does not pass, or null when the APK was built
 * (or the suite does not score builds). The build runs after the tests (MD-2).
 */
export function buildShortfall(
  scoresBuilds: boolean | undefined,
  buildStatus: string | null,
): string | null {
  if (!scoresBuilds) return null;
  if (buildStatus === "passed") return null;
  if (buildStatus === "failed") return "The APK did not build.";
  if (buildStatus === "skipped") return "The APK was not built (the build step was skipped).";
  return "The APK was not built.";
}

export const FIX_CYCLE_PENALTY = 0.15;
export const MIN_PASSED_SCORE = 0.5;
export const PARTIAL_SCORE = 0.25;
/** A drop of more than this fraction of the baseline score raises a regression alert. */
export const REGRESSION_THRESHOLD = 0.1;

export function scoreCase(f: CaseFacts): { result: CaseResult; score: number } {
  if (f.prOpened && f.gatesPassed && !f.escalated) {
    const score = Math.max(MIN_PASSED_SCORE, 1 - FIX_CYCLE_PENALTY * f.fixCycles);
    return { result: "passed", score: round(score) };
  }
  if (f.prOpened) return { result: "partial", score: PARTIAL_SCORE };
  return { result: "failed", score: 0 };
}

/** Mean of the case scores, 0..1. */
export function suiteScore(scores: number[]): number {
  if (scores.length === 0) return 0;
  return round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

/**
 * Relative change against the baseline (the previous completed score for the same suite, role,
 * model and mode). A regression is a drop of MORE than 10% of the baseline: 0.80 -> 0.72 is
 * exactly 10% and does not alert; 0.80 -> 0.71 does.
 */
export function compare(
  score: number,
  baseline: number | null,
): { changePct: number | null; regression: boolean } {
  if (baseline === null) return { changePct: null, regression: false };
  if (baseline === 0) return { changePct: null, regression: false };
  const change = (score - baseline) / baseline;
  return {
    changePct: round(change * 100, 1),
    regression: -change > REGRESSION_THRESHOLD + 1e-9,
  };
}

function round(n: number, digits = 4) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/**
 * Reviewer cases (MB-3). A planted defect scores 1 when a blocking comment points at the
 * defective file, 0.5 when the reviewer blocked but elsewhere, 0 when it let the change through.
 * A clean change scores 1 when nothing blocks it and 0 when the reviewer blocked it anyway.
 * A review that never completed scores 0 (and is no model's fault: see finish()).
 */
export interface ReviewFacts {
  reviewed: boolean;
  expectDefect: boolean;
  flagged: boolean;
  located: boolean;
}

export function scoreReviewCase(f: ReviewFacts): { result: CaseResult; score: number } {
  if (!f.reviewed) return { result: "failed", score: 0 };
  if (f.expectDefect) {
    if (f.flagged && f.located) return { result: "passed", score: 1 };
    if (f.flagged) return { result: "partial", score: 0.5 };
    return { result: "failed", score: 0 };
  }
  return f.flagged ? { result: "failed", score: 0 } : { result: "passed", score: 1 };
}

/** Recall: planted defects blocked on. False-positive rate: clean changes blocked. */
export function reviewRates(cases: { expectDefect: boolean; flagged: boolean }[]) {
  const defects = cases.filter((c) => c.expectDefect);
  const clean = cases.filter((c) => !c.expectDefect);
  return {
    recall: defects.length ? round(defects.filter((c) => c.flagged).length / defects.length) : null,
    falsePositiveRate: clean.length
      ? round(clean.filter((c) => c.flagged).length / clean.length)
      : null,
  };
}
