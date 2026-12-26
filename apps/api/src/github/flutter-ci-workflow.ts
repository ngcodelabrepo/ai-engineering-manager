/**
 * MD-3: the GitHub Actions workflow the platform proposes for a Flutter repository.
 *
 * It is only ever proposed as a pull request that a person reviews and merges; the platform never
 * writes it to a default branch. Its jobs' names are the names of the check runs GitHub reports,
 * which is how they reach the CI gates (review/gates.ts ciGates). The `# aiem-checks:` line lists
 * them, so the gates can wait for checks that have not reported yet instead of passing without
 * them; whoever edits the jobs can edit that line too.
 */

export const FLUTTER_WORKFLOW_DIR = ".github/workflows";
export const FLUTTER_WORKFLOW_FILE = "aiem-flutter.yml";
export const FLUTTER_WORKFLOW_PATH = `${FLUTTER_WORKFLOW_DIR}/${FLUTTER_WORKFLOW_FILE}`;

export const FLUTTER_CHECKS = {
  test: "Analyze and test",
  android: "Android integration tests",
  ios: "iOS build (no code signing)",
} as const;

/**
 * The Flutter a repository asks for: an exact version under `environment: flutter:` in its
 * pubspec.yaml, or null (then CI uses the latest stable release). A range (">=3.20.0") is not a
 * version to pin, so it also gives null.
 */
export function pinnedFlutter(pubspec: string | null): string | null {
  if (!pubspec) return null;
  const lines = pubspec.split("\n");
  const start = lines.findIndex((l) => /^environment:\s*(#.*)?$/.test(l));
  if (start < 0) return null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break; // the next top-level key: environment has ended
    const m = /^\s+flutter:\s*["']?([^"'#\s]+)["']?/.exec(line);
    if (m) return /^\d+\.\d+\.\d+$/.test(m[1]!) ? m[1]! : null;
  }
  return null;
}

/** Pinned to full commit SHAs, as in this repository's own workflows. */
const ACTIONS = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  java: "actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880 # v6.3.0",
  flutter: "subosito/flutter-action@65e5822761c45b7f5db6a348c78e39e77e3ff2dc # v2",
  emulator:
    "ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d # v2.38.0",
  upload: "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
} as const;

export interface FlutterWorkflowOptions {
  /** Include the macOS job (macOS runners cost ten times the minutes of Linux ones). */
  ios: boolean;
  /**
   * An exact Flutter version to pin (see pinnedFlutter), or null for the latest stable release.
   * Not the sandbox's version: a pubspec made by a newer Flutter needs a newer Dart than that.
   */
  flutterVersion?: string | null;
  /** How long GitHub keeps the uploaded builds. */
  artifactRetentionDays?: number;
}

/** The check names a workflow with these options reports. */
export function flutterChecks(opts: Pick<FlutterWorkflowOptions, "ios">): string[] {
  return [FLUTTER_CHECKS.test, FLUTTER_CHECKS.android, ...(opts.ios ? [FLUTTER_CHECKS.ios] : [])];
}

/** Reads the `# aiem-checks:` line of a workflow file; null when it has none. */
export function declaredChecks(yaml: string): string[] | null {
  const line = yaml.split("\n").find((l) => l.startsWith("# aiem-checks:"));
  if (!line) return null;
  return line
    .slice("# aiem-checks:".length)
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function flutterWorkflowYaml(opts: FlutterWorkflowOptions): string {
  const flutter = opts.flutterVersion ?? null;
  const keep = opts.artifactRetentionDays ?? 14;
  const setupFlutter = `      - uses: ${ACTIONS.flutter}
        with:
${flutter ? `          flutter-version: "${flutter}"\n` : ""}          channel: stable
          cache: true`;

  const ios = `
  ios:
    name: ${FLUTTER_CHECKS.ios}
    # macOS runners cost ten times the minutes of Linux ones. Remove this job (and its name from
    # the aiem-checks line above) to stop building for iOS.
    runs-on: macos-latest
    timeout-minutes: 45
    steps:
      - uses: ${ACTIONS.checkout}
${setupFlutter}
      - run: flutter pub get
      - name: Build for iOS devices, without code signing
        run: flutter build ios --release --no-codesign
      - name: Package Runner.app
        run: cd build/ios/iphoneos && zip -qry "$GITHUB_WORKSPACE/Runner-unsigned.zip" Runner.app
      - uses: ${ACTIONS.upload}
        with:
          name: ios-unsigned-\${{ github.sha }}
          path: Runner-unsigned.zip
          retention-days: ${keep}
          if-no-files-found: error
`;

  return `# Proposed by AI Engineering Manager (MD-3). Its job names are the CI checks the platform's
# quality gates wait for; keep this line in step with them if you rename or remove a job.
# aiem-checks: ${flutterChecks(opts).join("; ")}
# Flutter: ${flutter ? `${flutter}, as pubspec.yaml's environment: flutter: asks` : "the latest stable release (put an exact version under environment: flutter: in pubspec.yaml, and propose again, to pin one)"}.
name: Flutter CI (AI Engineering Manager)

on:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: aiem-flutter-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    name: ${FLUTTER_CHECKS.test}
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: ${ACTIONS.checkout}
${setupFlutter}
      - run: flutter pub get
      - run: flutter analyze
      - name: Unit and widget tests
        run: |
          if [ -d test ]; then flutter test; else echo "No test/ folder: nothing to run."; fi

  android:
    name: ${FLUTTER_CHECKS.android}
    runs-on: ubuntu-latest
    timeout-minutes: 40
    steps:
      - name: Free disk space (the emulator image needs several GB)
        run: |
          sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift \\
            /usr/local/share/boost /opt/hostedtoolcache/CodeQL /usr/local/share/powershell
      - uses: ${ACTIONS.checkout}
      - uses: ${ACTIONS.java}
        with:
          distribution: temurin
          java-version: "17"
${setupFlutter}
      - run: flutter pub get
      - name: Build the debug APK
        run: flutter build apk --debug
      - uses: ${ACTIONS.upload}
        with:
          name: android-debug-\${{ github.sha }}
          path: build/app/outputs/flutter-apk/app-debug.apk
          retention-days: ${keep}
          if-no-files-found: error
      - name: Look for integration tests
        id: it
        run: |
          if [ -d integration_test ]; then echo "found=true" >> "$GITHUB_OUTPUT"
          else echo "found=false" >> "$GITHUB_OUTPUT"; echo "::notice::No integration_test/ folder: the emulator was not started."; fi
      - name: Enable KVM for the emulator
        if: steps.it.outputs.found == 'true'
        run: |
          echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
          sudo udevadm control --reload-rules
          sudo udevadm trigger --name-match=kvm
      - name: Integration tests on an Android emulator
        if: steps.it.outputs.found == 'true'
        uses: ${ACTIONS.emulator}
        with:
          api-level: 34
          arch: x86_64
          target: google_apis
          disable-animations: true
          emulator-options: -no-snapshot-save -no-window -gpu swiftshader_indirect -noaudio -no-boot-anim
          script: flutter test integration_test
${opts.ios ? ios : ""}`;
}
