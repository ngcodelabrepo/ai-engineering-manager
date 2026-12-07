import { describe, expect, it, vi } from "vitest";
import { LANGUAGE_PROFILES, type LanguageProfile } from "../execution/languages.js";
import { GO_SAMPLE, PYTHON_SAMPLE } from "../test/language-samples.js";
import { DockerClient } from "./docker.js";
import { SandboxRunner } from "./runner.js";

/**
 * MC-3 on a real Docker daemon: the Python and Go images (`pnpm sandbox:images:python`,
 * `pnpm sandbox:images:go`). Skipped when an image is missing; CI sets
 * AIEM_REQUIRE_LANGUAGE_IMAGES=1 so a missing image fails instead.
 */
vi.setConfig({ testTimeout: 300_000 });
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);

const CASES: {
  profile: LanguageProfile;
  sample: Record<string, string>;
  passed: RegExp;
  /** Downloads one package that is not in the image. */
  fetch: string;
  fetchHost: string;
}[] = [
  {
    profile: LANGUAGE_PROFILES.python,
    sample: PYTHON_SAMPLE,
    passed: /2 passed/,
    fetch: "python -m pip install six==1.17.0",
    fetchHost: "pypi.org",
  },
  {
    profile: LANGUAGE_PROFILES.go,
    sample: GO_SAMPLE,
    passed: /^ok\s+example\.com\/calc/m,
    fetch: "go mod init example.com/x && go get golang.org/x/text@v0.21.0",
    fetchHost: "proxy.golang.org",
  },
];

for (const c of CASES) {
  const { profile } = c;
  const problem = await runner.check(profile.image).catch((e: Error) => e.message);
  if (problem && process.env.AIEM_REQUIRE_LANGUAGE_IMAGES === "1") {
    throw new Error(`${profile.label} sandbox tests need the image: ${problem}`);
  }

  function inDir(
    runId: string,
    files: Record<string, string>,
    cmd: string,
    hosts: readonly string[],
  ) {
    return runner.run({
      runId,
      image: profile.image,
      allowHosts: [...hosts],
      files: Object.fromEntries(Object.entries(files).map(([p, b]) => [`pkg/${p}`, b])),
      command: ["sh", "-c", `mkdir -p /workspace/pkg && cd /workspace/pkg && ${cmd}`],
      timeoutMs: 280_000,
    });
  }

  describe.skipIf(Boolean(problem))(`${profile.label} sandbox image (MC-3)`, () => {
    it("runs as the unprivileged user on a read-only root with no capabilities", async () => {
      const r = await runner.run({
        runId: `${profile.language}-hardening`,
        image: profile.image,
        allowHosts: [],
        command: [
          "sh",
          "-c",
          "id -u; grep CapEff /proc/self/status; (echo x > /usr/local/x) 2>/dev/null || echo ro-root",
        ],
      });
      expect(r.stdout.trim().split("\n")).toEqual([
        "10001",
        expect.stringMatching(/CapEff:\s+0{16}/),
        "ro-root",
      ]);
    });

    it("passes the sample's tests with the profile's command and package hosts", async () => {
      const command = await profile.testCommand(async (p) => c.sample[p]);
      const r = await inDir(`${profile.language}-test`, c.sample, command!, profile.allowHosts);
      expect(r.exitCode, r.stdout + r.stderr).toBe(0);
      expect(r.stdout + r.stderr).toMatch(c.passed);
      for (const e of r.egress.filter((x) => x.allowed))
        expect(profile.allowHosts).toContain(e.host);
    });

    it("downloads packages only through the egress allow-list", async () => {
      const ok = await inDir(`${profile.language}-fetch`, {}, c.fetch, profile.allowHosts);
      expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
      expect(ok.egress).toContainEqual(
        expect.objectContaining({ host: c.fetchHost, allowed: true }),
      );
      for (const e of ok.egress.filter((x) => x.allowed))
        expect(profile.allowHosts).toContain(e.host);

      const denied = await inDir(`${profile.language}-no-hosts`, {}, c.fetch, []);
      expect(denied.exitCode).not.toBe(0);
      expect(denied.egress).toContainEqual(
        expect.objectContaining({ host: c.fetchHost, allowed: false }),
      );
    });
  });
}
