import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { GO_SAMPLE, PYTHON_SAMPLE } from "../test/language-samples.js";
import { startTestApp } from "../test/test-app.js";
import type { ExecutionConfig } from "./config.js";
import { LANGUAGE_PROFILES, type Language } from "./languages.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";

/**
 * MC-3: scripted ticket runs (model calls off) on Python and Go repositories, on real Docker.
 * Each project is detected, runs in its language's image with only its package hosts, and
 * passes its tests. Needs `pnpm sandbox:images:all` (or the base plus python and go).
 */
vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);

const CASES: {
  language: Language;
  files: Record<string, string>;
  command: string;
  passed: RegExp;
  analysis: string;
}[] = [
  {
    language: "python",
    files: PYTHON_SAMPLE,
    command: "python -m pip install -r requirements.txt && python -m pytest",
    passed: /2 passed/,
    analysis: "ruff check --no-cache .",
  },
  {
    language: "go",
    files: GO_SAMPLE,
    command: "go test ./...",
    passed: /^ok\s+example\.com\/calc/m,
    analysis: "go vet ./...",
  },
];

for (const c of CASES) {
  const profile = LANGUAGE_PROFILES[c.language];
  const problem = await runner.check(profile.image).catch((e: Error) => e.message);
  if (problem && process.env.AIEM_REQUIRE_LANGUAGE_IMAGES === "1") {
    throw new Error(`the ${profile.label} run test needs the image: ${problem}`);
  }

  describe.skipIf(Boolean(problem))(`${profile.label} ticket run in a sandbox (MC-3)`, () => {
    const gh = new FakeGitHub();
    const config: ExecutionConfig = {
      sandboxApiUrl: "",
      // Unset: the run gets its language profile's package hosts.
      allowHosts: undefined,
      maxTurns: 10,
      timeouts: { prepareMs: 120_000, agentMs: 120_000, testMs: 300_000, pushMs: 120_000 },
      liveLogMs: 50,
    };
    let app: Awaited<ReturnType<typeof startTestApp>>;
    let t: Awaited<ReturnType<typeof projectWithPlan>>;

    beforeAll(async () => {
      gh.addInstallation(101, "acme", [{ id: 9001, name: "calc", files: c.files }]);
      await gh.start();
      app = await startTestApp(
        { githubApp: gh, sandbox: runner, execution: config },
        { listenHost: "0.0.0.0" },
      );
      config.sandboxApiUrl = app.base.replace("127.0.0.1", "host.docker.internal");
      t = await projectWithPlan(app);
      await linkRepository(app, t, 101, 9001);
    });
    afterAll(async () => {
      await app?.close();
      await gh.stop();
    });

    it("detects the language, passes its tests and opens a pull request", async () => {
      const repo = await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/repository`, {
        token: t.owner,
      });
      expect(repo.body).toMatchObject({ language: c.language, languageSource: "detected" });

      const res = await app.call("POST", `/orgs/${t.orgId}/tickets/${t.ticket("T-1").id}/runs`, {
        token: t.owner,
        body: {},
      });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
      const r = (
        await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${res.body.id}`, { token: t.owner })
      ).body;

      expect(r.error ?? null, r.log).toBeNull();
      expect(r.log).toContain(`language: ${profile.label} (${profile.image})`);
      expect(r).toMatchObject({
        status: "pr_opened",
        mode: "scripted",
        testCommand: c.command,
        testExitCode: 0,
        qaStatus: "passed",
        changedFiles: ["AIEM_RUNS.md"],
        prNumber: 1,
      });
      expect(r.testOutput).toMatch(c.passed);
      expect(r.implementerRole).toBe("software_developer");
      // MC-4: the language's analyser ran after the tests and found nothing.
      expect(r, r.analysisOutput ?? "").toMatchObject({
        analysisStatus: "passed",
        analysisCommand: c.analysis,
      });
      expect(r.log).not.toContain("QA changes outside test files were discarded");
    });

    it("leaves no sandbox behind", async () => {
      const f = encodeURIComponent(JSON.stringify({ label: ["dev.aiem.sandbox=1"] }));
      expect(await docker.call<unknown[]>("GET", `/containers/json?all=1&filters=${f}`)).toEqual(
        [],
      );
    });
  });
}
