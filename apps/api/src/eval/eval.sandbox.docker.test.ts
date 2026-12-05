import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutionConfig } from "../execution/config.js";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { EvalService } from "./eval.service.js";

/**
 * MA-14 on real Docker with model calls off: the real executor runs every case of the
 * "sample-todo" suite as an ordinary ticket run (scripted agent, no cost), waits for each run's
 * process to finish, and the harness stores scores. Proves the pipeline wiring, not model quality.
 */
vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });
const runner = new SandboxRunner(new DockerClient(), []);
const problem = await runner.check().catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DOCKER === "1") throw new Error(`needs Docker: ${problem}`);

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

describe.skipIf(Boolean(problem))("evaluation suite on the sandbox (scripted, free)", () => {
  const gh = new FakeGitHub();
  const config: ExecutionConfig = {
    sandboxApiUrl: "",
    allowHosts: [],
    maxTurns: 10,
    timeouts: { prepareMs: 120_000, agentMs: 120_000, testMs: 120_000, pushMs: 120_000 },
  };
  let app: Awaited<ReturnType<typeof startTestApp>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "sample", files: sampleRepo() }]);
    await gh.start();
    app = await startTestApp(
      { githubApp: gh, sandbox: runner, execution: config },
      { listenHost: "0.0.0.0" },
    );
    config.sandboxApiUrl = app.base.replace("127.0.0.1", "host.docker.internal");
  });
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("runs every case through the real pipeline and stores the scores", async () => {
    const owner = await app.token("auth0|owner", { email: "owner@example.com" });
    const mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    await app.call("GET", "/me", { token: owner });
    const orgId = (
      await app.call("POST", "/orgs", { token: owner, body: { name: "Org", slug: "org" } })
    ).body.id;
    const { projectId } = (
      await app.call("POST", `/orgs/${orgId}/eval-suites/sample-todo/project`, { token: owner })
    ).body;
    await linkRepository(app, { mfa, orgId, projectId }, 101, 9001);

    // Model calls are off: scripted runs, nothing to confirm.
    const res = await app.call("POST", `/orgs/${orgId}/evals`, {
      token: mfa,
      body: { suite: "sample-todo" },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.mode).toBe("scripted");
    await app.get<EvalService>(EvalService).last;

    const run = (await app.call("GET", `/orgs/${orgId}/evals/${res.body.id}`, { token: owner }))
      .body;
    expect(run.status, run.error).toBe("completed");
    expect(run.cases).toHaveLength(5);
    for (const c of run.cases) {
      expect(c.ticketRunId, c.detail).toBeTruthy();
      expect(c.model).toBe("scripted");
      expect(["passed", "partial", "failed"]).toContain(c.status);
    }
    expect(run.scores).toEqual([
      expect.objectContaining({
        role: "backend_developer",
        model: "scripted",
        mode: "scripted",
        cases: 5,
      }),
    ]);
    // Every case ran one after another, each to the end of its fix loop.
    const pending = await app.call("GET", `/orgs/${orgId}/merge-requests`, { token: owner });
    expect(pending.body).toEqual([]);
  });
});
