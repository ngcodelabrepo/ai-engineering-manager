/**
 * MD-4: integration tests written by QA for Flutter apps.
 *
 * Integration tests (integration_test/, package:integration_test) drive the real app on a device,
 * so they run in CI on an Android emulator (the platform's Flutter workflow, MD-3), not in the
 * sandbox. Unit and widget tests (test/) still run in the sandbox. QA may only add integration
 * tests when the repository's default branch has that workflow: otherwise nothing would run them.
 */

export const INTEGRATION_TEST_DIR = "integration_test/";

export const isIntegrationTestFile = (path: string) => path.startsWith(INTEGRATION_TEST_DIR);

/** Extra QA guidance for a Flutter app, appended to the implementer's QA guidance. */
export function integrationQaGuidance(ciRunsThem: boolean, checkName: string): string {
  if (!ciRunsThem) {
    return `
- Do not add integration tests (integration_test/): this repository has no CI workflow that runs
  them on a device. Cover user-facing criteria with widget tests (testWidgets) under test/.`;
  }
  return `
- For acceptance criteria about what a person sees or does in the app across screens (navigation,
  taps that open another screen, a whole flow), ALSO add an integration test under
  integration_test/ (for example integration_test/<feature>_test.dart). Use package:integration_test:
  call IntegrationTestWidgetsFlutterBinding.ensureInitialized(), pump the app's real root widget
  (as lib/main.dart builds it) and drive it with finders, tap and pumpAndSettle.
- Integration tests run in CI on an Android emulator (the "${checkName}" check), NOT in this
  sandbox: there is no device here, so do not run them. The test command runs test/ only. Make
  them compile: \`flutter analyze\` checks them here.
- The platform adds the integration_test dev dependency to pubspec.yaml when it is missing; do not
  edit pubspec.yaml yourself.
- Keep unit and widget tests under test/ for everything that does not need the whole app.`;
}

/**
 * pubspec.yaml with `integration_test: sdk: flutter` under dev_dependencies, or null when it
 * already has it (or the file is not a Flutter pubspec). Only that dependency is ever added: it is
 * part of the Flutter SDK, so nothing new is downloaded from pub.dev for it.
 */
export function withIntegrationTestDependency(pubspec: string): string | null {
  if (!/^\s+sdk:\s*flutter\s*$/m.test(pubspec)) return null;
  if (/^\s+integration_test:/m.test(pubspec)) return null;
  const entry = "  integration_test:\n    sdk: flutter\n";
  const lines = pubspec.split("\n");
  const at = lines.findIndex((l) => /^dev_dependencies:\s*(#.*)?$/.test(l));
  if (at < 0) {
    const sep = pubspec.endsWith("\n") ? "" : "\n";
    return `${pubspec}${sep}\ndev_dependencies:\n${entry}`;
  }
  // Right after the dev_dependencies: line keeps the existing entries' indentation untouched.
  lines.splice(at + 1, 0, ...entry.trimEnd().split("\n"));
  return lines.join("\n");
}
