import { describe, expect, it } from "vitest";
import { decideNext, escalationSummary, type LoopFacts } from "./fix-loop.js";
import { MAX_LOOP_STEPS, ticketRunProcess, type TicketRunActivities } from "./process.js";

const facts = (f: Partial<LoopFacts> = {}): LoopFacts => ({
  runOpen: true,
  ready: false,
  review: { status: "completed", outcome: "changes_requested", error: null },
  blockingComments: 1,
  failedChecks: 0,
  cyclesDone: 0,
  maxCycles: 3,
  budgetLeft: true,
  ...f,
});

describe("fix loop decisions", () => {
  it("fixes blocking review findings first, then failing CI", () => {
    expect(decideNext(facts())).toEqual({ action: "fix", cycle: 1, trigger: "review" });
    expect(
      decideNext(
        facts({
          blockingComments: 0,
          failedChecks: 2,
          review: { status: "completed", outcome: "approved", error: null },
        }),
      ),
    ).toEqual({
      action: "fix",
      cycle: 1,
      trigger: "ci",
    });
    expect(decideNext(facts({ cyclesDone: 2 }))).toEqual({
      action: "fix",
      cycle: 3,
      trigger: "review",
    });
  });

  it("MB-4: fixes failing QA tests after review findings and before CI", () => {
    const approved = { status: "completed" as const, outcome: "approved", error: null };
    expect(
      decideNext(facts({ blockingComments: 0, review: approved, qa: "failed", failedChecks: 1 })),
    ).toEqual({
      action: "fix",
      cycle: 1,
      trigger: "qa",
    });
    // Review findings still come first; the fix cycle is told about failing QA tests too.
    expect(decideNext(facts({ qa: "failed" }))).toMatchObject({ trigger: "review" });
    // QA that could not write tests is for a person, not the implementer.
    expect(decideNext(facts({ blockingComments: 0, review: approved, qa: "error" }))).toEqual({
      action: "escalate",
      reason: "the QA agent could not write tests for this ticket",
    });
    // The limit applies to QA fixes as well.
    expect(
      decideNext(facts({ blockingComments: 0, review: approved, qa: "failed", cyclesDone: 3 })),
    ).toMatchObject({ action: "escalate" });
  });

  it("MC-4: fixes static analysis findings after QA's tests and before CI", () => {
    const approved = { status: "completed" as const, outcome: "approved", error: null };
    const clean = { blockingComments: 0, review: approved };
    expect(decideNext(facts({ ...clean, analysis: "failed", failedChecks: 1 }))).toEqual({
      action: "fix",
      cycle: 1,
      trigger: "analysis",
    });
    expect(decideNext(facts({ ...clean, analysis: "failed", qa: "failed" }))).toMatchObject({
      trigger: "qa",
    });
    expect(decideNext(facts({ analysis: "failed" }))).toMatchObject({ trigger: "review" });
    expect(decideNext(facts({ ...clean, analysis: "failed", cyclesDone: 3 }))).toMatchObject({
      action: "escalate",
    });
  });

  it("MD-2: fixes a failing required build after analysis findings and before CI", () => {
    const approved = { status: "completed" as const, outcome: "approved", error: null };
    const clean = { blockingComments: 0, review: approved };
    expect(decideNext(facts({ ...clean, build: "failed", failedChecks: 1 }))).toMatchObject({
      action: "fix",
      trigger: "build",
    });
    expect(decideNext(facts({ ...clean, build: "failed", analysis: "failed" }))).toMatchObject({
      trigger: "analysis",
    });
  });

  it("stops when the gates pass or only CI is still running", () => {
    expect(decideNext(facts({ ready: true }))).toMatchObject({ action: "done" });
    expect(decideNext(facts({ blockingComments: 0 }))).toMatchObject({
      action: "done",
      reason: /waiting for CI/,
    });
    expect(decideNext(facts({ runOpen: false }))).toMatchObject({ action: "done" });
  });

  it("escalates after N failed cycles, on rejection, failed reviews and spent budgets", () => {
    expect(decideNext(facts({ cyclesDone: 3 }))).toEqual({
      action: "escalate",
      reason: "the quality gates still fail after 3 fix cycles",
    });
    expect(decideNext(facts({ maxCycles: 0 }))).toMatchObject({
      action: "escalate",
      reason: /switched off/,
    });
    expect(
      decideNext(facts({ review: { status: "completed", outcome: "rejected", error: null } })),
    ).toMatchObject({
      action: "escalate",
      reason: /rejected/,
    });
    expect(
      decideNext(facts({ review: { status: "failed", outcome: null, error: "timeout" } })),
    ).toMatchObject({
      action: "escalate",
      reason: /could not be completed \(timeout\)/,
    });
    expect(decideNext(facts({ budgetLeft: false }))).toMatchObject({
      action: "escalate",
      reason: /budget/,
    });
  });
});

describe("escalation summary", () => {
  it("says why, what is open and what was tried", () => {
    const text = escalationSummary({
      ticket: { key: "T-1", title: "Add" },
      branch: "ai/t-1/add",
      prUrl: "https://github.com/a/b/pull/1",
      reason: "the quality gates still fail after 2 fix cycles",
      openComments: [
        { severity: "blocker", path: "src/sum.js", line: 1, body: "sum subtracts;\n it must add." },
      ],
      failedChecks: [{ name: "lint", summary: "failure" }],
      cycles: [
        {
          cycle: 1,
          trigger: "review",
          status: "pushed",
          headShaAfter: "abcdef123",
          testExitCode: 0,
          error: null,
          reviewOutcome: "changes_requested",
        },
        {
          cycle: 2,
          trigger: "review",
          status: "failed",
          headShaAfter: null,
          testExitCode: 1,
          error: "the tests failed (exit 1)",
          reviewOutcome: null,
        },
      ],
    });
    expect(text).toContain(
      "**T-1: Add** needs a person: the quality gates still fail after 2 fix cycles.",
    );
    expect(text).toContain("- **blocker** `src/sum.js:1`: sum subtracts; it must add.");
    expect(text).toContain("- **CI** lint: failure");
    expect(text).toContain(
      "1. Fixing review findings: pushed abcdef1, tests passed; review: changes requested",
    );
    expect(text).toContain("2. Fixing review findings: failed: the tests failed (exit 1)");
    expect(text).toContain("Branch `ai/t-1/add` · https://github.com/a/b/pull/1");
  });
});

describe("ticket run process", () => {
  function acts(steps: Awaited<ReturnType<TicketRunActivities["nextStep"]>>[]) {
    const calls: string[] = [];
    const a: TicketRunActivities = {
      executeRun: async () => {
        calls.push("execute");
        return "pr_opened";
      },
      nextStep: async () => {
        calls.push("next");
        return steps.shift() ?? { action: "fix", cycle: 99, trigger: "review" };
      },
      fixCycle: async ({ cycle }) => {
        calls.push(`fix ${cycle}`);
        return "pushed";
      },
      escalate: async ({ reason }) => {
        calls.push(`escalate: ${reason}`);
      },
    };
    return { a, calls };
  }
  const input = { orgId: "o", runId: "r" };

  it("fixes until done", async () => {
    const { a, calls } = acts([
      { action: "fix", cycle: 1, trigger: "review" },
      { action: "done", reason: "ok" },
    ]);
    expect(await ticketRunProcess(a, input)).toBe("pr_opened");
    expect(calls).toEqual(["execute", "next", "fix 1", "next"]);
  });

  it("escalates when told to, and never loops forever", async () => {
    const { a, calls } = acts([{ action: "escalate", reason: "limit" }]);
    expect(await ticketRunProcess(a, input)).toBe("escalated");
    expect(calls.at(-1)).toBe("escalate: limit");
    const runaway = acts([]);
    expect(await ticketRunProcess(runaway.a, input)).toBe("escalated");
    expect(runaway.calls.filter((c) => c.startsWith("fix"))).toHaveLength(MAX_LOOP_STEPS);
    expect(runaway.calls.at(-1)).toMatch(/did not settle/);
  });

  it("does nothing more when the first run fails", async () => {
    const { a, calls } = acts([]);
    a.executeRun = async () => "failed";
    expect(await ticketRunProcess(a, input)).toBe("failed");
    expect(calls).toEqual([]);
  });
});
