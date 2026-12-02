import { MAX_IMPLEMENTER_TIER, reviewerTierFor, type ModelTier } from "@aiem/shared";

/**
 * Allocation rules (spec Part 7, plan doc Section 4). Pure and deterministic: the same input
 * always gives the same tier, effort and reasons, so every decision can be explained later.
 */

export type Effort = "low" | "medium" | "high" | "max";
const EFFORT_ORDER: readonly Effort[] = ["low", "medium", "high", "max"];

export type Complexity = "low" | "medium" | "high";

/**
 * Responsibilities from spec Part 7.5, plus the roles Milestone A needs.
 * `implementer` marks code-writing work, capped at Tier 3 so a stronger reviewer exists.
 */
export const RESPONSIBILITIES = {
  ticket_formatting: { min: 1, max: 1, implementer: false },
  summarization: { min: 1, max: 1, implementer: false },
  routine_documentation: { min: 1, max: 2, implementer: false },
  simple_bug_fix: { min: 2, max: 2, implementer: true },
  unit_test_generation: { min: 2, max: 2, implementer: true },
  feature_implementation: { min: 2, max: 3, implementer: true },
  complex_debugging: { min: 3, max: 3, implementer: true },
  performance_optimization: { min: 3, max: 3, implementer: true },
  requirements_analysis: { min: 3, max: 3, implementer: false },
  project_planning: { min: 3, max: 3, implementer: false },
  database_architecture: { min: 3, max: 4, implementer: false },
  backend_architecture: { min: 3, max: 4, implementer: false },
  solution_architecture: { min: 4, max: 4, implementer: false },
  security_architecture: { min: 4, max: 4, implementer: false },
  technical_lead_consolidation: { min: 4, max: 4, implementer: false },
  production_incident_analysis: { min: 4, max: 4, implementer: false },
  release_recommendation: { min: 4, max: 4, implementer: false },
  code_review: { min: 2, max: 4, implementer: false },
} as const satisfies Record<string, { min: ModelTier; max: ModelTier; implementer: boolean }>;

export type Responsibility = keyof typeof RESPONSIBILITIES;

export interface AllocationInput {
  responsibility: Responsibility;
  /** Picks a tier within the responsibility's range: low = min, high = max. */
  complexity?: Complexity;
  /** Touches auth, payments, secrets or personal data: at least Tier 3. */
  securitySensitive?: boolean;
  /** Critical path (auth, payments, migrations, infrastructure): reviews run at Tier 4. */
  criticalPath?: boolean;
  /** Required for code_review: the tier the reviewed code was written at. */
  implementerTier?: ModelTier;
  /** 1 for the first try; each retry steps effort up, then tier (spec Part 7.6). */
  attempt?: number;
}

export interface TierDecision {
  tier: ModelTier;
  /** Effort above the tier policy's level, from retries (0 = use the policy's effort). */
  effortBoost: number;
  /** A person must approve the result (implementation escalated past Tier 3). */
  humanApprovalRequired: boolean;
  reasons: string[];
}

export class AllocationError extends Error {}

const clamp = (t: number): ModelTier => Math.min(4, Math.max(1, t)) as ModelTier;

export function decideTier(input: AllocationInput): TierDecision {
  const rule = RESPONSIBILITIES[input.responsibility];
  if (!rule) throw new AllocationError(`unknown responsibility ${String(input.responsibility)}`);
  const reasons: string[] = [];
  let humanApprovalRequired = false;

  // 1. Base tier from the responsibility and its complexity.
  const complexity = input.complexity ?? "medium";
  let tier: number =
    complexity === "low"
      ? rule.min
      : complexity === "high"
        ? rule.max
        : Math.ceil((rule.min + rule.max) / 2);
  reasons.push(
    `${input.responsibility} (${complexity} complexity): tier ${tier} of ${rule.min}-${rule.max}`,
  );

  // 2. Floors.
  if (input.securitySensitive && tier < 3) {
    tier = 3;
    reasons.push("security-sensitive: raised to tier 3");
  }

  // 3. Reviews: always strictly above the implementer (approved rule, 30 Nov 2026).
  if (input.responsibility === "code_review") {
    if (!input.implementerTier) throw new AllocationError("code_review needs implementerTier");
    const review = reviewerTierFor(input.implementerTier);
    if (review.tier > tier) {
      tier = review.tier;
      reasons.push(`reviewer above implementer (tier ${input.implementerTier}): tier ${tier}`);
    }
    if (input.criticalPath && tier < 4) {
      tier = 4;
      reasons.push("critical path: review at tier 4");
    }
    if (review.humanApprovalRequired) {
      humanApprovalRequired = true;
      reasons.push(
        "implementer ran at tier 4, no stronger reviewer exists: human approval required",
      );
    }
  }

  // 4. Retries: odd retries raise effort, even retries raise the tier (one step at a time).
  const retries = Math.max(0, (input.attempt ?? 1) - 1);
  const tierSteps = Math.floor(retries / 2);
  const effortBoost = retries - tierSteps;
  if (tierSteps > 0) {
    tier = clamp(tier + tierSteps);
    reasons.push(`retry ${retries}: tier +${tierSteps}`);
  }
  if (effortBoost > 0) reasons.push(`retry ${retries}: effort +${effortBoost}`);

  // 5. Implementers stay at or below Tier 3; going past it requires a person to approve.
  if (rule.implementer && tier > MAX_IMPLEMENTER_TIER) {
    humanApprovalRequired = true;
    reasons.push(
      `implementation escalated past tier ${MAX_IMPLEMENTER_TIER}: tier ${tier}, human approval required`,
    );
  }

  return { tier: clamp(tier), effortBoost, humanApprovalRequired, reasons };
}

/** Applies retry boosts to a tier policy's effort, capped at "max". */
export function boostEffort(base: Effort, boost: number): Effort {
  const i = Math.min(EFFORT_ORDER.length - 1, EFFORT_ORDER.indexOf(base) + Math.max(0, boost));
  return EFFORT_ORDER[i]!;
}
