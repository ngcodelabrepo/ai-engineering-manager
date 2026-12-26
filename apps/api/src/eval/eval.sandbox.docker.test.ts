import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutionConfig } from "../execution/config.js";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { ANDROID_BUILD, LANGUAGE_PROFILES, type Language } from "../execution/languages.js";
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

function sampleRepo(name = "sample-repo") {
  const root = join(import.meta.dirname, "../../../../examples", name);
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

/**
 * MC-6: the Flutter and Python suites, scripted on real Docker. Each runs in its language's image
 * with that language's package hosts (Flutter fetches flutter_test's packages from pub.dev).
 */
const LANGUAGE_SUITES: {
  suite: string;
  dir: string;
  language: Language;
  role: string;
  cases: number;
  required: string;
  /** MD-6: the run's image when it is not the language's (a Flutter app uses the Android one). */
  image?: string;
  /** MD-6: seed the repository from the folder's git-tracked files (binaries and modes kept). */
  tracked?: boolean;
  /** MD-6: every case must also build its APK. */
  builds?: boolean;
}[] = [
  {
    suite: "sample-flutter",
    dir: "sample-flutter",
    language: "dart",
    role: "flutter_developer",
    // MD-4: T-4 needs an integration test; scripted QA writes none, so it cannot pass here.
    cases: 4,
    required: "AIEM_REQUIRE_DART_IMAGE",
  },
  {
    // MD-6: a whole Flutter app; scripted cases still run its tests and build its APK.
    suite: "sample-flutter-app",
    dir: "sample-flutter-app",
    language: "dart",
    role: "flutter_developer",
    cases: 3,
    required: "AIEM_REQUIRE_ANDROID_IMAGE",
    image: ANDROID_BUILD.image,
    tracked: true,
    builds: true,
  },
  {
    suite: "sample-python",
    dir: "sample-python",
    language: "python",
    role: "software_developer",
    cases: 3,
    required: "AIEM_REQUIRE_LANGUAGE_IMAGES",
  },
];

for (const l of LANGUAGE_SUITES) {
  const image = l.image ?? LANGUAGE_PROFILES[l.language].image;
  const missing = await runner.check(image).catch((e: Error) => e.message);
  if (missing && process.env[l.required] === "1") {
    throw new Error(`the ${l.suite} suite needs ${image}: ${missing}`);
  }

  describe.skipIf(Boolean(missing))(`evaluation suite ${l.suite} (MC-6, scripted, free)`, () => {
    const gh = new FakeGitHub();
    const config: ExecutionConfig = {
      sandboxApiUrl: "",
      // Unset: the language profile's package hosts.
      allowHosts: undefined,
      maxTurns: 10,
      timeouts: {
        prepareMs: 120_000,
        agentMs: 120_000,
        testMs: 420_000,
        pushMs: 120_000,
        buildMs: 20 * 60_000,
      },
    };
    let app: Awaited<ReturnType<typeof startTestApp>>;

    beforeAll(async () => {
      gh.addInstallation(101, "acme", [
        l.tracked
          ? {
              id: 9001,
              name: l.dir,
              fromDir: join(import.meta.dirname, "../../../../examples", l.dir),
            }
          : { id: 9001, name: l.dir, files: sampleRepo(l.dir) },
      ]);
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

    it(
      "runs every case in the language's sandbox and scores the implementer role",
      async () => {
        let owner = await app.token("auth0|owner", { email: "owner@example.com" });
        const mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
        await app.call("GET", "/me", { token: owner });
        const orgId = (
          await app.call("POST", "/orgs", { token: owner, body: { name: "Org", slug: "org" } })
        ).body.id;
        const { projectId } = (
          await app.call("POST", `/orgs/${orgId}/eval-suites/${l.suite}/project`, { token: owner })
        ).body;
        await linkRepository(app, { mfa, orgId, projectId }, 101, 9001);
        const repo = await app.call("GET", `/orgs/${orgId}/projects/${projectId}/repository`, {
          token: owner,
        });
        expect(repo.body.language).toBe(l.language);

        const res = await app.call("POST", `/orgs/${orgId}/evals`, {
          token: mfa,
          body: { suite: l.suite },
        });
        expect(res.status, JSON.stringify(res.body)).toBe(202);
        await app.get<EvalService>(EvalService).last;
        // Test tokens last 5 minutes, and a suite that builds APKs runs longer (MD-6).
        owner = await app.token("auth0|owner", { email: "owner@example.com" });

        const run = (await app.call("GET", `/orgs/${orgId}/evals/${res.body.id}`, { token: owner }))
          .body;
        expect(run.status, run.error).toBe("completed");
        expect(run.cases).toHaveLength(l.cases);
        for (const c of run.cases) {
          expect(c.ticketRunId, c.detail).toBeTruthy();
          expect(c.model).toBe("scripted");
          expect(c.role).toBe(l.role);
          const tr = (
            await app.call("GET", `/orgs/${orgId}/ticket-runs/${c.ticketRunId}`, { token: owner })
          ).body;
          // The sample's own tests pass in the language's sandbox, run by its implementer.
          expect(tr, tr.log).toMatchObject({ testExitCode: 0, implementerRole: l.role });
          if (l.builds) {
            // MD-6: the platform built the app's APK after its tests, and the suite scored it.
            expect(tr.buildStatus, tr.buildSummary ?? tr.log).toBe("passed");
            expect(c.buildStatus).toBe("passed");
            expect(c.detail).not.toMatch(/APK/);
          }
          if (l.suite === "sample-flutter" && c.caseKey === "T-4") {
            // No CI workflow in this repository: QA is told not to write integration tests.
            expect(tr.log).toContain("QA adds no integration tests");
            // (Other gates may still be open in a scripted run; then they are what the detail names.)
            expect(c.detail).toMatch(
              /needs an integration test, and QA wrote none|Gates not passing/,
            );
            expect(c.status).not.toBe("passed");
          }
        }
        // Scored per role and model, like every suite (the regression alert compares these).
        expect(run.scores).toEqual([
          expect.objectContaining({
            role: l.role,
            model: "scripted",
            mode: "scripted",
            cases: l.cases,
          }),
        ]);
      },
      // MD-6: three Android builds take a while.
      l.builds ? 45 * 60_000 : undefined,
    );
  });
}
