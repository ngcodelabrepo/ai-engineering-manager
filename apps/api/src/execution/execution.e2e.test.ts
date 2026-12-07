import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider } from "../gateway/provider.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";
import { branchFor, detectTestCommand, prBody, resultLine, tail } from "./steps.js";

class LiveFake extends FakeProvider {
  override readonly live: boolean = true;
}

describe("starting ticket runs", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  const sandbox = {
    problem: "Docker is not reachable" as string | null,
    /** Images this "platform" has (MC-1). */
    images: ["aiem/sandbox-typescript:1", "aiem/sandbox-egress:1"],
  };

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop" }]);
    app = await startTestApp({
      githubApp: gh,
      modelProvider: new LiveFake(),
      sandbox: {
        check: async (image = "aiem/sandbox-typescript:1") =>
          sandbox.problem ??
          (sandbox.images.includes(image)
            ? null
            : `image ${image} is missing: run "pnpm sandbox:images"`),
      } as unknown as SandboxRunner,
    });
    t = await projectWithPlan(app);
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  const start = (key: string, body: Record<string, unknown> = {}, token = t.owner) =>
    app.call("POST", `/orgs/${t.orgId}/tickets/${t.ticket(key).id}/runs`, { token, body });

  it("needs a linked repository, a ready ticket and a working sandbox", async () => {
    expect((await start("T-1")).body.code).toBe("no_repository");
    await linkRepository(app, t, 101, 9001);
    expect((await start("T-2")).body.code).toBe("ticket_not_ready");
    const unavailable = await start("T-1");
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.code).toBe("sandbox_unavailable");
  });

  it("refuses a language this platform has no sandbox image for (MC-1)", async () => {
    sandbox.problem = null;
    const url = `/orgs/${t.orgId}/projects/${t.projectId}/repository/language`;
    await app.call("PUT", url, { token: t.mfa, body: { language: "dart" } });
    const refused = await start("T-1");
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({
      code: "language_unsupported",
      message: expect.stringContaining("aiem/sandbox-dart:1 is not built"),
    });
    // Back to what the repository is (nothing recognisable here, so TypeScript).
    await app.call("PUT", url, { token: t.mfa, body: { language: null } });
  });

  it("asks before spending real credits, within the ticket's budget", async () => {
    sandbox.problem = null;
    const estimate = await app.call(
      "GET",
      `/orgs/${t.orgId}/tickets/${t.ticket("T-1").id}/runs/estimate`,
      {
        token: t.owner,
      },
    );
    expect(estimate.body).toMatchObject({
      live: true,
      mode: "agent",
      maxUsd: 1,
      perTicketCapUsd: 5,
    });
    const res = await start("T-1");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("confirm_cost");
    expect(res.body.message).toMatch(/at most US\$1\.00/);
  });

  it("records the allocation and the branch, and marks the ticket in progress", async () => {
    // The in-process runner then fails fast (the stub sandbox cannot open); that is fine here.
    const res = await start("T-1", { confirm: true });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: "queued",
      mode: "agent",
      attempt: 1,
      branch: "ai/t-1/set-up-the-api-service-and-database-sche",
      durable: false,
    });
    // Implementation of a medium ticket: Tier 3 at most (implementers are capped), with fallbacks.
    expect(res.body.model).toMatch(/^anthropic\/claude-(sonnet|opus)-5-5,/);
    await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
    // The stub sandbox cannot open: the run fails with a reason and the ticket is ready again.
    const run = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${res.body.id}`, {
      token: t.owner,
    });
    expect(run.body).toMatchObject({ status: "failed", ticket: { key: "T-1" }, costUsd: 0 });
    expect(run.body.error).toBeTruthy();
    const again = await start("T-1", { confirm: true });
    expect(again.body).toMatchObject({ attempt: 2, branch: expect.stringMatching(/-2$/) });
    await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
    const list = await app.call("GET", `/orgs/${t.orgId}/tickets/${t.ticket("T-1").id}/runs`, {
      token: t.owner,
    });
    expect(list.body.map((r: { attempt: number }) => r.attempt)).toEqual([2, 1]);
  });

  it("only project writers start runs", async () => {
    const viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    await app.call("GET", "/me", { token: viewer });
    await app.call("PUT", `/orgs/${t.orgId}/members`, {
      token: t.owner,
      body: { email: "viewer@example.com", role: "viewer" },
    });
    expect((await start("T-3", {}, viewer)).status).toBe(403);
  });
});

describe("ticket run helpers", () => {
  it("detects the test command from package.json and the lockfile", () => {
    const pkg = (scripts: object, deps: object = {}) =>
      JSON.stringify({ scripts, dependencies: deps });
    expect(detectTestCommand(undefined, [])).toBeNull();
    expect(detectTestCommand(pkg({}), [])).toBeNull();
    expect(
      detectTestCommand(pkg({ test: 'echo "Error: no test specified" && exit 1' }), []),
    ).toBeNull();
    expect(detectTestCommand(pkg({ test: "node --test" }), [])).toBe("npm test");
    expect(detectTestCommand(pkg({ test: "vitest" }, { a: "1" }), ["pnpm-lock.yaml"])).toBe(
      "pnpm install --frozen-lockfile && pnpm test",
    );
    expect(detectTestCommand(pkg({ test: "jest" }, { a: "1" }), ["package-lock.json"])).toBe(
      "npm ci && npm test",
    );
  });

  it("names branches inside the ticket's push prefix", () => {
    expect(branchFor("T-12", "Add: login (OAuth)!", 1)).toBe("ai/t-12/add-login-oauth");
    expect(branchFor("T-12", "Add login", 3)).toBe("ai/t-12/add-login-3");
    expect(branchFor("T-1", "###", 1)).toBe("ai/t-1/change");
  });

  it("reads the runner's result line and caps logs", () => {
    expect(resultLine('noise\nAIEM_RESULT {"status":"a"}\nAIEM_RESULT {"status":"b"}\n')).toEqual({
      status: "b",
    });
    expect(resultLine("nothing")).toBeNull();
    expect(tail("abcdef", 3)).toBe("[...]\ndef");
  });

  it("writes a pull request body with the criteria and the verification", () => {
    const body = prBody({
      ticket: { key: "T-1", title: "X", acceptanceCriteria: ["works"] },
      summary: "Did it.",
      testCommand: "npm test",
      tests: { exitCode: 0, durationMs: 2100 },
      model: "anthropic/claude-sonnet-5-5",
      mode: "agent",
      costUsd: 0.1234,
      runId: "r1",
    });
    expect(body).toContain("- [ ] works");
    expect(body).toContain("`npm test`");
    expect(body).toContain("exit 0 in 2 s");
    expect(body).toContain("US$0.1234");
  });
});
