import { describe, expect, it } from "vitest";
import { decideAutonomy, validateAutonomySettings, type AutonomyFacts } from "./autonomy.js";

const now = new Date("2026-12-06T12:00:00Z");
const ok: AutonomyFacts = {
  paused: false,
  pauseReason: null,
  gatesReady: true,
  humanApprovalRequired: false,
  waivedComments: 0,
  risk: "low",
  role: "backend_developer",
  model: "anthropic/claude-sonnet-5-5",
  evaluation: { score: 0.85, at: new Date("2026-12-01T12:00:00Z") },
  minEvalScore: 0.8,
  evalMaxAgeDays: 14,
  autoMergesLast24h: 0,
  dailyLimit: 3,
  now,
};

describe("autonomous mode decision (MB-8)", () => {
  it("merges only when every condition holds", () => {
    expect(decideAutonomy(ok)).toEqual({ merge: true });
  });

  it("leaves it to a person, with each reason, otherwise", () => {
    const cases: [Partial<AutonomyFacts>, string][] = [
      [{ paused: true, pauseReason: "incident" }, "autonomous mode is paused (incident)"],
      [{ gatesReady: false }, "not every quality gate passes"],
      [{ humanApprovalRequired: true }, "the reviewer asked for a person to approve"],
      [{ waivedComments: 2 }, "2 review comment(s) were waived by a person"],
      [{ risk: "medium" }, "the change risk is medium"],
      [{ risk: "high" }, "the change risk is high"],
      [{ risk: null }, "the change risk could not be assessed"],
      [
        { evaluation: null },
        "no real-model evaluation score for backend_developer on anthropic/claude-sonnet-5-5",
      ],
      [
        { evaluation: { score: 0.79, at: new Date("2026-12-05T00:00:00Z") } },
        "backend_developer on anthropic/claude-sonnet-5-5 scored 79%, below the project's 80%",
      ],
      [
        { evaluation: { score: 0.9, at: new Date("2026-11-20T00:00:00Z") } },
        "the evaluation of backend_developer on anthropic/claude-sonnet-5-5 is 16 days old (limit 14)",
      ],
      [{ autoMergesLast24h: 3 }, "the daily limit of 3 automatic merge(s) is reached"],
    ];
    for (const [change, reason] of cases) {
      expect(decideAutonomy({ ...ok, ...change }), reason).toEqual({
        merge: false,
        reasons: [reason],
      });
    }
  });

  it("lists every unmet condition at once", () => {
    const v = decideAutonomy({ ...ok, risk: "high", autoMergesLast24h: 5, waivedComments: 1 });
    expect(v).toEqual({
      merge: false,
      reasons: [
        "1 review comment(s) were waived by a person",
        "the change risk is high",
        "the daily limit of 3 automatic merge(s) is reached",
      ],
    });
  });

  it("treats the threshold as inclusive and the age limit as a maximum", () => {
    expect(
      decideAutonomy({ ...ok, evaluation: { score: 0.8, at: new Date("2026-11-22T12:00:00Z") } }),
    ).toEqual({
      merge: true,
    });
  });

  it("validates the owner's settings", () => {
    expect(
      validateAutonomySettings({ dailyLimit: 3, minEvalScore: 0.8, evalMaxAgeDays: 14 }),
    ).toEqual({
      dailyLimit: 3,
      minEvalScore: 0.8,
      evalMaxAgeDays: 14,
    });
    expect(() =>
      validateAutonomySettings({ dailyLimit: 0, minEvalScore: 0.8, evalMaxAgeDays: 14 }),
    ).toThrow("dailyLimit must be a whole number from 1 to 50");
    expect(() =>
      validateAutonomySettings({ dailyLimit: 3, minEvalScore: 0.3, evalMaxAgeDays: 14 }),
    ).toThrow("minEvalScore must be from 0.5 to 1");
    expect(() =>
      validateAutonomySettings({ dailyLimit: 3, minEvalScore: 0.8, evalMaxAgeDays: 400 }),
    ).toThrow("evalMaxAgeDays must be a whole number from 1 to 90");
  });
});
