import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evalRuns, evalScores } from "../eval/eval.schema.js";
import { ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider, type ProviderResponse } from "../gateway/provider.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { tickets } from "../planning/planning.schema.js";
import { ReviewService } from "../review/review.service.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };
const BLOCKER: ProviderResponse = {
  content: [
    {
      type: "text",
      text: JSON.stringify({
        outcome: "changes_requested",
        summary: "One thing.",
        comments: [
          {
            severity: "blocker",
            category: "correctness",
            path: "src/a.js",
            line: 1,
            body: "Looks wrong.",
            suggestion: "",
          },
        ],
      }),
    },
  ],
  stopReason: "end_turn",
  usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
};

type Req = {
  id: string;
  status: string;
  auto: boolean;
  autoSkipped: string | null;
  decidedBy: string | null;
  error: string | null;
};

/**
 * MB-8: autonomous mode merges a change only when every condition holds, through the normal
 * merge path; everything else goes to a person with the reasons.
 */
describe("autonomous mode", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  let approver: string, approverMfa: string, admin: string;
  let n = 0;

  /** A reviewed pull request on its own branch (gates green unless the review blocks). */
  const reviewed = async (files: Record<string, string>, key = "T-1") => {
    n++;
    const opened = await openedRun(app, gh, t, REPO, key, files, "low", {
      branch: `ai/${key.toLowerCase()}/change-${n}`,
      attempt: n,
    });
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${opened.run.id}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    await app.get<NotificationsService>(NotificationsService).last;
    return opened;
  };
  const requestOf = async (runId: string) =>
    (
      (
        await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/merge-requests`, {
          token: t.owner,
        })
      ).body as Req[]
    )[0]!;
  const configure = (token: string, body: Record<string, unknown>) =>
    app.call("PUT", `/orgs/${t.orgId}/projects/${t.projectId}/autonomy`, { token, body });
  const settings = { dailyLimit: 3, minEvalScore: 0.8, evalMaxAgeDays: 14 };
  const inbox = async (token: string) =>
    (await app.call("GET", "/me/notifications", { token })).body.items as {
      kind: string;
      title: string;
      body: string;
    }[];

  /** A recent real-model evaluation of the implementer's role and model. */
  const evaluated = async (runId: string, score: number) => {
    const [run] = await app.db.select().from(ticketRuns).where(eq(ticketRuns.id, runId));
    const [ticket] = await app.db.select().from(tickets).where(eq(tickets.id, run!.ticketId));
    const userId = (await app.call("GET", "/me", { token: t.owner })).body.user.id as string;
    const [er] = await app.db
      .insert(evalRuns)
      .values({
        orgId: t.orgId,
        projectId: t.projectId,
        planId: t.planId,
        suite: "sample-todo",
        mode: "agent",
        status: "completed",
        triggeredBy: userId,
      })
      .returning();
    await app.db.insert(evalScores).values({
      orgId: t.orgId,
      evalRunId: er!.id,
      suite: "sample-todo",
      role: ticket!.assignedRole,
      model: run!.model.split(",")[0]!,
      mode: "agent",
      cases: 5,
      passed: 5,
      score,
    });
  };

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({ githubApp: gh, modelProvider: provider });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    for (const role of ["approver", "admin"]) {
      const token = await app.token(`auth0|${role}`, { email: `${role}@example.com` });
      await app.call("GET", "/me", { token });
      await app.call("PUT", `/orgs/${t.orgId}/members`, {
        token: t.owner,
        body: { email: `${role}@example.com`, role },
      });
      if (role === "approver") approver = token;
      else admin = token;
    }
    approverMfa = await app.token("auth0|approver", {
      email: "approver@example.com",
      amr: ["mfa"],
    });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("is off by default: a person approves every merge", async () => {
    const view = (
      await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/autonomy`, {
        token: approver,
      })
    ).body;
    expect(view).toMatchObject({ enabled: false, paused: false, dailyLimit: 3, minEvalScore: 0.8 });
    const { run } = await reviewed({ "src/a.js": "1;\n" });
    expect(await requestOf(run.id)).toMatchObject({
      status: "pending",
      auto: false,
      autoSkipped: null,
    });
    expect(gh.mergeAttempts).toEqual([]);
  });

  it("only the owner, with MFA, turns it on, and only through its settings", async () => {
    const on = { enabled: true, ...settings };
    expect((await configure(approverMfa, on)).status).toBe(403);
    expect((await configure(admin, on)).status).toBe(403);
    expect((await configure(t.owner, on)).body.code).toBe("mfa_required");
    const bad = await configure(t.mfa, { ...on, minEvalScore: 0.2 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe("minEvalScore must be from 0.5 to 1");
    // Not through a plain project edit.
    const sneaky = await app.call("PATCH", `/orgs/${t.orgId}/projects/${t.projectId}`, {
      token: t.owner,
      body: { autonomyMode: "autonomous" },
    });
    expect(sneaky.status).toBe(409);
    expect(sneaky.body.code).toBe("use_autonomy_settings");

    const res = await configure(t.mfa, on);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, paused: false, dailyLimit: 3 });
    const project = (
      await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}`, { token: t.owner })
    ).body;
    expect(project.autonomyMode).toBe("autonomous");
    expect(
      (
        await app.call("PATCH", `/orgs/${t.orgId}/projects/${t.projectId}`, {
          token: t.owner,
          body: { autonomyMode: "supervised" },
        })
      ).status,
    ).toBe(409);
  });

  it("without a recent evaluation of the model, a person decides and is told why", async () => {
    const { run } = await reviewed({ "src/b.js": "2;\n" });
    const req = await requestOf(run.id);
    expect(req.status).toBe("pending");
    expect(req.autoSkipped).toMatch(/^no real-model evaluation score for \S+ on anthropic\//);
    expect(gh.mergeAttempts).toEqual([]);
    const note = (await inbox(approverMfa)).find((i) => i.kind === "merge_approval")!;
    expect(note.body).toContain(
      "Autonomous mode left it to a person: no real-model evaluation score",
    );
  });

  it("merges on its own when every condition holds, through the normal merge path", async () => {
    const before = gh.mergeAttempts.length;
    n++;
    // Evaluate the model first (the run's model comes from the same allocation).
    const opened = await openedRun(app, gh, t, REPO, "T-1", { "src/c.js": "3;\n" }, "low", {
      branch: `ai/t-1/change-${n}`,
      attempt: n,
    });
    await evaluated(opened.run.id, 0.9);
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${opened.run.id}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    await app.get<NotificationsService>(NotificationsService).last;

    const req = await requestOf(opened.run.id);
    expect(req).toMatchObject({ status: "merged", auto: true, decidedBy: null, autoSkipped: null });
    expect(gh.mergeAttempts.slice(before)).toEqual([
      expect.objectContaining({ sha: opened.headSha, method: "squash", result: "merged" }),
    ]);
    const audit = (await app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner })).body;
    const events = (audit.events ?? audit) as {
      action: string;
      actorType?: string;
      actor?: unknown;
    }[];
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining(["autonomy.changed", "merge.auto_approved", "merge.completed"]),
    );
    const told = (await inbox(approverMfa)).find((i) => i.kind === "auto_merged");
    expect(told?.title).toMatch(/^Merged on its own: T-1: /);
    const view = (
      await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/autonomy`, { token: t.owner })
    ).body;
    expect(view.autoMergesLast24h).toBe(1);
  });

  it("leaves high-risk changes, waived comments and anything over the daily limit to a person", async () => {
    // High risk: a migration.
    const risky = await reviewed({ "db/migrations/001.sql": "create table x();\n" });
    await evaluated(risky.run.id, 0.9);
    // The review refresh ran before the score existed; the risk reason is what matters here.
    expect((await requestOf(risky.run.id)).autoSkipped).toContain("the change risk is high");

    // A waived blocker: the gates pass only because a person said so.
    provider.enqueue(BLOCKER);
    const waived = await reviewed({ "src/d.js": "4;\n" });
    const rv = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${waived.run.id}/reviews`, {
        token: t.owner,
      })
    ).body;
    const commentId = rv.reviews[0].comments[0].id as string;
    const w = await app.call("POST", `/orgs/${t.orgId}/review-comments/${commentId}/waive`, {
      token: approverMfa,
      body: { note: "Known, fixed later." },
    });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    await app.get<NotificationsService>(NotificationsService).last;
    const wr = await requestOf(waived.run.id);
    expect(wr.status).toBe("pending");
    expect(wr.autoSkipped).toContain("1 review comment(s) were waived by a person");

    // The daily limit: one automatic merge already today, limit 1.
    await configure(t.mfa, { enabled: true, ...settings, dailyLimit: 1 });
    const over = await reviewed({ "src/e.js": "5;\n" });
    expect((await requestOf(over.run.id)).autoSkipped).toContain(
      "the daily limit of 1 automatic merge(s) is reached",
    );
    await configure(t.mfa, { enabled: true, ...settings });
  });

  it("has a kill switch anyone who approves can pull; only the owner resumes", async () => {
    const paused = await app.call(
      "POST",
      `/orgs/${t.orgId}/projects/${t.projectId}/autonomy/pause`,
      {
        token: approver,
        body: { reason: "incident" },
      },
    );
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ paused: true, pauseReason: "incident" });
    const held = await reviewed({ "src/f.js": "6;\n" });
    expect((await requestOf(held.run.id)).autoSkipped).toContain(
      "autonomous mode is paused (incident)",
    );

    const resume = `/orgs/${t.orgId}/projects/${t.projectId}/autonomy/resume`;
    expect((await app.call("POST", resume, { token: approverMfa })).status).toBe(403);
    expect((await app.call("POST", resume, { token: t.mfa })).body.paused).toBe(false);

    // Every project at once (admins too).
    const all = await app.call("POST", `/orgs/${t.orgId}/autonomy/pause-all`, {
      token: admin,
      body: { reason: "freeze" },
    });
    expect(all.body).toEqual({ paused: 1 });
    expect(
      (await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/autonomy`, { token: admin }))
        .body,
    ).toMatchObject({ paused: true, pauseReason: "freeze" });
    await app.call("POST", resume, { token: t.mfa });
  });

  it("never bypasses branch protection: GitHub refuses, a person takes over", async () => {
    gh.protect(REPO.fullName, "main", { requiredStatusChecks: ["ci/build"] });
    await configure(t.mfa, { enabled: true, ...settings, dailyLimit: 10 });
    const mainBefore = gh.ref(REPO.fullName, "refs/heads/main");
    const { run, headSha } = await reviewed({ "src/g.js": "7;\n" });
    const req = await requestOf(run.id);
    expect(req).toMatchObject({ status: "refused", auto: true });
    expect(req.error).toMatch(/^GitHub refused the merge: .*ci\/build/);
    expect(gh.mergeAttempts.at(-1)).toMatchObject({
      sha: headSha,
      result: expect.stringMatching(/^405/),
    });
    expect(gh.ref(REPO.fullName, "refs/heads/main")).toBe(mainBefore);
    const told = (await inbox(approverMfa)).find((i) =>
      i.title.startsWith("Automatic merge refused"),
    );
    expect(told?.body).toContain("A person needs to look at it.");
  });
});
