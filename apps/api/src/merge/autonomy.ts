import type { RiskLevel } from "../review/risk.js";

/**
 * Autonomous mode (MB-8): may the platform approve this merge itself? Every condition must hold;
 * otherwise a person decides, and the reasons are shown to them. The merge itself still goes
 * through MA-13 (gates re-checked, exact commit, GitHub's branch protection).
 */
export interface AutonomyFacts {
  paused: boolean;
  pauseReason: string | null;
  /** Every quality gate passes on the current commit. */
  gatesReady: boolean;
  /** The reviewer asked for a person (e.g. it saw something it could not judge). */
  humanApprovalRequired: boolean;
  /** Review comments waived by a person on this run: a waiver is a human judgement. */
  waivedComments: number;
  /** Change risk at the current commit (MB-7); null when it could not be assessed. */
  risk: RiskLevel | null;
  /** The implementer's role and model, and their latest real-model evaluation score. */
  role: string;
  model: string;
  evaluation: { score: number; at: Date } | null;
  minEvalScore: number;
  evalMaxAgeDays: number;
  /** Automatic merges in the last 24 hours (including ones under way). */
  autoMergesLast24h: number;
  dailyLimit: number;
  now: Date;
}

export type AutonomyVerdict = { merge: true } | { merge: false; reasons: string[] };

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function decideAutonomy(f: AutonomyFacts): AutonomyVerdict {
  const reasons: string[] = [];
  if (f.paused)
    reasons.push(`autonomous mode is paused${f.pauseReason ? ` (${f.pauseReason})` : ""}`);
  if (!f.gatesReady) reasons.push("not every quality gate passes");
  if (f.humanApprovalRequired) reasons.push("the reviewer asked for a person to approve");
  if (f.waivedComments > 0)
    reasons.push(`${f.waivedComments} review comment(s) were waived by a person`);
  if (f.risk === null) reasons.push("the change risk could not be assessed");
  else if (f.risk !== "low") reasons.push(`the change risk is ${f.risk}`);
  if (!f.evaluation) {
    reasons.push(`no real-model evaluation score for ${f.role} on ${f.model}`);
  } else {
    const ageDays = (f.now.getTime() - f.evaluation.at.getTime()) / 86_400_000;
    if (ageDays > f.evalMaxAgeDays) {
      reasons.push(
        `the evaluation of ${f.role} on ${f.model} is ${Math.floor(ageDays)} days old (limit ${f.evalMaxAgeDays})`,
      );
    }
    if (f.evaluation.score < f.minEvalScore) {
      reasons.push(
        `${f.role} on ${f.model} scored ${pct(f.evaluation.score)}, below the project's ${pct(f.minEvalScore)}`,
      );
    }
  }
  if (f.autoMergesLast24h >= f.dailyLimit) {
    reasons.push(`the daily limit of ${f.dailyLimit} automatic merge(s) is reached`);
  }
  return reasons.length ? { merge: false, reasons } : { merge: true };
}

export interface AutonomySettings {
  dailyLimit: number;
  minEvalScore: number;
  evalMaxAgeDays: number;
}

/** Checks the owner's settings; throws a message naming the problem. */
export function validateAutonomySettings(
  input: Partial<Record<keyof AutonomySettings, unknown>>,
): AutonomySettings {
  const int = (v: unknown, name: string, min: number, max: number) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}`);
    }
    return v;
  };
  const score = input.minEvalScore;
  if (typeof score !== "number" || !(score >= 0.5 && score <= 1)) {
    throw new Error("minEvalScore must be from 0.5 to 1");
  }
  return {
    dailyLimit: int(input.dailyLimit, "dailyLimit", 1, 50),
    minEvalScore: score,
    evalMaxAgeDays: int(input.evalMaxAgeDays, "evalMaxAgeDays", 1, 90),
  };
}
