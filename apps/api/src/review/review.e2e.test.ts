import { createHmac, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentRoleVersions, agentRoles, agentRuns } from "../agents/agents.schema.js";
import { AllocationService } from "../allocation/allocation.service.js";
import { ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider } from "../gateway/provider.js";
import { allocationDecisions } from "../models/models.schema.js";
import { tickets } from "../planning/planning.schema.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { ReviewService } from "./review.service.js";

const REPO = "acme/shop";
const SECRET = randomBytes(32).toString("hex");
const SEED = {
  "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }),
  "src/sum.js": "module.exports = (a, b) => a + b;\n",
};

/** A reviewer answer for the fake model. */
const answer = (out: object) => ({
  content: [{ type: "text" as const, text: JSON.stringify(out) }],
  stopReason: "end_turn",
  usage: { inputTokens: 3000, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

describe("independent review and quality gates", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  let approverMfa: string, viewer: string;

  /** A ticket run whose agent opened a pull request (what MA-10 produces). */
  async function openedRun(key: string, complexity: "low" | "high", files: Record<string, string>) {
    const ticket = t.ticket(key);
    await app.db
      .update(tickets)
      .set({ status: "review_pending", complexity })
      .where(eq(tickets.id, ticket.id));
    const branch = `ai/${key.toLowerCase()}/change`;
    const headSha = gh.commit(REPO, branch, files, `${key}: change`);
    const pr = await gh.createPullRequest(101, 9001, REPO, {
      title: key,
      head: branch,
      base: "main",
      body: "",
    });
    const alloc = await app
      .get<AllocationService>(AllocationService)
      .allocate(
        t.orgId,
        { responsibility: "feature_implementation", complexity },
        { type: "ticket", id: ticket.id },
      );
    const [run] = await app.db
      .insert(ticketRuns)
      .values({
        orgId: t.orgId,
        projectId: t.projectId,
        ticketId: ticket.id,
        attempt: 1,
        status: "pr_opened",
        mode: "agent",
        model: [alloc.model, ...alloc.fallbacks].join(","),
        effort: alloc.effort,
        allocationId: alloc.id,
        branch,
        testCommand: "npm test",
        testExitCode: 0,
        headSha,
        prNumber: pr.number,
        prUrl: pr.url,
      })
      .returning();
    return { run: run!, implementerTier: alloc.tier, implementerModel: alloc.model, headSha };
  }

  async function review(runId: string, body: object = {}) {
    const res = await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${runId}/reviews`, {
      token: t.owner,
      body,
    });
    await app.get<ReviewService>(ReviewService).last;
    return res;
  }
  const readiness = async (runId: string) =>
    (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/merge-readiness`, {
        token: viewer,
      })
    ).body;
  const reviewsOf = async (runId: string) =>
    (await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/reviews`, { token: viewer }))
      .body;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({
      githubApp: gh,
      modelProvider: provider,
      githubWebhookSecret: SECRET,
    });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    approverMfa = await app.token("auth0|approver", {
      email: "approver@example.com",
      amr: ["mfa"],
    });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    for (const tok of [approverMfa, viewer]) await app.call("GET", "/me", { token: tok });
    for (const [email, role] of [
      ["approver@example.com", "approver"],
      ["viewer@example.com", "viewer"],
    ]) {
      await app.call("PUT", `/orgs/${t.orgId}/members`, { token: t.owner, body: { email, role } });
    }
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  describe("acceptance: reviewer differs from implementer and runs one tier higher", () => {
    it.each([
      ["low", 2, 3],
      ["high", 3, 4],
    ] as const)(
      "a %s-complexity implementation (tier %i) gets a tier %i reviewer",
      async (complexity, implTier, revTier) => {
        const key = complexity === "low" ? "T-2" : "T-3";
        const { run, implementerModel } = await openedRun(key, complexity, {
          [`src/${key}.js`]: "module.exports = 1;\n",
        });
        expect((await review(run.id)).status).toBe(202);
        const [r] = (await reviewsOf(run.id)).reviews;
        expect(r).toMatchObject({
          status: "completed",
          round: 1,
          reviewerRole: "code_reviewer",
          implementerTier: implTier,
          reviewerTier: revTier,
          implementerModel,
        });
        expect(r.reviewerModel).not.toBe(implementerModel);
        expect(r.reviewerTier).toBe(r.implementerTier + 1);

        // A separate agent run of a different role, allocated as a code review.
        const [agent] = await app.db
          .select({
            role: agentRoles.key,
            allocationId: agentRuns.allocationId,
            input: agentRuns.input,
          })
          .from(agentRuns)
          .innerJoin(agentRoleVersions, eq(agentRoleVersions.id, agentRuns.roleVersionId))
          .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
          .where(eq(agentRuns.id, r.agentRunId));
        expect(agent!.role).toBe("code_reviewer");
        expect(agent!.allocationId).not.toBe(run.allocationId);
        // MC-5: the review is language-aware.
        expect(agent!.input).toMatchObject({
          language: "TypeScript / Node.js",
          languageGuidance: expect.stringContaining("idioms"),
        });
        const [decision] = await app.db
          .select()
          .from(allocationDecisions)
          .where(eq(allocationDecisions.id, agent!.allocationId!));
        expect(decision).toMatchObject({ responsibility: "code_review", tier: revTier });
        expect(decision!.input).toMatchObject({ implementerTier: implTier });
      },
    );
  });

  describe("acceptance: a blocker comment prevents merge", () => {
    let runId: string, headSha: string;

    it("records the blocker, forces 'changes requested', and blocks the merge", async () => {
      const opened = await openedRun("T-1", "low", {
        "src/sum.js": "module.exports = (a, b) => a - b;\n",
      });
      runId = opened.run.id;
      headSha = opened.headSha;
      provider.enqueue(
        answer({
          outcome: "approved", // inconsistent on purpose: the platform does not trust it
          summary: "sum now subtracts.",
          comments: [
            {
              severity: "blocker",
              category: "correctness",
              path: "src/sum.js",
              line: 1,
              body: "sum subtracts; it must add.",
              suggestion: "module.exports = (a, b) => a + b;",
            },
            {
              severity: "minor",
              category: "readability",
              path: "",
              line: 0,
              body: "Name the parameters.",
              suggestion: "",
            },
          ],
        }),
      );
      await review(runId);
      const { reviews } = await reviewsOf(runId);
      expect(reviews[0]).toMatchObject({ outcome: "changes_requested", status: "completed" });
      expect(reviews[0].comments.map((c: { severity: string }) => c.severity)).toEqual([
        "blocker",
        "minor",
      ]);

      const r = await readiness(runId);
      expect(r.ready).toBe(false);
      expect(r.state).toBe("failure");
      expect(r.blockers.join(" ")).toMatch(/Unresolved: 1 blocker/);
      expect(gh.statuses.at(-1)).toMatchObject({
        sha: headSha,
        state: "failure",
        context: "aiem/quality-gates",
      });
      const [ticket] = await app.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, t.ticket("T-1").id));
      expect(ticket!.status).toBe("changes_requested");

      // Posted on the pull request: the blocker inline at its line, the rest in the body.
      const posted = gh.reviews.at(-1)!;
      expect(posted.comments).toEqual([expect.objectContaining({ path: "src/sum.js", line: 1 })]);
      expect(posted.body).toMatch(/changes requested/);
      expect(posted.body).toContain("Name the parameters.");
    });

    it("only an approver with MFA can waive the blocker, with a reason", async () => {
      const [blocker, minor] = (await reviewsOf(runId)).reviews[0].comments;
      const url = (id: string, how: string) => `/orgs/${t.orgId}/review-comments/${id}/${how}`;
      const fixed = await app.call("POST", url(blocker.id, "resolve"), {
        token: t.owner,
        body: {},
      });
      expect(fixed.status).toBe(403);
      expect(fixed.body.code).toBe("waiver_required");
      expect(
        (await app.call("POST", url(blocker.id, "waive"), { token: viewer, body: { note: "x" } }))
          .status,
      ).toBe(403);
      expect(
        (await app.call("POST", url(blocker.id, "waive"), { token: t.owner, body: { note: "x" } }))
          .body.code,
      ).toBe("mfa_required");
      expect(
        (await app.call("POST", url(blocker.id, "waive"), { token: approverMfa, body: {} })).body
          .code,
      ).toBe("note_required");
      expect((await readiness(runId)).ready).toBe(false);

      const waived = await app.call("POST", url(blocker.id, "waive"), {
        token: approverMfa,
        body: { note: "Intended: this product subtracts." },
      });
      expect(waived.status).toBe(200);
      // The minor comment never blocked; resolving it is ordinary.
      expect(
        (await app.call("POST", url(minor.id, "resolve"), { token: t.owner, body: {} })).status,
      ).toBe(200);
      const r = await readiness(runId);
      expect(r).toMatchObject({ ready: true, state: "success", blockers: [] });
      expect(gh.statuses.at(-1)).toMatchObject({ sha: headSha, state: "success" });
    });

    it("a new round clears the old findings only if it finds nothing blocking", async () => {
      provider.enqueue(
        answer({
          outcome: "changes_requested",
          summary: "Still wrong.",
          comments: [
            {
              severity: "major",
              category: "tests",
              path: "",
              line: 0,
              body: "No test for subtraction.",
              suggestion: "",
            },
          ],
        }),
      );
      await review(runId);
      const r = await readiness(runId);
      expect(r.ready).toBe(false);
      expect(r.blockers.join(" ")).toMatch(/1 major/);
      expect((await reviewsOf(runId)).reviews.map((x: { round: number }) => x.round)).toEqual([
        2, 1,
      ]);
    });
  });

  describe("quality gates from CI check runs", () => {
    it("waits for and enforces CI, refreshed by webhooks", async () => {
      const { run, headSha } = await openedRun("T-2", "low", { "README.md": "ci\n" });
      await review(run.id);
      gh.checks.set(headSha, [
        {
          name: "build",
          status: "in_progress",
          conclusion: null,
          detailsUrl: null,
          app: "github-actions",
        },
      ]);
      expect((await readiness(run.id)).state).toBe("pending");
      gh.checks.set(headSha, [
        {
          name: "build",
          status: "completed",
          conclusion: "failure",
          detailsUrl: "https://ci/1",
          app: "github-actions",
        },
      ]);
      const failed = await readiness(run.id);
      expect(failed).toMatchObject({ ready: false, state: "failure" });
      expect(failed.gates).toContainEqual(
        expect.objectContaining({ key: "ci:build", status: "failed", critical: true }),
      );

      // CI passes; GitHub tells us with a webhook and the gates refresh without anyone asking.
      gh.checks.set(headSha, [
        {
          name: "build",
          status: "completed",
          conclusion: "success",
          detailsUrl: null,
          app: "github-actions",
        },
      ]);
      const payload = JSON.stringify({
        action: "completed",
        installation: { id: 101 },
        check_run: { head_sha: headSha },
      });
      const hook = await fetch(`${app.base}/github/webhooks`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "check_run",
          "x-github-delivery": randomBytes(8).toString("hex"),
          "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(payload).digest("hex")}`,
        },
        body: payload,
      });
      expect(hook.status).toBe(202);
      const stored = await reviewsOf(run.id);
      expect(stored.gates).toContainEqual(
        expect.objectContaining({ key: "ci:build", status: "passed" }),
      );
      expect(gh.statuses.at(-1)).toMatchObject({ sha: headSha, state: "success" });
    });

    it("lets approvers make CI advisory, never dropping the floors", async () => {
      const url = `/orgs/${t.orgId}/projects/${t.projectId}/quality-gates`;
      expect(
        (await app.call("PUT", url, { token: t.owner, body: { ciChecks: "advisory" } })).body.code,
      ).toBe("mfa_required");
      const set = await app.call("PUT", url, {
        token: approverMfa,
        body: { ciChecks: "advisory", blockingSeverities: ["minor"], ignoredChecks: ["flaky"] },
      });
      expect(set.body).toEqual({
        blockingSeverities: ["blocker", "minor"],
        ciChecks: "advisory",
        ignoredChecks: ["flaky"],
        maxFixCycles: 3,
        qa: "required",
        analysis: "advisory",
        build: "advisory",
      });
      expect((await app.call("GET", url, { token: viewer })).body.ciChecks).toBe("advisory");
      await app.call("PUT", url, { token: approverMfa, body: {} }); // back to defaults
    });

    it("keeps working when the App may not set commit statuses", async () => {
      gh.statusesForbidden = true;
      const [first] = await app.db.select().from(ticketRuns).limit(1);
      const r = await readiness(first!.id);
      expect(r.gates.length).toBeGreaterThan(1);
      gh.statusesForbidden = false;
    });

    it("reviews only runs with an open pull request", async () => {
      const [first] = await app.db.select().from(ticketRuns).limit(1);
      await app.db.update(ticketRuns).set({ status: "failed" }).where(eq(ticketRuns.id, first!.id));
      const res = await review(first!.id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("no_pull_request");
      expect((await readiness(first!.id)).ready).toBe(false);
    });
  });
});
