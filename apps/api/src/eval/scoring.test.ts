import { describe, expect, it } from "vitest";
import {
  buildShortfall,
  compare,
  integrationTestShortfall,
  reviewRates,
  scoreCase,
  scoreReviewCase,
  suiteScore,
} from "./scoring.js";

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

describe("reviewer scoring", () => {
  const f = { reviewed: true, expectDefect: true, flagged: true, located: true };

  it("rewards blocking on the planted defect, half for blocking elsewhere, none for missing it", () => {
    expect(scoreReviewCase(f)).toEqual({ result: "passed", score: 1 });
    expect(scoreReviewCase({ ...f, located: false })).toEqual({ result: "partial", score: 0.5 });
    expect(scoreReviewCase({ ...f, flagged: false, located: false })).toEqual({
      result: "failed",
      score: 0,
    });
  });

  it("rewards letting a clean change through and penalises blocking it", () => {
    const clean = { ...f, expectDefect: false, located: false };
    expect(scoreReviewCase({ ...clean, flagged: false })).toEqual({ result: "passed", score: 1 });
    expect(scoreReviewCase(clean)).toEqual({ result: "failed", score: 0 });
  });

  it("scores a review that never completed 0", () => {
    expect(scoreReviewCase({ ...f, reviewed: false })).toEqual({ result: "failed", score: 0 });
  });

  it("computes recall and the false-positive rate", () => {
    expect(
      reviewRates([
        { expectDefect: true, flagged: true },
        { expectDefect: true, flagged: false },
        { expectDefect: true, flagged: true },
        { expectDefect: false, flagged: true },
        { expectDefect: false, flagged: false },
      ]),
    ).toEqual({ recall: 0.6667, falsePositiveRate: 0.5 });
    expect(reviewRates([])).toEqual({ recall: null, falsePositiveRate: null });
  });
});

describe("cases that need an integration test (MD-4)", () => {
  it("count only with QA's integration tests passing in CI", () => {
    expect(integrationTestShortfall(undefined, [])).toBeNull();
    expect(integrationTestShortfall(true, [{ key: "qa", status: "passed" }])).toBe(
      "The case needs an integration test, and QA wrote none.",
    );
    expect(integrationTestShortfall(true, [{ key: "qa:integration", status: "pending" }])).toBe(
      "The case needs an integration test: it is pending.",
    );
    expect(
      integrationTestShortfall(true, [{ key: "qa:integration", status: "passed" }]),
    ).toBeNull();
  });
});

describe("suites that score builds (MD-6)", () => {
  it("pass a case only when the APK was built", () => {
    expect(buildShortfall(undefined, null)).toBeNull();
    expect(buildShortfall(false, "failed")).toBeNull();
    expect(buildShortfall(true, "passed")).toBeNull();
    expect(buildShortfall(true, "failed")).toBe("The APK did not build.");
    expect(buildShortfall(true, "skipped")).toBe(
      "The APK was not built (the build step was skipped).",
    );
    expect(buildShortfall(true, null)).toBe("The APK was not built.");
  });
});
