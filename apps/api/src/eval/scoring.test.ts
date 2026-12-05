import { describe, expect, it } from "vitest";
import { compare, scoreCase, suiteScore } from "./scoring.js";

describe("evaluation scoring", () => {
  const base = { prOpened: true, gatesPassed: true, escalated: false, fixCycles: 0 };

  it("scores a clean pass 1, less for each fix cycle, never below 0.5", () => {
    expect(scoreCase(base)).toEqual({ result: "passed", score: 1 });
    expect(scoreCase({ ...base, fixCycles: 1 }).score).toBe(0.85);
    expect(scoreCase({ ...base, fixCycles: 2 }).score).toBe(0.7);
    expect(scoreCase({ ...base, fixCycles: 9 }).score).toBe(0.5);
  });

  it("scores a pull request that never passed, or escalated, as partial", () => {
    expect(scoreCase({ ...base, gatesPassed: false })).toEqual({ result: "partial", score: 0.25 });
    expect(scoreCase({ ...base, escalated: true })).toEqual({ result: "partial", score: 0.25 });
  });

  it("scores no pull request 0", () => {
    expect(scoreCase({ ...base, prOpened: false, gatesPassed: false })).toEqual({
      result: "failed",
      score: 0,
    });
  });

  it("averages case scores", () => {
    expect(suiteScore([])).toBe(0);
    expect(suiteScore([1, 0.25, 0])).toBeCloseTo(0.4167, 4);
  });

  it("alerts only on a drop of more than 10% of the baseline", () => {
    expect(compare(0.8, null)).toEqual({ changePct: null, regression: false });
    expect(compare(0.5, 0)).toEqual({ changePct: null, regression: false });
    expect(compare(0.72, 0.8)).toEqual({ changePct: -10, regression: false });
    expect(compare(0.71, 0.8)).toEqual({ changePct: -11.3, regression: true });
    expect(compare(0.9, 0.8)).toEqual({ changePct: 12.5, regression: false });
    expect(compare(0, 1)).toEqual({ changePct: -100, regression: true });
  });
});
