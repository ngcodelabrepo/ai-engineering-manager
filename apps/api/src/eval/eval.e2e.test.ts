import { ConflictException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllocationService } from "../allocation/allocation.service.js";
import { fixCycles, ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider } from "../gateway/provider.js";
import { tickets } from "../planning/planning.schema.js";
import { ReviewService } from "../review/review.service.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { users } from "../db/schema.js";
import { evalRuns } from "./eval.schema.js";
import { EvalService } from "./eval.service.js";
import type { EvalCaseExecutor } from "./executor.js";

class LiveFake extends FakeProvider {
  override readonly live: boolean = true;
}

type Outcome = "clean" | "one_fix" | "red" | "no_pr" | "refused";
const REPO = { fullName: "acme/sample", installationId: 101, repositoryId: 9001 };
const SEED = {
  "package.json": JSON.stringify({ name: "sample", scripts: { test: "node --test" } }),
};

/**
 * MA-14 harness without spending anything: a stand-in executor produces each case's outcome the
 * way a real ticket run records it (pull request, test result, independent review, fix cycles),
 * and the harness scores what the pipeline recorded.
 */
// Each simulated evaluation runs its cases through the whole pipeline (about 2 s
// for five cases on a 2-core machine), and one test runs three of them.
describe("evaluation harness", { timeout: 30_000 }, () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let orgId: string, owner: string, mfa: string, projectId: string;
  let outcomes: Outcome[] = [];
  let model = "anthropic/claude-sonnet-5-5";
  let n = 0;
  let branches = 0;

  const executor: EvalCaseExecutor = {
    run: async ({ orgId: org, ticketId }) => {
      const outcome = outcomes[n++ % outcomes.length]!;
      if (outcome === "refused") {
        throw new ConflictException({ code: "budget_exceeded", message: "Budget spent." });
      }
      const [ticket] = await app.db.select().from(tickets).where(eq(tickets.id, ticketId));
      const branch = `ai/${ticket!.key.toLowerCase()}/change-${++branches}`;
      const base = {
        orgId: org,
        projectId,
        ticketId,
        attempt: 1,
        mode: "agent",
        model: `${model},anthropic/claude-opus-5-5`,
        branch,
      };
      if (outcome === "no_pr") {
        const [run] = await app.db
          .insert(ticketRuns)
          .values({ ...base, status: "failed", error: "The agent made no change." })
          .returning();
        return run!.id;
      }
      const headSha = gh.commit(REPO.fullName, branch, { [`f${branches}.js`]: "x\n" }, "change");
      const pr = await gh.createPullRequest(REPO.installationId, REPO.repositoryId, REPO.fullName, {
        title: ticket!.key,
        head: branch,
        base: "main",
        body: "",
      });
      // What the platform recorded when it chose the implementer (the reviewer is one tier up).
      const alloc = await app
        .get<AllocationService>(AllocationService)
        .allocate(
          org,
          { responsibility: "feature_implementation", complexity: "low" },
          { type: "ticket", id: ticketId },
        );
      const [run] = await app.db
        .insert(ticketRuns)
        .values({
          ...base,
          allocationId: alloc.id,
          status: "pr_opened",
          testCommand: "npm test",
          testExitCode: outcome === "red" ? 1 : 0,
          headSha,
          prNumber: pr.number,
          prUrl: pr.url,
        })
        .returning();
      const rv = await app.call("POST", `/orgs/${org}/ticket-runs/${run!.id}/reviews`, {
        token: owner,
        body: { confirm: true },
      });
      expect(rv.status, JSON.stringify(rv.body)).toBe(202);
      await app.get<ReviewService>(ReviewService).last;
      if (outcome === "one_fix") {
        await app.db.insert(fixCycles).values({
          ticketRunId: run!.id,
          cycle: 1,
          trigger: "review",
          status: "pushed",
          addressing: {},
        });
      }
      return run!.id;
    },
  };

  const service = () => app.get<EvalService>(EvalService);
  const startEval = (token: string, body: Record<string, unknown>) =>
    app.call("POST", `/orgs/${orgId}/evals`, { token, body });
  async function evaluate(o: Outcome[], m: string) {
    outcomes = o;
    model = m;
    n = 0;
    const res = await startEval(mfa, { suite: "sample-todo", confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await service().last;
    return (await app.call("GET", `/orgs/${orgId}/evals/${res.body.id}`, { token: owner })).body;
  }

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "sample", files: SEED }]);
    app = await startTestApp({
      githubApp: gh,
      modelProvider: new LiveFake(),
      sandbox: { check: async () => null } as unknown as SandboxRunner,
      evalExecutor: executor,
    });
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    await app.call("GET", "/me", { token: owner });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "Org", slug: "org" } }))
      .body.id;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("sets up a dedicated project and refuses to start until it is ready", async () => {
    expect((await startEval(mfa, { suite: "nope" })).status).toBe(404);
    expect((await startEval(mfa, { suite: "sample-todo" })).body.code).toBe("no_suite_project");
    const setUp = await app.call("POST", `/orgs/${orgId}/eval-suites/sample-todo/project`, {
      token: owner,
    });
    expect(setUp.body.created).toBe(true);
    projectId = setUp.body.projectId;
    const again = await app.call("POST", `/orgs/${orgId}/eval-suites/sample-todo/project`, {
      token: owner,
    });
    expect(again.body).toEqual({ projectId, created: false });
    expect((await startEval(mfa, { suite: "sample-todo" })).body.code).toBe("no_repository");
    await linkRepository(app, { mfa, orgId, projectId }, 101, 9001);

    const suites = (await app.call("GET", `/orgs/${orgId}/eval-suites`, { token: owner })).body;
    expect(suites[0]).toMatchObject({
      id: "sample-todo",
      role: "backend_developer",
      projectId,
      repositoryLinked: "acme/sample",
      estimate: { live: true, mode: "agent", cases: 5, maxUsd: 10 },
    });
    // MC-6: language suites, each scored for its implementer role.
    expect(suites.map((x: { id: string; role: string }) => [x.id, x.role])).toEqual(
      expect.arrayContaining([
        ["sample-flutter", "flutter_developer"],
        ["sample-python", "software_developer"],
      ]),
    );
  });

  it("is started by hand: owner with MFA, after confirming the cost", async () => {
    expect((await startEval(owner, { suite: "sample-todo" })).body.code).toBe("mfa_required");
    const cost = await startEval(mfa, { suite: "sample-todo" });
    expect(cost.status).toBe(409);
    expect(cost.body.code).toBe("confirm_cost");
    expect(cost.body.message).toMatch(/monthly cap of US\$10\.00/);
    expect(await app.db.select().from(evalRuns)).toHaveLength(0);
  });

  it("scores each case from what the pipeline recorded and stores the score per role and model", async () => {
    const run = await evaluate(
      ["clean", "clean", "one_fix", "red", "no_pr"],
      "anthropic/claude-sonnet-5-5",
    );
    expect(run.status).toBe("completed");
    expect(
      run.cases.map((c: { caseKey: string; status: string; score: number }) => [
        c.caseKey,
        c.status,
        c.score,
      ]),
    ).toEqual([
      ["T-1", "passed", 1],
      ["T-2", "passed", 1],
      ["T-3", "passed", 0.85],
      ["T-4", "partial", 0.25],
      ["T-5", "failed", 0],
    ]);
    expect(run.score).toBeCloseTo(0.62, 5);
    expect(run.scores).toEqual([
      expect.objectContaining({
        suite: "sample-todo",
        role: "backend_developer",
        model: "anthropic/claude-sonnet-5-5",
        mode: "agent",
        cases: 5,
        passed: 3,
        baselineScore: null,
        regression: false,
      }),
    ]);
    // Evaluation pull requests never wait for an approver.
    const pending = await app.call("GET", `/orgs/${orgId}/merge-requests`, { token: owner });
    expect(pending.body).toEqual([]);
  });

  it("alerts on a drop of more than 10% for the same role and model, not otherwise", async () => {
    // 0.62 -> 0.59: a 4.8% drop, no alert.
    const small = await evaluate(
      ["clean", "one_fix", "one_fix", "red", "no_pr"],
      "anthropic/claude-sonnet-5-5",
    );
    expect(small.scores[0]).toMatchObject({
      baselineScore: expect.closeTo(0.62, 5),
      regression: false,
    });
    expect(small.scores[0].changePct).toBeCloseTo(-4.8, 1);
    // A different model has its own series: no baseline, no alert.
    const other = await evaluate(
      ["red", "red", "red", "red", "refused"],
      "anthropic/claude-haiku-5-5",
    );
    expect(other.scores).toEqual([
      expect.objectContaining({
        model: "anthropic/claude-haiku-5-5",
        cases: 4,
        score: 0.25,
        baselineScore: null,
        regression: false,
      }),
    ]);
    // A case that never started (budget spent) fails the run but is no model's fault.
    expect(other.cases[4]).toMatchObject({
      status: "failed",
      score: 0,
      model: null,
      detail: "Did not start: Budget spent.",
    });
    expect(other.score).toBeCloseTo(0.2, 5);
    // 0.59 -> 0.45 on the first model: a 23.7% drop, alert.
    const big = await evaluate(
      ["clean", "clean", "red", "no_pr", "no_pr"],
      "anthropic/claude-sonnet-5-5",
    );
    expect(big.scores[0]).toMatchObject({
      regression: true,
      baselineScore: expect.closeTo(0.59, 5),
    });

    const alerts = (await app.call("GET", `/orgs/${orgId}/eval-alerts`, { token: owner })).body;
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ evalRunId: big.id, model: "anthropic/claude-sonnet-5-5" });
    const audit = (await app.call("GET", `/orgs/${orgId}/audit`, { token: owner })).body;
    const actions = (audit.events ?? audit).map((e: { action: string }) => e.action);
    expect(actions).toContain("eval.regression");
    // MB-1: the owner is told.
    const box = (await app.call("GET", "/me/notifications", { token: owner })).body;
    expect(box.items).toContainEqual(
      expect.objectContaining({
        kind: "eval_regression",
        title: "Evaluation regression: sample-todo",
        link: `/orgs/${orgId}/evals/${big.id}`,
      }),
    );

    const history = (
      await app.call("GET", `/orgs/${orgId}/eval-scores?suite=sample-todo`, { token: owner })
    ).body;
    expect(history).toHaveLength(4);

    // Owner acknowledges; the alert closes.
    const ack = await app.call("POST", `/orgs/${orgId}/eval-scores/${alerts[0].id}/acknowledge`, {
      token: owner,
    });
    expect(ack.status).toBe(200);
    expect((await app.call("GET", `/orgs/${orgId}/eval-alerts`, { token: owner })).body).toEqual(
      [],
    );
    expect(
      (
        await app.call("POST", `/orgs/${orgId}/eval-scores/${alerts[0].id}/acknowledge`, {
          token: owner,
        })
      ).status,
    ).toBe(400);
  });

  it("marks an evaluation left running by a previous process as interrupted", async () => {
    const [row] = await app.db
      .insert(evalRuns)
      .values({
        orgId,
        projectId,
        planId: projectId,
        suite: "sample-todo",
        mode: "agent",
        triggeredBy: (await app.db.select().from(users).limit(1))[0]!.id,
      })
      .returning();
    expect((await startEval(mfa, { suite: "sample-todo", confirm: true })).body.code).toBe(
      "eval_running",
    );
    await service().onModuleInit();
    const [after] = await app.db.select().from(evalRuns).where(eq(evalRuns.id, row!.id));
    expect(after!.status).toBe("interrupted");
  });
});
