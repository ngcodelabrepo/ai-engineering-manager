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
