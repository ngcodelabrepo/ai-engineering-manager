import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tickets } from "../planning/planning.schema.js";
import { ticketRuns } from "./execution.schema.js";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import type { ExecutionConfig } from "./config.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";

/**
 * MA-10 pipeline on real Docker, model calls off (scripted agent, no cost): clone through the
 * git proxy -> change -> the platform runs the tests -> push the ai/ branch -> pull request.
 * Run with `pnpm --filter @aiem/api test:sandbox` (needs `pnpm sandbox:images`).
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);
const problem = await runner.check().catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DOCKER === "1") throw new Error(`needs Docker: ${problem}`);

const REPO = "acme/shop";
const SEED = {
  "package.json": JSON.stringify(
    { name: "shop", private: true, scripts: { test: "node --test", lint: "node lint.js" } },
    null,
    2,
  ),
  "sum.js": "module.exports = (a, b) => a + b;\n",
  // MC-4: the project's lint script (a stand-in that passes).
  "lint.js": 'console.log("lint: no findings");\n',
  "test/sum.test.js":
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst sum = require("../sum.js");\ntest("adds", () => assert.equal(sum(2, 3), 5));\n',
};

describe.skipIf(Boolean(problem))("ticket run in a sandbox (scripted agent)", () => {
  const gh = new FakeGitHub();
  const config: ExecutionConfig = {
    sandboxApiUrl: "",
    allowHosts: [],
    maxTurns: 10,
    timeouts: { prepareMs: 120_000, agentMs: 120_000, testMs: 120_000, pushMs: 120_000 },
    liveLogMs: 50,
  };
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    await gh.start();
    app = await startTestApp(
      { githubApp: gh, sandbox: runner, execution: config },
      { listenHost: "0.0.0.0" },
    );
    // Containers reach this API through their egress proxy at the Docker host's address.
    config.sandboxApiUrl = app.base.replace("127.0.0.1", "host.docker.internal");
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
  });
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  async function run(key: string) {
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

  it("clones, changes, tests, pushes an ai/ branch and opens a pull request", async () => {
    const mainBefore = gh.ref(REPO, "refs/heads/main");
    // MA-15: the log is written while the run works, not only at the end.
    const seenWhileActive: string[] = [];
    const poll = setInterval(() => {
      void app.db
        .select({ status: ticketRuns.status, log: ticketRuns.log })
        .from(ticketRuns)
        .then((rows) => {
          for (const row of rows) {
            if (row.log && ["implementing", "verifying", "pushing"].includes(row.status)) {
              seenWhileActive.push(row.log);
            }
          }
        });
    }, 20);
    const r = await run("T-1").finally(() => clearInterval(poll));
    expect(seenWhileActive.length, "no log seen while the run was active").toBeGreaterThan(0);
    expect(r.log).toContain("$ agent-runner implement");
    expect(r.log).toMatch(/\$ npm test\n[\s\S]*pass 1[\s\S]*\(exit 0\)/);
    expect(r.error ?? null, r.log).toBeNull();
    expect(r).toMatchObject({
      status: "pr_opened",
      mode: "scripted",
      testCommand: "npm test",
      testExitCode: 0,
      changedFiles: ["AIEM_RUNS.md"],
      prNumber: 1,
      costUsd: 0,
    });
    expect(r.branch).toMatch(/^ai\/t-1\//);
    // MB-4: QA ran after the implementation (scripted: no tests invented) and the suite passed again.
    expect(r).toMatchObject({ qaStatus: "passed", qaExitCode: 0, qaFiles: [] });
    expect(r.qaModel).toMatch(/^anthropic\//);
    expect(r.log).toContain("--- QA: tests for the acceptance criteria ---");
    expect(r.testOutput).toMatch(/pass 1/);
    expect(r.implementerRole).toBe("software_developer");
    // MC-4: the project's lint script ran after the tests.
    expect(r).toMatchObject({ analysisStatus: "passed", analysisCommand: "npm run lint" });
    expect(r.log).toMatch(/--- static analysis ---\n\$ npm run lint[\s\S]*\(exit 0\)/);

    const pr = gh.pulls[0]!;
    expect(pr).toMatchObject({
      fullName: REPO,
      head: r.branch,
      base: "main",
      title: expect.stringMatching(/^T-1: /),
    });
    expect(pr.body).toContain("npm test");
    expect(gh.ref(REPO, `refs/heads/${r.branch}`)).toBe(pr.headSha);
    expect(pr.headSha).toBe(r.headSha);
    // Only the ai/ branch changed: main is untouched.
    expect(gh.ref(REPO, "refs/heads/main")).toBe(mainBefore);

    const [ticket] = await app.db
      .select()
      .from(tickets)
      .where(eq(tickets.id, t.ticket("T-1").id));
    // Reviewed automatically right after the PR opened (fake reviewer: approved).
    expect(ticket!.status).toBe("approved");
    const reviews = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/reviews`, { token: t.owner })
    ).body;
    expect(reviews.reviews[0]).toMatchObject({
      status: "completed",
      reviewerRole: "code_reviewer",
    });
    expect(reviews.reviews[0].reviewerTier).toBe(reviews.reviews[0].implementerTier + 1);
    expect(gh.reviews).toHaveLength(1);
    const ready = (
      await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/merge-readiness`, {
        token: t.owner,
      })
    ).body;
    expect(ready).toMatchObject({ ready: true, state: "success" });
    expect(gh.statuses.at(-1)).toMatchObject({
      sha: r.headSha,
      state: "success",
      context: "aiem/quality-gates",
    });
  });

  it("does not push or open a pull request when the tests fail", async () => {
    gh.commit(REPO, "main", { "sum.js": "module.exports = (a, b) => a - b;\n" }, "Break sum");
    await app.db
      .update(tickets)
      .set({ status: "ready" })
      .where(eq(tickets.id, t.ticket("T-2").id));
    const r = await run("T-2");
    expect(r).toMatchObject({ status: "failed", testExitCode: 1 });
    expect(r.error).toMatch(/tests failed/);
    expect(r.testOutput).toMatch(/fail 1/);
    expect(gh.ref(REPO, `refs/heads/${r.branch}`)).toBeNull();
    expect(gh.pulls).toHaveLength(1);
    const [ticket] = await app.db
      .select()
      .from(tickets)
      .where(eq(tickets.id, t.ticket("T-2").id));
    expect(ticket!.status).toBe("ready");
  });

  it("MC-4: required analysis with findings keeps the pull request from merging", async () => {
    gh.commit(
      REPO,
      "main",
      {
        "sum.js": "module.exports = (a, b) => a + b;\n",
        "lint.js": 'console.error("sum.js:1 unused variable"); process.exit(1);\n',
      },
      "Restore sum; strict lint",
    );
    const gates = `/orgs/${t.orgId}/projects/${t.projectId}/quality-gates`;
    await app.call("PUT", gates, { token: t.mfa, body: { analysis: "required" } });
    try {
      await app.db
        .update(tickets)
        .set({ status: "ready" })
        .where(eq(tickets.id, t.ticket("T-2").id));
      const r = await run("T-2");
      // Findings do not stop the pull request; they block it and go to the fix loop.
      expect(r).toMatchObject({
        status: "pr_opened",
        analysisStatus: "failed",
        analysisCommand: "npm run lint",
        analysisExitCode: 1,
      });
      expect(r.analysisOutput).toContain("sum.js:1 unused variable");
      const ready = (
        await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/merge-readiness`, {
          token: t.owner,
        })
      ).body;
      expect(ready.ready).toBe(false);
      expect(ready.blockers).toContainEqual(
        expect.stringMatching(/^Static analysis: npm run lint/),
      );
    } finally {
      await app.call("PUT", gates, { token: t.mfa, body: {} });
    }
  });

  it("leaves no sandbox behind", async () => {
    const f = encodeURIComponent(JSON.stringify({ label: ["dev.aiem.sandbox=1"] }));
    expect(await docker.call<unknown[]>("GET", `/containers/json?all=1&filters=${f}`)).toEqual([]);
  });
});
