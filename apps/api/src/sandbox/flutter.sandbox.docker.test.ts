import { describe, expect, it, vi } from "vitest";
import { LANGUAGE_PROFILES } from "../execution/languages.js";
import { FLUTTER_SAMPLE } from "../test/flutter-sample.js";
import { DockerClient } from "./docker.js";
import { SandboxRunner } from "./runner.js";

/**
 * MC-2 on a real Docker daemon: the Flutter image (`pnpm sandbox:images:dart`). Skipped when the
 * image is missing; CI builds it and sets AIEM_REQUIRE_DART_IMAGE=1 so a missing image fails.
 */
vi.setConfig({ testTimeout: 420_000 });
const dart = LANGUAGE_PROFILES.dart;
const docker = new DockerClient();
const runner = new SandboxRunner(docker, []);
const problem = await runner.check(dart.image).catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DART_IMAGE === "1") {
  throw new Error(`Flutter sandbox tests need the image: ${problem}`);
}

/** The sample package in /workspace/pkg, then a shell command there. */
function inPackage(runId: string, command: string, allowHosts: readonly string[]) {
  const files = Object.fromEntries(
    Object.entries(FLUTTER_SAMPLE).map(([path, body]) => [`pkg/${path}`, body]),
  );
  return runner.run({
    runId,
    image: dart.image,
    allowHosts: [...allowHosts],
    files,
    command: ["sh", "-c", `cd /workspace/pkg && ${command}`],
    timeoutMs: 400_000,
  });
}

describe.skipIf(Boolean(problem))("Flutter sandbox image (MC-2)", () => {
  it("runs Flutter as the unprivileged user on a read-only root with no capabilities", async () => {
    const r = await runner.run({
      runId: "flutter-hardening",
      image: dart.image,
      allowHosts: [],
      command: [
        "sh",
        "-c",
        "id -u; grep CapEff /proc/self/status; (echo x > /opt/flutter/x) 2>/dev/null || echo ro-sdk; (echo x > /etc/x) 2>/dev/null || echo ro-root; flutter --version --machine",
      ],
      timeoutMs: 120_000,
    });
    expect(r.exitCode, r.stdout + r.stderr).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("10001");
    expect(lines[1]).toMatch(/CapEff:\s+0{16}/);
    expect(lines[2]).toBe("ro-sdk");
    expect(lines[3]).toBe("ro-root");
    // A pinned release tag (cloned shallow, so the tool reports no channel name).
    expect(r.stdout).toMatch(/"frameworkVersion":\s*"3\.\d+\.\d+"/);
  });

  it("fetches packages only through the egress allow-list and passes flutter test", async () => {
    const command = await dart.testCommand(async (p) => FLUTTER_SAMPLE[p]);
    expect(command).toBe("flutter pub get && flutter test");
    const r = await inPackage("flutter-test", command!, dart.allowHosts);
    expect(r.exitCode, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/All tests passed!/);
    // Packages came through the proxy, and only listed hosts were let through.
    const allowed = r.egress.filter((e) => e.allowed);
    expect(allowed.map((e) => e.host)).toContain("pub.dev");
    for (const e of allowed) expect(dart.allowHosts).toContain(e.host);
  });

  it("cannot fetch packages when the package hosts are not allowed", async () => {
    const r = await inPackage("flutter-no-hosts", "flutter pub get", []);
    expect(r.exitCode).not.toBe(0);
    expect(r.egress).toContainEqual(expect.objectContaining({ host: "pub.dev", allowed: false }));
  });
});
