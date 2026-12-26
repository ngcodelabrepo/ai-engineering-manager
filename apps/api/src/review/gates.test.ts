import { describe, expect, it } from "vitest";
import {
  analysisGate,
  buildGate,
  qaGate,
  qaIntegrationGate,
  ciGates,
  commentableLines,
  DEFAULT_POLICY,
  diffForReview,
  normaliseOutcome,
  normalisePolicy,
  readiness,
  reviewGate,
  testsGate,
  type ReviewFacts,
} from "./gates.js";

const done = (o: Partial<ReviewFacts> = {}): ReviewFacts => ({
  status: "completed",
  outcome: "approved",
  round: 1,
  unresolved: [],
  humanApprovalRequired: false,
  ...o,
});

describe("CI checks a workflow declares (MD-3)", () => {
  const check = (name: string, conclusion: string | null, status = "completed") => ({
    name,
    status,
    conclusion,
    detailsUrl: null,
    app: "github-actions",
  });

  it("waits for a declared check that has not reported, so it can't pass by its absence", () => {
    const expected = ["Analyze and test", "Android integration tests"];
    const gates = ciGates([check("Analyze and test", "success")], DEFAULT_POLICY, expected);
    expect(gates.map((g) => [g.key, g.status])).toEqual([
      ["ci:Analyze and test", "passed"],
      ["ci:Android integration tests", "pending"],
    ]);
    expect(readiness([testsGate(0, "flutter test"), ...gates]).ready).toBe(false);
    const all = ciGates(
      [check("Analyze and test", "success"), check("Android integration tests", "success")],
      DEFAULT_POLICY,
      expected,
    );
    expect(all).toHaveLength(2);
    expect(all.every((g) => g.status === "passed")).toBe(true);
  });

  it("does not wait for an ignored check", () => {
    const gates = ciGates(
      [],
      { ...DEFAULT_POLICY, ignoredChecks: ["iOS build (no code signing)"] },
      ["iOS build (no code signing)"],
    );
    expect(gates).toEqual([]);
  });
});

describe("QA integration tests (MD-4)", () => {
  const ANDROID = "Android integration tests";
  const run = { qaFiles: ["test/cart_test.dart", "integration_test/checkout_test.dart"] };
  const check = (status: string, conclusion: string | null) => ({
    name: ANDROID,
    status,
    conclusion,
    detailsUrl: "https://github.com/a/b/actions/runs/1",
    app: "github-actions",
  });

  it("is absent when QA wrote no integration tests, or QA is off", () => {
    expect(
      qaIntegrationGate({ qaFiles: ["test/a_test.dart"] }, [], DEFAULT_POLICY, ANDROID),
    ).toBeNull();
    expect(qaIntegrationGate(run, [], { ...DEFAULT_POLICY, qa: "off" }, ANDROID)).toBeNull();
  });

  it("takes its result from the emulator check, and blocks until it passes", () => {
    const at = (checks: Parameters<typeof qaIntegrationGate>[1]) =>
      qaIntegrationGate(run, checks, DEFAULT_POLICY, ANDROID)!;
    expect(at([])).toMatchObject({ key: "qa:integration", status: "pending", critical: true });
    expect(at(null).status).toBe("pending");
    expect(at({ error: "GitHub 500" }).status).toBe("pending");
    expect(at([check("in_progress", null)]).status).toBe("pending");
    expect(at([check("completed", "failure")])).toMatchObject({
      status: "failed",
      source: "github_checks",
      detailsUrl: "https://github.com/a/b/actions/runs/1",
    });
    // A skipped emulator job means the tests did not run: not a pass.
    expect(at([check("completed", "skipped")]).status).toBe("failed");
    const passed = at([check("completed", "success")]);
    expect(passed).toMatchObject({
      status: "passed",
      summary: "1 integration test file(s) pass on the emulator",
    });
    expect(readiness([testsGate(0, "flutter test"), at([])]).ready).toBe(false);
    expect(readiness([testsGate(0, "flutter test"), passed]).ready).toBe(true);
  });
});

describe("merge policy", () => {
  it("an unresolved blocker comment prevents merge", () => {
    const gates = [
      testsGate(0, "npm test"),
      reviewGate(done({ outcome: "changes_requested", unresolved: ["blocker"] }), DEFAULT_POLICY),
    ];
    const r = readiness(gates);
    expect(r).toMatchObject({ ready: false, state: "failure" });
    expect(r.blockers[0]).toMatch(/Independent code review: Unresolved: 1 blocker/);
  });

  it("is ready once blocking comments are resolved and every critical gate passed", () => {
    const gates = [
      testsGate(0, "npm test"),
      ...ciGates(
        [
          {
            name: "build",
            status: "completed",
            conclusion: "success",
            detailsUrl: null,
            app: null,
          },
        ],
        DEFAULT_POLICY,
      ),
      reviewGate(done({ outcome: "changes_requested", unresolved: ["minor"] }), DEFAULT_POLICY),
    ];
    expect(readiness(gates)).toEqual({ ready: true, state: "success", blockers: [] });
  });

  it("waits for pending gates and fails on failed ones", () => {
    const pendingCi = ciGates(
      [{ name: "e2e", status: "in_progress", conclusion: null, detailsUrl: null, app: null }],
      DEFAULT_POLICY,
    );
    expect(
      readiness([testsGate(0, "t"), ...pendingCi, reviewGate(done(), DEFAULT_POLICY)]),
    ).toMatchObject({
      ready: false,
      state: "pending",
    });
    const failedCi = ciGates(
      [{ name: "lint", status: "completed", conclusion: "failure", detailsUrl: null, app: null }],
      DEFAULT_POLICY,
    );
    expect(
      readiness([testsGate(0, "t"), ...failedCi, reviewGate(done(), DEFAULT_POLICY)]).state,
    ).toBe("failure");
    expect(readiness([testsGate(1, "t"), reviewGate(done(), DEFAULT_POLICY)]).ready).toBe(false);
    expect(readiness([testsGate(0, "t"), reviewGate(null, DEFAULT_POLICY)]).state).toBe("pending");
    expect(
      readiness([testsGate(0, "t"), reviewGate(done({ status: "failed" }), DEFAULT_POLICY)]).ready,
    ).toBe(false);
    expect(
      readiness([testsGate(0, "t"), reviewGate(done({ outcome: "rejected" }), DEFAULT_POLICY)])
        .ready,
    ).toBe(false);
  });

  it("lets a project make CI advisory or ignore a check, but never drop the floors", () => {
    const policy = normalisePolicy({
      blockingSeverities: ["minor"],
      ciChecks: "advisory",
      ignoredChecks: ["flaky", " flaky "],
    });
    expect(policy).toEqual({
      blockingSeverities: ["blocker", "minor"],
      ciChecks: "advisory",
      ignoredChecks: ["flaky"],
      maxFixCycles: 3,
      qa: "required",
      analysis: "advisory",
      build: "advisory",
    });
    expect(normalisePolicy({ maxFixCycles: 99 }).maxFixCycles).toBe(10);
    expect(normalisePolicy({ maxFixCycles: -1 }).maxFixCycles).toBe(0);
    const ci = ciGates(
      [
        { name: "flaky", status: "completed", conclusion: "failure", detailsUrl: null, app: null },
        { name: "lint", status: "completed", conclusion: "failure", detailsUrl: null, app: null },
      ],
      policy,
    );
    expect(ci.map((g) => [g.key, g.critical])).toEqual([["ci:lint", false]]);
    expect(readiness([testsGate(0, "t"), ...ci, reviewGate(done(), policy)]).ready).toBe(true);
    // A blocker blocks even if a project asked for only "minor".
    expect(reviewGate(done({ unresolved: ["blocker"] }), policy).status).toBe("failed");
    // Unreadable checks wait instead of passing silently.
    expect(ciGates({ error: "403" }, DEFAULT_POLICY)[0]).toMatchObject({
      status: "pending",
      critical: true,
    });
  });
});

describe("review outcome normalisation", () => {
  const blocking = DEFAULT_POLICY.blockingSeverities;
  it("never approves with blocking findings, and needs a finding to request changes", () => {
    expect(normaliseOutcome("approved", ["blocker"], blocking)).toBe("changes_requested");
    expect(normaliseOutcome("approved_with_suggestions", ["major", "minor"], blocking)).toBe(
      "changes_requested",
    );
    expect(normaliseOutcome("changes_requested", ["minor"], blocking)).toBe(
      "approved_with_suggestions",
    );
    expect(normaliseOutcome("changes_requested", [], blocking)).toBe("approved");
    expect(normaliseOutcome("rejected", [], blocking)).toBe("rejected");
  });
});

describe("diff helpers", () => {
  it("caps the diff and finds commentable lines", () => {
    const files = [
      {
        path: "a.js",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1,2 +1,2 @@\n line1\n-old\n+new",
      },
      { path: "big.js", status: "added", additions: 9, deletions: 0, patch: "x".repeat(500) },
    ];
    const d = diffForReview(files, 200);
    expect(d.truncated).toBe(true);
    expect(d.text).toContain("--- a.js (modified, +1 -1)");
    expect(d.text).toContain("big.js (added, +9 -0)\n(omitted");
    expect([...commentableLines(files[0]!.patch)]).toEqual([1, 2]);
    expect(commentableLines("@@ -10,3 +20,4 @@\n a\n+b\n+c\n d").has(23)).toBe(true);
  });
});

describe("review freshness", () => {
  it("does not count a review of an older commit", () => {
    const g = reviewGate(done({ stale: true }), DEFAULT_POLICY);
    expect(g).toMatchObject({
      status: "pending",
      summary: expect.stringMatching(/New commits since round 1/),
    });
    expect(readiness([testsGate(0, "t"), g]).ready).toBe(false);
  });
});

describe("QA gate (MB-4)", () => {
  const run = (o: Partial<Parameters<typeof qaGate>[0]> = {}) => ({
    qaStatus: null,
    qaExitCode: null,
    qaFiles: null,
    qaSummary: null,
    ...o,
  });
  const required = normalisePolicy({});
  it("is required by default and passes, fails or reports an error", () => {
    expect(required.qa).toBe("required");
    expect(
      qaGate(run({ qaStatus: "passed", qaExitCode: 0, qaFiles: ["test/a.test.js"] }), required),
    ).toMatchObject({
      key: "qa",
      status: "passed",
      critical: true,
      summary: "1 test file(s) added; all tests pass",
    });
    expect(qaGate(run({ qaStatus: "failed", qaExitCode: 1 }), required)).toMatchObject({
      status: "failed",
      summary: "QA's tests fail (exit 1)",
    });
    expect(qaGate(run({ qaStatus: "error", qaSummary: "Agent stopped" }), required)).toMatchObject({
      status: "failed",
      summary: "QA could not write tests: Agent stopped",
    });
  });
  it("is skipped for runs without QA and when switched off", () => {
    expect(qaGate(run(), required).status).toBe("skipped");
    const off = normalisePolicy({ qa: "off" });
    expect(qaGate(run({ qaStatus: "failed", qaExitCode: 1 }), off)).toMatchObject({
      status: "skipped",
      critical: false,
    });
  });
});

describe("static analysis gate (MC-4)", () => {
  const run = (o: Partial<Parameters<typeof analysisGate>[0]> = {}) => ({
    analysisStatus: null,
    analysisCommand: null,
    analysisExitCode: null,
    analysisSummary: null,
    ...o,
  });
  const failed = run({
    analysisStatus: "failed",
    analysisCommand: "go vet ./...",
    analysisExitCode: 1,
  });

  it("is advisory by default: shown, never blocking", () => {
    const policy = normalisePolicy({});
    expect(policy.analysis).toBe("advisory");
    const gate = analysisGate(failed, policy);
    expect(gate).toMatchObject({
      key: "analysis",
      status: "failed",
      critical: false,
      summary: "go vet ./...: findings (exit 1) (advisory)",
    });
    expect(readiness([gate]).ready).toBe(true);
  });

  it("blocks the merge when required, and passes without findings", () => {
    const policy = normalisePolicy({ analysis: "required" });
    expect(readiness([analysisGate(failed, policy)])).toMatchObject({
      ready: false,
      state: "failure",
      blockers: ["Static analysis: go vet ./...: findings (exit 1)"],
    });
    expect(
      analysisGate(
        run({ analysisStatus: "passed", analysisCommand: "flutter analyze", analysisExitCode: 0 }),
        policy,
      ),
    ).toMatchObject({ status: "passed", critical: true, summary: "flutter analyze: no findings" });
  });

  it("is skipped with the reason when there is no analyser, or off", () => {
    const required = normalisePolicy({ analysis: "required" });
    const skipped = analysisGate(
      run({ analysisStatus: "skipped", analysisSummary: "ruff is not configured" }),
      required,
    );
    expect(skipped).toMatchObject({
      status: "skipped",
      critical: false,
      summary: "Skipped: ruff is not configured",
    });
    expect(readiness([skipped]).ready).toBe(true);
    expect(analysisGate(run(), required)).toMatchObject({ status: "skipped", critical: false });
    expect(analysisGate(failed, normalisePolicy({ analysis: "off" }))).toMatchObject({
      status: "skipped",
      critical: false,
    });
    expect(normalisePolicy({ analysis: "loud" as never }).analysis).toBe("advisory");
  });
});

describe("Android build gate (MD-2)", () => {
  const run = (o: Partial<Parameters<typeof buildGate>[0]> = {}) => ({
    buildStatus: null,
    buildExitCode: null,
    buildSummary: null,
    ...o,
  });
  const failed = run({ buildStatus: "failed", buildExitCode: 1 });

  it("is advisory by default and blocks only when required", () => {
    const advisory = normalisePolicy({});
    expect(advisory.build).toBe("advisory");
    expect(buildGate(failed, advisory)).toMatchObject({
      key: "build",
      status: "failed",
      critical: false,
      summary: "The debug APK did not build (exit 1) (advisory)",
    });
    const required = normalisePolicy({ build: "required" });
    expect(readiness([buildGate(failed, required)])).toMatchObject({
      ready: false,
      blockers: ["Android build: The debug APK did not build (exit 1)"],
    });
    expect(buildGate(run({ buildStatus: "passed", buildExitCode: 0 }), required)).toMatchObject({
      status: "passed",
      critical: true,
    });
  });

  it("is skipped, never blocking, for non-apps, runs without a build, or when off", () => {
    const required = normalisePolicy({ build: "required" });
    expect(
      buildGate(run({ buildStatus: "skipped", buildSummary: "not an Android app" }), required),
    ).toMatchObject({ status: "skipped", critical: false, summary: "Skipped: not an Android app" });
    expect(buildGate(run(), required)).toMatchObject({ status: "skipped", critical: false });
    expect(buildGate(failed, normalisePolicy({ build: "off" }))).toMatchObject({
      status: "skipped",
      critical: false,
    });
  });
});
