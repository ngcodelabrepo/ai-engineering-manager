import { describe, expect, it, vi } from "vitest";
import { ANDROID_BUILD } from "../execution/languages.js";
import { DockerClient } from "./docker.js";
import { SandboxRunner } from "./runner.js";

/**
 * MD-1 on a real Docker daemon: the Android build image (`pnpm sandbox:images:android`). Skipped
 * when the image is missing; CI sets AIEM_REQUIRE_ANDROID_IMAGE=1 so a missing image fails.
 */
vi.setConfig({ testTimeout: 1_500_000 });
const runner = new SandboxRunner(new DockerClient(), []);
const problem = await runner.check(ANDROID_BUILD.image).catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_ANDROID_IMAGE === "1") {
  throw new Error(`Android build tests need the image: ${problem}`);
}

describe.skipIf(Boolean(problem))("Android build image (MD-1)", () => {
  it("runs the JDK and the SDK as the unprivileged user on a read-only root", async () => {
    const r = await runner.run({
      runId: "android-hardening",
      image: ANDROID_BUILD.image,
      allowHosts: [],
      command: [
        "sh",
        "-c",
        "id -u; grep CapEff /proc/self/status; (echo x > /opt/android-sdk/x) 2>/dev/null || echo ro-sdk; java -version 2>&1 | head -1",
      ],
      timeoutMs: 120_000,
    });
    expect(r.exitCode, r.stdout + r.stderr).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("10001");
    expect(lines[1]).toMatch(/CapEff:\s+0{16}/);
    expect(lines[2]).toBe("ro-sdk");
    expect(lines[3]).toMatch(/openjdk version "17/);
  });

  it("builds a debug APK of a Flutter app, downloading only through the allow-list", async () => {
    const r = await runner.run({
      runId: "android-build",
      image: ANDROID_BUILD.image,
      allowHosts: [...ANDROID_BUILD.allowHosts],
      ...ANDROID_BUILD.limits,
      command: [
        "sh",
        "-c",
        [
          "flutter create --platforms=android --project-name sample_app /workspace/app >/dev/null",
          "cd /workspace/app",
          ANDROID_BUILD.command,
          `ls -l ${ANDROID_BUILD.apkPath}`,
        ].join(" && "),
      ],
      timeoutMs: 1_400_000,
      outputBytes: 4 * 1024 * 1024,
    });
    expect(r.exitCode, `oomKilled=${r.oomKilled}\n${(r.stdout + r.stderr).slice(-6000)}`).toBe(0);
    expect(r.stdout).toMatch(/app-debug\.apk/);
    for (const e of r.egress.filter((x) => x.allowed)) {
      expect(ANDROID_BUILD.allowHosts).toContain(e.host);
    }
  });
});
