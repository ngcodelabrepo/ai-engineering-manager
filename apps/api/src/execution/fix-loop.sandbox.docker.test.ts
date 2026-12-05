import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../gateway/provider.js";
import { tickets } from "../planning/planning.schema.js";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import type { ExecutionConfig } from "./config.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";
import { ExecutionActivitiesService } from "./execution.activities.js";
import { fixCycles, ticketRuns } from "./execution.schema.js";

/**
 * MA-12 on real Docker, model calls off (scripted agent): the fix loop pushes fixes to the same
 * pull request, a new review round follows each one, and after N failed cycles the ticket is
 * Blocked with a summary. Run with `pnpm --filter @aiem/api test:sandbox`.
 */
vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);
const problem = await runner.check().catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DOCKER === "1") throw new Error(`needs Docker: ${problem}`);

const REPO = "acme/shop";
const SEED = {
  "package.json": JSON.stringify({ name: "shop", private: true, scripts: { test: "node --test" } }),
  "sum.js": "module.exports = (a, b) => a + b;\n",
  "test/sum.test.js":
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst sum = require("../sum.js");\ntest("adds", () => assert.equal(sum(2, 3), 5));\n',
};
const reviewer = (outcome: string, comments: object[]) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({ outcome, summary: `Review: ${outcome}.`, comments }),
    },
  ],
  stopReason: "end_turn",
  usage: { inputTokens: 2000, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 },
});
const BLOCKER = {
  severity: "blocker",
  category: "correctness",
  path: "AIEM_RUNS.md",
  line: 1,
  body: "This file must not be part of the change.",
  suggestion: "",
};

describe.skipIf(Boolean(problem))("fix loop in a sandbox (scripted agent)", () => {
  const gh = new FakeGitHub();
  const provider = new FakeProvider();
  const config: ExecutionConfig = {
    sandboxApiUrl: "",
    allowHosts: [],
    maxTurns: 10,
    timeouts: { prepareMs: 120_000, agentMs: 120_000, testMs: 120_000, pushMs: 120_000 },
  };
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    await gh.start();
    app = await startTestApp(
      { githubApp: gh, modelProvider: provider, sandbox: runner, execution: config },
      { listenHost: "0.0.0.0" },
    );
    config.sandboxApiUrl = app.base.replace("127.0.0.1", "host.docker.internal");
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    // N = 2 fix cycles for this project.
    const set = await app.call("PUT", `/orgs/${t.orgId}/projects/${t.projectId}/quality-gates`, {
      token: t.mfa,
      body: { maxFixCycles: 2 },
    });
    expect(set.body.maxFixCycles).toBe(2);
  });
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  async function run(key: string) {
    await app.db
      .update(tickets)
      .set({ status: "ready" })
      .where(eq(tickets.id, t.ticket(key).id));
    const res = await app.call("POST", `/orgs/${t.orgId}/tickets/${t.ticket(key).id}/runs`, {
      token: t.owner,
      body: {},
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
    return (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${res.body.id}`, { token: t.owner })
    ).body;
  }
  const ticketStatus = async (key: string) =>
    (
      await app.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, t.ticket(key).id))
    )[0]!.status;

  it("acceptance: after N failed cycles the ticket is Blocked with a summary", async () => {
    // Every review round finds the same blocker: round 1, then after fix 1, then after fix 2.
    for (let i = 0; i < 3; i++) provider.enqueue(reviewer("changes_requested", [BLOCKER]));
    const r = await run("T-1");

    expect(r.status).toBe("pr_opened");
    expect(await ticketStatus("T-1")).toBe("blocked");
    expect(r.escalatedAt).toBeTruthy();
    expect(r.escalation).toContain(
      "needs a person: the quality gates still fail after 2 fix cycles.",
    );
    expect(r.escalation).toContain(
      "**blocker** `AIEM_RUNS.md:1`: This file must not be part of the change.",
    );
    expect(r.escalation).toMatch(
      /1\. Fixing review findings: pushed [0-9a-f]{7}, tests passed; review: changes requested/,
    );
    expect(r.escalation).toMatch(
      /2\. Fixing review findings: pushed [0-9a-f]{7}, tests passed; review: changes requested/,
    );

    // Each cycle pushed to the same branch and pull request; three review rounds ran.
    expect(r.fixCycles.map((c: { cycle: number; status: string }) => [c.cycle, c.status])).toEqual([
      [1, "pushed"],
      [2, "pushed"],
    ]);
    expect(gh.ref(REPO, `refs/heads/${r.branch}`)).toBe(r.headSha);
    expect(r.fixCycles[1].headShaAfter).toBe(r.headSha);
    expect(gh.pulls.filter((p) => p.head === r.branch)).toHaveLength(1);
    const reviews = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/reviews`, { token: t.owner })
    ).body;
    expect(reviews.reviews.map((x: { round: number }) => x.round)).toEqual([3, 2, 1]);
    // The fix prompt carried the finding.
    expect(r.fixCycles[0].addressing.comments[0].body).toBe(BLOCKER.body);

    // People watching the PR see the escalation; merging stays blocked.
    expect(gh.reviews.at(-1)!.body).toMatch(/^### Escalated to a person/);
    const ready = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/merge-readiness`, {
        token: t.owner,
      })
    ).body;
    expect(ready.ready).toBe(false);

    // A person takes over: unblocking makes the ticket ready again.
    const unblocked = await app.call(
      "POST",
      `/orgs/${t.orgId}/tickets/${t.ticket("T-1").id}/unblock`,
      {
        token: t.owner,
      },
    );
    expect(unblocked.body.status).toBe("ready");
  });

  it("stops as soon as a fix is approved", async () => {
    provider.enqueue(reviewer("changes_requested", [BLOCKER]));
    provider.enqueue(reviewer("approved", []));
    const r = await run("T-2");
    expect(r.escalatedAt).toBeNull();
    expect(r.fixCycles).toHaveLength(1);
    expect(await ticketStatus("T-2")).toBe("approved");
    const ready = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/merge-readiness`, {
        token: t.owner,
      })
    ).body;
    expect(ready).toMatchObject({ ready: true, state: "success" });
  });

  it("MB-4: failing QA tests go to the implementer, and the QA gate passes after the fix", async () => {
    provider.enqueue(reviewer("approved", []));
    const r = await run("T-3");
    expect(r).toMatchObject({ status: "pr_opened", qaStatus: "passed" });
    // QA found a gap: its test fails against the implementation.
    await app.db
      .update(ticketRuns)
      .set({
        qaStatus: "failed",
        qaExitCode: 1,
        qaFiles: ["test/qa.test.js"],
        qaOutput: "not ok 1 - criterion 2: rejects empty titles",
      })
      .where(eq(ticketRuns.id, r.id));
    const acts = app.get<ExecutionActivitiesService>(ExecutionActivitiesService);
    const input = { orgId: t.orgId, runId: r.id };
    const gates = async () =>
      (
        await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/merge-readiness`, {
          token: t.owner,
        })
      ).body as { ready: boolean; gates: { key: string; status: string }[] };
    expect((await gates()).gates.find((g) => g.key === "qa")?.status).toBe("failed");

    const next = await acts.nextStep(input);
    expect(next).toEqual({ action: "fix", cycle: 1, trigger: "qa" });
    provider.enqueue(reviewer("approved", []));
    expect(await acts.fixCycle({ input, cycle: 1, trigger: "qa" })).toBe("pushed");

    const [cycle] = await app.db.select().from(fixCycles).where(eq(fixCycles.ticketRunId, r.id));
    expect(cycle).toMatchObject({ trigger: "qa", status: "pushed" });
    expect(cycle!.addressing).toMatchObject({
      qaFailure: {
        files: ["test/qa.test.js"],
        output: expect.stringContaining("rejects empty titles"),
      },
    });
    const after = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}`, { token: t.owner })
    ).body;
    expect(after).toMatchObject({ qaStatus: "passed", qaExitCode: 0 });
    expect(await acts.nextStep(input)).toMatchObject({ action: "done" });
    const ready = await gates();
    expect(ready.gates.find((g) => g.key === "qa")?.status).toBe("passed");
    expect(ready.ready).toBe(true);
  });
});
