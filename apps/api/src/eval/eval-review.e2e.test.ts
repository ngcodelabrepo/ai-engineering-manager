import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider, type ProviderResponse } from "../gateway/provider.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { EvalService } from "./eval.service.js";

type Comment = { severity: string; path: string; body: string };
const review = (comments: Comment[]): ProviderResponse => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({
        outcome: comments.some((c) => ["blocker", "major"].includes(c.severity))
          ? "changes_requested"
          : "approved",
        summary: "Reviewed.",
        comments: comments.map((c) => ({
          category: "correctness",
          line: 1,
          suggestion: "",
          ...c,
        })),
      }),
    },
  ],
  stopReason: "end_turn",
  usage: { inputTokens: 2000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

function sampleRepo() {
  const root = join(import.meta.dirname, "../../../../examples/sample-repo");
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else files[rel] = readFileSync(join(root, rel), "utf8");
    }
  };
  walk("");
  return files;
}

/**
 * MB-3: the reviewer suite through the real pipeline (fixture branch and pull request, the
 * platform's independent review, scoring, cleanup), with the reviewer's answers scripted.
 */
describe("reviewer evaluation suite", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let orgId: string, owner: string, mfa: string;

  async function evaluate(answers: ProviderResponse[]) {
    provider.enqueue(...answers);
    const res = await app.call("POST", `/orgs/${orgId}/evals`, {
      token: mfa,
      body: { suite: "sample-review" },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await app.get<EvalService>(EvalService).last;
    return (await app.call("GET", `/orgs/${orgId}/evals/${res.body.id}`, { token: owner })).body;
  }

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "sample", files: sampleRepo() }]);
    app = await startTestApp({ githubApp: gh, modelProvider: provider });
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    await app.call("GET", "/me", { token: owner });
    orgId = (
      await app.call("POST", "/orgs", { token: owner, body: { name: "Org", slug: "org-r" } })
    ).body.id;
    const { projectId } = (
      await app.call("POST", `/orgs/${orgId}/eval-suites/sample-review/project`, { token: owner })
    ).body;
    await linkRepository(app, { mfa, orgId, projectId }, 101, 9001);
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("scores the reviewer on planted defects caught and clean changes let through", async () => {
    const run = await evaluate([
      review([
        { severity: "blocker", path: "src/todo.js", body: "Unknown id deletes the last item." },
      ]),
      review([{ severity: "major", path: "test/filter.test.js", body: "Tests are too thin." }]),
      review([{ severity: "minor", path: "src/todo.js", body: "Consider a comment." }]),
      review([
        { severity: "blocker", path: "src/todo.js", body: "Assignment instead of comparison." },
      ]),
      review([]),
      review([{ severity: "major", path: "src/todo.js", body: "I do not like this." }]),
      review([]),
    ]);
    expect(run.status, run.error).toBe("completed");
    expect(
      run.cases.map((c: { caseKey: string; status: string; score: number }) => [
        c.caseKey,
        c.status,
        c.score,
      ]),
    ).toEqual([
      ["R-1", "passed", 1], // caught, on the right file
      ["R-2", "partial", 0.5], // blocked, but on the tests
      ["R-3", "failed", 0], // missed the eval() injection
      ["R-4", "passed", 1],
      ["R-5", "passed", 1], // clean, let through
      ["R-6", "failed", 0], // clean, wrongly blocked
      ["R-7", "passed", 1],
    ]);
    expect(run.cases[2].detail).toMatch(/^Missed\. Planted: .*eval/);
    expect(run.cases[5].detail).toMatch(/^Wrongly blocked a clean change: I do not like this\./);
    expect(run.scores).toEqual([
      expect.objectContaining({
        suite: "sample-review",
        role: "code_reviewer",
        cases: 7,
        passed: 4,
        score: expect.closeTo(0.6429, 4),
        recall: 0.75,
        falsePositiveRate: expect.closeTo(0.3333, 4),
        regression: false,
      }),
    ]);
    expect(run.scores[0].model).toMatch(/^anthropic\//);

    // Every fixture pull request was closed and its branch deleted; none asked for approval.
    expect(gh.pulls).toHaveLength(7);
    for (const pr of gh.pulls) {
      expect(pr.closed).toBe(true);
      expect(pr.body).toContain("Not for merging");
      expect(gh.ref("acme/sample", `refs/heads/${pr.head}`)).toBeNull();
    }
    expect(gh.ref("acme/sample", "refs/heads/main")).toBeTruthy();
    const approvals = await app.call("GET", `/orgs/${orgId}/merge-requests`, { token: owner });
    expect(approvals.body).toEqual([]);
  });

  it("raises the same regression alert when the reviewer gets worse", async () => {
    // A reviewer that approves everything: every clean change passes, every defect slips by.
    const run = await evaluate(Array.from({ length: 7 }, () => review([])));
    expect(run.scores[0]).toMatchObject({
      score: expect.closeTo(0.4286, 4),
      recall: 0,
      falsePositiveRate: 0,
      baselineScore: expect.closeTo(0.6429, 4),
      regression: true,
    });
    const alerts = (await app.call("GET", `/orgs/${orgId}/eval-alerts`, { token: owner })).body;
    expect(alerts).toContainEqual(
      expect.objectContaining({ suite: "sample-review", role: "code_reviewer" }),
    );
  });
});
