/**
 * Domain vocabulary shared by the API, workers and web app.
 * Values mirror the approved architecture (plan doc, Sections 3, 4 and 7).
 */

export const AUTONOMY_MODES = ["supervised", "semi_autonomous", "autonomous"] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];

export const TICKET_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "blocked",
  "code_completed",
  "testing",
  "review_pending",
  "changes_requested",
  "approved",
  "merged",
  "done",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Model capability tiers 1 (lightweight) to 4 (highest responsibility). */
export type ModelTier = 1 | 2 | 3 | 4;

/** Code-writing agents are capped at Tier 3 so a stronger reviewer always exists. */
export const MAX_IMPLEMENTER_TIER: ModelTier = 3;

/**
 * Approved rule (30 Nov 2026): the reviewer is always one tier above the implementer.
 * Returns the reviewer tier and whether a human must approve the merge
 * (only when the implementation already ran at Tier 4).
 */
export function reviewerTierFor(implementerTier: ModelTier): {
  tier: ModelTier;
  humanApprovalRequired: boolean;
} {
  if (implementerTier >= 4) {
    return { tier: 4, humanApprovalRequired: true };
  }
  return { tier: (implementerTier + 1) as ModelTier, humanApprovalRequired: false };
}
