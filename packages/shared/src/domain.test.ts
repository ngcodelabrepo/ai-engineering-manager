import { describe, expect, it } from "vitest";
import { MAX_IMPLEMENTER_TIER, reviewerTierFor, type ModelTier } from "./domain.js";

describe("reviewerTierFor", () => {
  it.each<[ModelTier, ModelTier]>([
    [1, 2],
    [2, 3],
    [3, 4],
  ])("implementer tier %i gets reviewer tier %i", (impl, expected) => {
    const result = reviewerTierFor(impl);
    expect(result.tier).toBe(expected);
    expect(result.tier).toBeGreaterThan(impl);
    expect(result.humanApprovalRequired).toBe(false);
  });

  it("requires a human when the implementation ran at Tier 4", () => {
    expect(reviewerTierFor(4)).toEqual({ tier: 4, humanApprovalRequired: true });
  });

  it("caps implementers at Tier 3", () => {
    expect(MAX_IMPLEMENTER_TIER).toBe(3);
  });
});
