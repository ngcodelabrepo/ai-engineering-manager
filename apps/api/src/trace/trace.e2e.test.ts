import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixCycles, ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider } from "../gateway/provider.js";
import { ReviewService } from "../review/review.service.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };
const MINOR = {
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({
        outcome: "approved",
        summary: "Fine, one nit.",
        comments: [
          {
            severity: "minor",
            category: "readability",
            path: "a.js",
            line: 1,
            body: "Name it better.",
            suggestion: "",
          },
        ],
      }),
    },
  ],
  stopReason: "end_turn",
  usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
};

describe("ticket trace (MA-15)", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  let runId: string;

  const trace = (key: string, token = t.owner) =>
    app.call("GET", `/orgs/${t.orgId}/tickets/${t.ticket(key).id}/trace`, { token });

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({ githubApp: gh, modelProvider: provider });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);

    // An agent opened a PR, the reviewer left a comment, a fix cycle pushed a second commit.
    const opened = await openedRun(app, gh, t, REPO, "T-1", { "a.js": "let x = 1;\n" });
    runId = opened.run.id;
    provider.enqueue(MINOR);
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${runId}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    const second = gh.commit(
      REPO.fullName,
      opened.branch,
      { "a.js": "let count = 1;\n" },
      "T-1: rename",
    );
    await app.db.insert(fixCycles).values({
      ticketRunId: runId,
      cycle: 1,
      trigger: "review",
      status: "pushed",
      addressing: {},
      headShaBefore: opened.headSha,
      headShaAfter: second,
    });
    await app.db.update(ticketRuns).set({ headSha: second }).where(eq(ticketRuns.id, runId));
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("shows branch, commits, PR, runs, costs and review history on one page", async () => {
    const res = await trace("T-1");
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.ticket).toMatchObject({ key: "T-1", status: "approved" });
    expect(body.repository).toBe("acme/shop");
    expect(body.runs).toHaveLength(1);
    const run = body.runs[0];
    expect(run).toMatchObject({
      attempt: 1,
      status: "pr_opened",
      active: false,
      branch: "ai/t-1/change",
      prNumber: 1,
      prUrl: expect.stringContaining("/pull/1"),
      testExitCode: 0,
      commitsError: null,
    });
    // Commits come from GitHub (the PR's commits), oldest first.
    expect(run.commits.map((c: { message: string }) => c.message)).toEqual([
      "T-1: change",
      "T-1: rename",
    ]);
    expect(run.commits[1].sha).toBe(run.headSha);
    expect(run.fixCycles).toEqual([
      expect.objectContaining({ cycle: 1, trigger: "review", status: "pushed" }),
    ]);
    // Review history, with the reviewer's model and comments.
    expect(run.reviews).toEqual([
      expect.objectContaining({
        round: 1,
        status: "completed",
        // A minor comment: the platform records "approved with suggestions".
        outcome: "approved_with_suggestions",
        summary: "Fine, one nit.",
        reviewerTier: expect.any(Number),
        comments: [expect.objectContaining({ severity: "minor", body: "Name it better." })],
      }),
    ]);
    expect(run.reviews[0].costUsd).toBeGreaterThan(0);
    // Costs: everything spent on the ticket, split by purpose and model.
    expect(body.costs.totalUsd).toBeCloseTo(run.reviews[0].costUsd, 6);
    expect(body.costs).toMatchObject({ reviewUsd: body.costs.totalUsd, implementationUsd: 0 });
    expect(body.costs.calls).toBeGreaterThan(0);
    expect(body.costs.byModel[0].model).toBe(run.reviews[0].reviewerModel);
    // The timeline names who did what, without audit payloads.
    const actions = body.timeline.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["review.requested", "review.completed"]));
    expect(body.timeline[0]).not.toHaveProperty("payload");
  });

  it("serves a run's log for following it live", async () => {
    await app.db
      .update(ticketRuns)
      .set({ status: "implementing", log: "$ agent-runner implement\nediting a.js\n" })
      .where(eq(ticketRuns.id, runId));
    const live = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/log`, {
      token: t.owner,
    });
    expect(live.body).toMatchObject({ status: "implementing", active: true });
    expect(live.body.log).toContain("editing a.js");
    expect((await trace("T-1")).body.runs[0].active).toBe(true);
    await app.db.update(ticketRuns).set({ status: "pr_opened" }).where(eq(ticketRuns.id, runId));
    const done = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/log`, {
      token: t.owner,
    });
    expect(done.body.active).toBe(false);
  });

  it("a ticket with no runs has an empty trace; other organisations see nothing", async () => {
    const empty = (await trace("T-2")).body;
    expect(empty.runs).toEqual([]);
    expect(empty.costs.totalUsd).toBe(0);

    const other = await projectWithPlan(app, { sub: "auth0|other", slug: "org-b" });
    expect(
      (
        await app.call("GET", `/orgs/${other.orgId}/tickets/${t.ticket("T-1").id}/trace`, {
          token: other.owner,
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/log`, { token: other.owner }))
        .status,
    ).toBe(403);
  });
});
