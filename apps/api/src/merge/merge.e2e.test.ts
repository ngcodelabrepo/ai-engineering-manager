import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider } from "../gateway/provider.js";
import { tickets } from "../planning/planning.schema.js";
import { ReviewService } from "../review/review.service.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };
const BLOCKER = {
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({
        outcome: "changes_requested",
        summary: "Wrong.",
        comments: [
          {
            severity: "blocker",
            category: "correctness",
            path: "",
            line: 0,
            body: "Broken.",
            suggestion: "",
          },
        ],
      }),
    },
  ],
  stopReason: "end_turn",
  usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
};

describe("merge service (Supervised mode)", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  let approverMfa: string, adminMfa: string;

  const reviewed = async (key: string, files: Record<string, string>) => {
    const opened = await openedRun(app, gh, t, REPO, key, files);
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${opened.run.id}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    return opened;
  };
  const requestsOf = async (runId: string) =>
    (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/merge-requests`, {
        token: t.owner,
      })
    ).body as {
      id: string;
      status: string;
      headSha: string;
      error: string | null;
      decidedBy: string | null;
      mergeCommitSha: string | null;
    }[];
  const act = (id: string, how: "approve" | "reject" | "retry", token: string, note = "") =>
    app.call("POST", `/orgs/${t.orgId}/merge-requests/${id}/${how}`, { token, body: { note } });
  const statusOf = async (key: string) =>
    (
      await app.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, t.ticket(key).id))
    )[0]!.status;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({ githubApp: gh, modelProvider: provider });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    approverMfa = await app.token("auth0|approver", {
      email: "approver@example.com",
      amr: ["mfa"],
    });
    adminMfa = await app.token("auth0|admin", { email: "admin@example.com", amr: ["mfa"] });
    for (const tok of [approverMfa, adminMfa]) await app.call("GET", "/me", { token: tok });
    for (const [email, role] of [
      ["approver@example.com", "approver"],
      ["admin@example.com", "admin"],
    ]) {
      await app.call("PUT", `/orgs/${t.orgId}/members`, { token: t.owner, body: { email, role } });
    }
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  describe("acceptance: merges only with gates green and approval recorded", () => {
    it("raises no approval request while a gate fails, and never merges on its own", async () => {
      provider.enqueue(BLOCKER);
      const { run } = await reviewed("T-3", { "x.js": "1\n" });
      expect(await requestsOf(run.id)).toEqual([]);
      expect(gh.mergeAttempts).toEqual([]);
    });

    it("merges the approved commit after an approver's MFA approval", async () => {
      const mainBefore = gh.ref(REPO.fullName, "refs/heads/main");
      const { run, headSha, branch } = await reviewed("T-1", {
        "feature.js": "module.exports = 1;\n",
      });
      const [req] = await requestsOf(run.id);
      expect(req).toMatchObject({ status: "pending", headSha });
      // Gates are green, yet nothing merges until a person approves.
      expect(gh.mergeAttempts).toEqual([]);
      expect(gh.ref(REPO.fullName, "refs/heads/main")).toBe(mainBefore);

      expect((await act(req!.id, "approve", t.owner)).body.code).toBe("mfa_required");
      expect((await act(req!.id, "approve", adminMfa)).status).toBe(403); // admins cannot approve merges
      const merged = await act(req!.id, "approve", approverMfa, "Looks good.");
      expect(merged.status).toBe(200);
      expect(merged.body).toMatchObject({ status: "merged", note: "Looks good." });
      expect(merged.body.decidedBy).toBeTruthy();

      // On the default branch, exactly the approved commit, squashed.
      const mainAfter = gh.ref(REPO.fullName, "refs/heads/main");
      expect(merged.body.mergeCommitSha).toBe(mainAfter);
      expect(gh.mergeAttempts).toEqual([
        { number: run.prNumber, sha: headSha, method: "squash", result: "merged" },
      ]);
      expect(gh.ref(REPO.fullName, `refs/heads/${branch}`)).toBeNull(); // ai/ branch cleaned up

      const [after] = await app.db.select().from(ticketRuns).where(eq(ticketRuns.id, run.id));
      expect(after!.status).toBe("merged");
      expect(await statusOf("T-1")).toBe("merged");
      expect(await statusOf("T-2")).toBe("ready"); // waited only on T-1
      expect((await act(req!.id, "approve", approverMfa)).body.code).toBe("not_pending");

      const audit = await app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner });
      const actions = (audit.body.items ?? audit.body).map((e: { action: string }) => e.action);
      expect(actions).toEqual(
        expect.arrayContaining(["merge.requested", "merge.approved", "merge.completed"]),
      );
    });

    it("an approval never carries over to commits nobody approved", async () => {
      const { run, branch, headSha } = await reviewed("T-2", { "two.js": "2\n" });
      const [req] = await requestsOf(run.id);
      // Someone pushes to the branch after the approval request: GitHub's head moves.
      gh.commit(REPO.fullName, branch, { "sneaky.js": "evil()\n" }, "Unreviewed change");
      const res = await act(req!.id, "approve", approverMfa);
      expect(res.body).toMatchObject({
        status: "superseded",
        error: "the pull request has commits that were not approved",
      });
      expect(gh.mergeAttempts.filter((a) => a.sha === headSha)).toEqual([]);
      expect(await statusOf("T-2")).not.toBe("merged");
    });
  });

  describe("acceptance: never bypasses branch protection", () => {
    it("records GitHub's refusal on a protected branch, tries no other way, and merges once protection is satisfied", async () => {
      gh.protect(REPO.fullName, "main", { requiredStatusChecks: ["ci/build"] });
      const rulesBefore = JSON.stringify([...gh.protection]);
      const mainBefore = gh.ref(REPO.fullName, "refs/heads/main");
      await app.db
        .update(tickets)
        .set({ status: "ready" })
        .where(eq(tickets.id, t.ticket("T-3").id));
      const { run, headSha } = await reviewed("T-3", { "three.js": "3\n" });
      const [req] = (await requestsOf(run.id)).filter((r) => r.status === "pending");

      const refused = await act(req!.id, "approve", approverMfa);
      expect(refused.body.status).toBe("refused");
      expect(refused.body.error).toMatch(
        /GitHub refused the merge: .*required status check "ci\/build" is expected/,
      );
      // One attempt, through GitHub's merge API, for the approved commit; nothing else tried.
      expect(gh.mergeAttempts.filter((a) => a.sha === headSha)).toEqual([
        {
          number: run.prNumber,
          sha: headSha,
          method: "squash",
          result: expect.stringMatching(/^405 /),
        },
      ]);
      expect(gh.ref(REPO.fullName, "refs/heads/main")).toBe(mainBefore);
      expect(JSON.stringify([...gh.protection])).toBe(rulesBefore); // protection untouched
      expect(await statusOf("T-3")).not.toBe("merged");

      // A protection rule the platform cannot satisfy keeps refusing: still no bypass.
      gh.protect(REPO.fullName, "main", {
        requiredStatusChecks: ["ci/build"],
        requiredApprovingReviews: 1,
      });
      gh.checks.set(headSha, [
        {
          name: "ci/build",
          status: "completed",
          conclusion: "success",
          detailsUrl: null,
          app: "ci",
        },
      ]);
      const again = await act(req!.id, "retry", approverMfa);
      expect(again.body).toMatchObject({
        status: "refused",
        error: expect.stringMatching(/approving review is required/),
      });
      expect(gh.ref(REPO.fullName, "refs/heads/main")).toBe(mainBefore);

      // The repository's owners satisfy protection on GitHub; the platform's retry then merges.
      gh.protect(REPO.fullName, "main", { requiredStatusChecks: ["ci/build"] });
      const merged = await act(req!.id, "retry", approverMfa);
      expect(merged.body.status).toBe("merged");
      expect(gh.ref(REPO.fullName, "refs/heads/main")).toBe(merged.body.mergeCommitSha);
      expect(gh.mergeAttempts.filter((a) => a.sha === headSha).map((a) => a.method)).toEqual([
        "squash",
        "squash",
        "squash",
      ]);
    });
  });

  it("lets an approver reject with a reason; the ticket waits for a person", async () => {
    const t1 = t.ticket("T-1").id;
    await app.db.update(tickets).set({ status: "ready" }).where(eq(tickets.id, t1));
    const { run } = await reviewed("T-1", { "four.js": "4\n" });
    const [req] = (await requestsOf(run.id)).filter((r) => r.status === "pending");
    expect((await act(req!.id, "reject", approverMfa)).body.code).toBe("note_required");
    const res = await act(req!.id, "reject", approverMfa, "Not what the product needs.");
    expect(res.body).toMatchObject({ status: "rejected", note: "Not what the product needs." });
    expect(await statusOf("T-1")).toBe("blocked");
    const pending = await app.call("GET", `/orgs/${t.orgId}/merge-requests?status=pending`, {
      token: t.owner,
    });
    expect(pending.body.find((r: { id: string }) => r.id === req!.id)).toBeUndefined();
  });
});
