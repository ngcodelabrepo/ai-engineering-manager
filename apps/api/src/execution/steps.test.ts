import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TEST_PATH, isTestPath, qaRunId } from "./steps.js";

describe("what the QA agent may change (MB-4)", () => {
  it("accepts test files in the usual places and naming conventions", () => {
    for (const p of [
      "test/todo.test.js",
      "tests/api.py",
      "src/__tests__/a.ts",
      "spec/models/user_spec.rb",
      "src/a.test.ts",
      "src/b.spec.tsx",
      "lib/x.test.mjs",
      "pkg/sum_test.go",
      "app/test_views.py",
      "test/widget_test.dart",
    ]) {
      expect(isTestPath(p), p).toBe(true);
    }
  });

  it("refuses the implementation, configuration and look-alikes", () => {
    for (const p of [
      "src/todo.js",
      "package.json",
      ".github/workflows/ci.yml",
      "src/testing.ts",
      "src/contest.js",
      "latest/index.js",
      "src/a.test.json",
    ]) {
      expect(isTestPath(p), p).toBe(false);
    }
  });

  it("uses the same rule as the sandbox runner", () => {
    const runner = readFileSync(
      join(import.meta.dirname, "../../../../infra/sandbox/agent-runner.mjs"),
      "utf8",
    );
    const literal = /const TEST_PATH =\s*(\/.*\/);/.exec(runner)?.[1];
    expect(literal).toBe(TEST_PATH.toString());
  });

  it("gives the QA agent its own gateway run id under the ticket run", () => {
    expect(qaRunId("abc")).toBe("abc:qa");
  });
});
