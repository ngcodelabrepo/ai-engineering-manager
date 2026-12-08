import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DockerClient } from "../sandbox/docker.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { FLUTTER_SAMPLE } from "../test/flutter-sample.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import type { ExecutionConfig } from "./config.js";
import { LANGUAGE_PROFILES } from "./languages.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";

/**
 * MC-2: a scripted ticket run (model calls off) on a Flutter package, on real Docker. The
 * project is detected as Dart / Flutter, so the run uses the Flutter image, pub.dev as its only
 * package hosts and `flutter test`. Needs `pnpm sandbox:images && pnpm sandbox:images:dart`.
 */
vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);
const problem = await runner.check(LANGUAGE_PROFILES.dart.image).catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DART_IMAGE === "1") {
  throw new Error(`the Flutter run test needs the image: ${problem}`);
}

describe.skipIf(Boolean(problem))("Flutter ticket run in a sandbox (MC-2)", () => {
  const gh = new FakeGitHub();
  const config: ExecutionConfig = {
    sandboxApiUrl: "",
    // Unset: the run gets its language profile's package hosts.
    allowHosts: undefined,
    maxTurns: 10,
    timeouts: { prepareMs: 120_000, agentMs: 120_000, testMs: 420_000, pushMs: 120_000 },
    liveLogMs: 50,
  };
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "greeting", files: FLUTTER_SAMPLE }]);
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

  it("detects Flutter, tests with flutter test and opens a pull request", async () => {
    const repo = await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/repository`, {
      token: t.owner,
    });
    expect(repo.body).toMatchObject({ language: "dart", languageSource: "detected" });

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
    expect(r.log).toContain("language: Dart / Flutter (aiem/sandbox-dart:1)");
    expect(r).toMatchObject({
      status: "pr_opened",
      mode: "scripted",
      testCommand: "flutter pub get && flutter test",
      testExitCode: 0,
      qaStatus: "passed",
      prNumber: 1,
    });
    expect(r.testOutput).toMatch(/All tests passed!/);
    // MC-5: assigned to the Flutter developer configuration (a versioned agent role).
    expect(r).toMatchObject({
      implementerRole: "flutter_developer",
      implementerRoleVersion: expect.any(Number),
    });
    expect(r.log).toMatch(/implementer: Flutter Developer v\d+/);
    // MC-4: flutter analyze ran after the tests and found nothing.
    expect(r, r.analysisOutput ?? "").toMatchObject({
      analysisStatus: "passed",
      analysisCommand: "flutter analyze",
    });
    // Generated files stay out of the change (the repository ignores them).
    expect(r.changedFiles).toEqual(["AIEM_RUNS.md"]);
    expect(r.log).not.toContain("QA changes outside test files were discarded");
    expect(gh.pulls[0]).toMatchObject({ fullName: "acme/greeting", head: r.branch });
  });

  it("leaves no sandbox behind", async () => {
    const f = encodeURIComponent(JSON.stringify({ label: ["dev.aiem.sandbox=1"] }));
    expect(await docker.call<unknown[]>("GET", `/containers/json?all=1&filters=${f}`)).toEqual([]);
  });
});
