import { describe, expect, it } from "vitest";
import { AllocationError, boostEffort, decideTier, type AllocationInput } from "./rules.js";

const tier = (input: AllocationInput) => decideTier(input).tier;

describe("decideTier: spec Part 7.5 responsibility table", () => {
  it.each<[string, AllocationInput, number]>([
    ["ticket formatting -> lightweight", { responsibility: "ticket_formatting" }, 1],
    ["simple bug fix -> standard", { responsibility: "simple_bug_fix" }, 2],
    [
      "feature, low complexity -> standard",
      { responsibility: "feature_implementation", complexity: "low" },
      2,
    ],
    [
      "feature, high complexity -> advanced",
      { responsibility: "feature_implementation", complexity: "high" },
      3,
    ],
    ["complex debugging -> advanced", { responsibility: "complex_debugging" }, 3],
    [
      "database architecture, medium -> advanced or highest",
      { responsibility: "database_architecture" },
      4,
    ],
    [
      "database architecture, low -> advanced",
      { responsibility: "database_architecture", complexity: "low" },
      3,
    ],
    ["solution architecture -> highest", { responsibility: "solution_architecture" }, 4],
    ["backend architecture, medium -> highest", { responsibility: "backend_architecture" }, 4],
    ["security architecture -> highest", { responsibility: "security_architecture" }, 4],
    [
      "production incident analysis -> highest",
      { responsibility: "production_incident_analysis" },
      4,
    ],
    [
      "critical code review -> highest",
      { responsibility: "code_review", implementerTier: 2, criticalPath: true },
      4,
    ],
  ])("%s", (_label, input, expected) => {
    expect(tier(input)).toBe(expected);
  });
});

describe("reviewer is always above the implementer (approved rule)", () => {
  it.each([
    [1, 2],
    [2, 3],
    [3, 4],
  ] as const)("implementer tier %i -> reviewer tier %i", (impl, expected) => {
    const d = decideTier({
      responsibility: "code_review",
      complexity: "low",
      implementerTier: impl,
    });
    expect(d.tier).toBe(expected);
    expect(d.tier).toBeGreaterThan(impl);
    expect(d.humanApprovalRequired).toBe(false);
  });

  it("requires a human when the implementer already ran at tier 4", () => {
    const d = decideTier({ responsibility: "code_review", implementerTier: 4 });
    expect(d).toMatchObject({ tier: 4, humanApprovalRequired: true });
  });

  it("rejects a review without the implementer's tier", () => {
    expect(() => decideTier({ responsibility: "code_review" })).toThrow(AllocationError);
  });
});

describe("floors, caps and escalation", () => {
  it("raises security-sensitive work to at least tier 3", () => {
    const d = decideTier({ responsibility: "simple_bug_fix", securitySensitive: true });
    expect(d.tier).toBe(3);
    expect(d.reasons.join(" ")).toMatch(/security-sensitive/);
  });

  it("steps effort first, then tier, one step per retry", () => {
    const at = (attempt: number) => decideTier({ responsibility: "simple_bug_fix", attempt });
    expect(at(1)).toMatchObject({ tier: 2, effortBoost: 0 });
    expect(at(2)).toMatchObject({ tier: 2, effortBoost: 1 });
    expect(at(3)).toMatchObject({ tier: 3, effortBoost: 1 });
    expect(at(4)).toMatchObject({ tier: 3, effortBoost: 2 });
  });

  it("flags implementation escalated past tier 3 for human approval", () => {
    const d = decideTier({
      responsibility: "feature_implementation",
      complexity: "high",
      attempt: 3,
    });
    expect(d).toMatchObject({ tier: 4, humanApprovalRequired: true });
  });

  it("never exceeds tier 4", () => {
    expect(tier({ responsibility: "solution_architecture", attempt: 9 })).toBe(4);
  });

  it("explains every decision", () => {
    const d = decideTier({ responsibility: "feature_implementation", complexity: "high" });
    expect(d.reasons.length).toBeGreaterThan(0);
  });

  it("caps effort boosts at max", () => {
    expect(boostEffort("medium", 1)).toBe("high");
    expect(boostEffort("high", 5)).toBe("max");
    expect(boostEffort("low", 0)).toBe("low");
  });
});
