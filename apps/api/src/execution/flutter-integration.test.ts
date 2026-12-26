import { describe, expect, it } from "vitest";
import {
  integrationQaGuidance,
  isIntegrationTestFile,
  withIntegrationTestDependency,
} from "./flutter-integration.js";
import { isTestPath } from "./steps.js";

/** MD-4: QA's integration tests for Flutter apps. */
describe("Flutter integration tests by QA", () => {
  const PUBSPEC = `name: app
environment:
  sdk: ^3.14.3

dependencies:
  flutter:
    sdk: flutter

dev_dependencies:
  flutter_test:
    sdk: flutter
  flutter_lints: ^6.0.0

flutter:
  uses-material-design: true
`;

  it("adds only the integration_test SDK dev dependency, keeping everything else", () => {
    const out = withIntegrationTestDependency(PUBSPEC)!;
    expect(out).toContain(
      "dev_dependencies:\n  integration_test:\n    sdk: flutter\n  flutter_test:",
    );
    expect(out.replace("  integration_test:\n    sdk: flutter\n", "")).toBe(PUBSPEC);
  });

  it("leaves a pubspec that already has it, or is not Flutter, alone", () => {
    expect(withIntegrationTestDependency(withIntegrationTestDependency(PUBSPEC)!)).toBeNull();
    expect(
      withIntegrationTestDependency("name: pkg\ndev_dependencies:\n  test: ^1.25.0\n"),
    ).toBeNull();
  });

  it("adds a dev_dependencies section when there is none", () => {
    const out = withIntegrationTestDependency(
      "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n",
    );
    expect(out).toBe(
      "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n\ndev_dependencies:\n  integration_test:\n    sdk: flutter\n",
    );
  });

  it("treats integration_test/ as test files QA may write", () => {
    expect(isIntegrationTestFile("integration_test/checkout_test.dart")).toBe(true);
    expect(isIntegrationTestFile("test/cart_test.dart")).toBe(false);
    expect(isTestPath("integration_test/checkout_test.dart")).toBe(true);
    expect(isTestPath("pubspec.yaml")).toBe(false);
  });

  it("tells QA to write integration tests only when CI runs them", () => {
    const on = integrationQaGuidance(true, "Android integration tests");
    expect(on).toContain("integration_test/");
    expect(on).toContain('"Android integration tests" check');
    expect(on).toContain("do not run them");
    expect(integrationQaGuidance(false, "Android integration tests")).toContain(
      "Do not add integration tests",
    );
  });
});
