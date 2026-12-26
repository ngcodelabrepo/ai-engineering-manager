import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  declaredChecks,
  FLUTTER_CHECKS,
  flutterChecks,
  flutterWorkflowYaml,
  pinnedFlutter,
} from "./flutter-ci-workflow.js";

interface Step {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { name: string; "runs-on": string; steps: Step[] }>;
}

/** MD-3: the workflow the platform proposes for Flutter repositories. */
describe("Flutter CI workflow", () => {
  const yaml = flutterWorkflowYaml({ ios: true });
  const wf = parse(yaml) as Workflow;

  it("is valid YAML whose job names are the checks it declares", () => {
    const names = Object.values(wf.jobs).map((j) => j.name);
    expect(names).toEqual([FLUTTER_CHECKS.test, FLUTTER_CHECKS.android, FLUTTER_CHECKS.ios]);
    expect(declaredChecks(yaml)).toEqual(names);
    expect(wf.on).toHaveProperty("pull_request");
    expect(wf.permissions).toEqual({ contents: "read" });
  });

  it("analyzes and tests, runs emulator tests, and builds iOS unsigned on macOS", () => {
    const runs = (job: string) => wf.jobs[job]!.steps.map((s) => s.run ?? "").join("\n");
    expect(runs("test")).toContain("flutter analyze");
    expect(runs("test")).toContain("flutter test");
    expect(runs("android")).toContain("flutter build apk --debug");
    const emulator = wf.jobs.android!.steps.find((s) =>
      s.uses?.includes("android-emulator-runner"),
    );
    expect(emulator?.with?.script).toBe("flutter test integration_test");
    // No integration_test/ folder: the emulator is not started.
    expect(emulator?.if).toBe("steps.it.outputs.found == 'true'");
    expect(wf.jobs.ios!["runs-on"]).toMatch(/^macos/);
    expect(runs("ios")).toContain("flutter build ios --release --no-codesign");
    const uploads = Object.values(wf.jobs)
      .flatMap((j) => j.steps)
      .filter((s) => s.uses?.startsWith("actions/upload-artifact@"))
      .map((s) => s.with?.path);
    expect(uploads).toEqual(["build/app/outputs/flutter-apk/app-debug.apk", "Runner-unsigned.zip"]);
  });

  it("pins every action to a commit", () => {
    const uses = Object.values(wf.jobs)
      .flatMap((j) => j.steps)
      .map((s) => s.uses)
      .filter((u): u is string => Boolean(u));
    expect(uses.length).toBeGreaterThan(5);
    for (const u of uses) expect(u).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
  });

  const flutterVersions = (y: string) =>
    Object.values((parse(y) as Workflow).jobs)
      .flatMap((j) => j.steps)
      .filter((s) => s.uses?.startsWith("subosito/flutter-action@"))
      .map((s) => [s.with?.["flutter-version"], s.with?.channel]);

  it("uses the latest stable Flutter unless the pubspec pins one", () => {
    // Found on the Mac: a sandbox-version pin broke an app made by a newer Flutter.
    expect(new Set(flutterVersions(yaml).map(String))).toEqual(new Set([",stable"]));
    const pinned = flutterWorkflowYaml({ ios: true, flutterVersion: "3.50.4" });
    expect(new Set(flutterVersions(pinned).map(String))).toEqual(new Set(["3.50.4,stable"]));
  });

  it("reads an exact Flutter version from pubspec.yaml, and nothing else", () => {
    const pub = (env: string) =>
      `name: app\nenvironment:\n${env}\ndependencies:\n  flutter:\n    sdk: flutter\n`;
    expect(pinnedFlutter(pub("  sdk: ^3.14.3\n  flutter: 3.50.4"))).toBe("3.50.4");
    expect(pinnedFlutter(pub("  sdk: ^3.14.3\n  flutter: '3.50.4' # pinned"))).toBe("3.50.4");
    expect(pinnedFlutter(pub('  sdk: ^3.14.3\n  flutter: ">=3.20.0"'))).toBeNull();
    // `flutter:` under dependencies is not a version.
    expect(pinnedFlutter(pub("  sdk: ^3.14.3"))).toBeNull();
    expect(pinnedFlutter("name: app\n")).toBeNull();
    expect(pinnedFlutter(null)).toBeNull();
  });

  it("can leave out the macOS job", () => {
    const noIos = flutterWorkflowYaml({ ios: false });
    expect(Object.keys((parse(noIos) as Workflow).jobs)).toEqual(["test", "android"]);
    expect(declaredChecks(noIos)).toEqual(flutterChecks({ ios: false }));
  });

  it("reads no checks from a workflow without the aiem-checks line", () => {
    expect(declaredChecks("name: CI\non: push\n")).toBeNull();
  });
});
