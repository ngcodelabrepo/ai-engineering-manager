import { describe, expect, it } from "vitest";
import {
  DEFAULT_RISK_RULES,
  classifyRisk,
  globToRegExp,
  validateRiskRules,
  type ChangedFile,
} from "./risk.js";

const f = (path: string, additions = 5, deletions = 1): ChangedFile => ({
  path,
  additions,
  deletions,
});

describe("change risk (MB-7)", () => {
  it("matches globs on whole paths", () => {
    expect(globToRegExp("**/migrations/**").test("apps/api/migrations/001.sql")).toBe(true);
    expect(globToRegExp("**/migrations/**").test("migrations/001.sql")).toBe(true);
    expect(globToRegExp(".github/**").test(".github/workflows/ci.yml")).toBe(true);
    expect(globToRegExp(".github/**").test("docs/.github/x")).toBe(false);
    expect(globToRegExp("**/*.tf").test("main.tf")).toBe(true);
    expect(globToRegExp("src/*.js").test("src/a/b.js")).toBe(false);
    expect(globToRegExp("**/package.json").test("apps/web/package.json")).toBe(true);
    expect(globToRegExp("file?.txt").test("file1.txt")).toBe(true);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });

  it("rates a small change in ordinary code low", () => {
    const r = classifyRisk([f("src/todo.js"), f("test/todo.test.js")], "low");
    expect(r).toEqual({ level: "low", reasons: [], files: 2, linesChanged: 12 });
  });

  it("rates migrations, auth, CI, infrastructure and secrets high", () => {
    for (const path of [
      "apps/api/drizzle/0021_qa.sql",
      "db/migrations/2026_add.sql",
      "apps/api/src/identity/roles.ts",
      "src/auth/login.ts",
      "lib/session-store.js",
      ".github/workflows/ci.yml",
      "infra/sandbox/Dockerfile",
      "deploy/main.tf",
      "docker-compose.yml",
      ".env.production",
    ]) {
      expect(classifyRisk([f(path)], "low").level, path).toBe("high");
    }
  });

  it("rates dependency changes medium and names the files", () => {
    const r = classifyRisk([f("package.json"), f("pnpm-lock.yaml"), f("src/a.ts")], "low");
    expect(r.level).toBe("medium");
    expect(r.reasons).toEqual([
      { rule: "Dependencies", level: "medium", detail: "package.json, pnpm-lock.yaml" },
    ]);
  });

  it("rates size by lines and by files", () => {
    expect(classifyRisk([f("src/a.ts", 250, 51)], "low")).toMatchObject({
      level: "medium",
      linesChanged: 301,
    });
    expect(classifyRisk([f("src/a.ts", 801, 0)], "low").level).toBe("high");
    const many = Array.from({ length: 16 }, (_, i) => f(`src/f${i}.ts`, 1, 0));
    expect(classifyRisk(many, "low").reasons[0]).toMatchObject({
      rule: "Size (files)",
      level: "medium",
    });
    // Line counts unknown: only the file count is used.
    const r = classifyRisk([{ path: "src/a.ts", additions: null, deletions: null }], "low");
    expect(r).toMatchObject({ level: "low", linesChanged: null });
  });

  it("adds the ticket's complexity, and the highest rule wins", () => {
    expect(classifyRisk([f("src/a.ts")], "medium")).toMatchObject({
      level: "medium",
      reasons: [{ rule: "Ticket complexity", level: "medium", detail: "medium complexity" }],
    });
    const r = classifyRisk([f("package.json"), f(".github/workflows/ci.yml")], "high");
    expect(r.level).toBe("high");
    expect(r.reasons.map((x) => x.rule)).toEqual([
      "CI and infrastructure",
      "Ticket complexity",
      "Dependencies",
    ]);
  });

  it("lists at most five files per reason", () => {
    const r = classifyRisk(
      Array.from({ length: 7 }, (_, i) => f(`migrations/${i}.sql`)),
      "low",
    );
    expect(r.reasons[0]!.detail).toBe(
      "migrations/0.sql, migrations/1.sql, migrations/2.sql, migrations/3.sql, migrations/4.sql and 2 more",
    );
  });

  it("follows a project's own rules", () => {
    const rules = validateRiskRules({
      patterns: [{ name: "Payments", level: "high", globs: ["src/payments/**"] }],
      size: { mediumLines: 50, highLines: 100, mediumFiles: 5, highFiles: 10 },
      complexity: { low: "low", medium: "low", high: "medium" },
    });
    expect(classifyRisk([f("src/payments/stripe.ts")], "low", rules).level).toBe("high");
    // Migrations are not in these rules, and medium complexity counts as low here.
    expect(classifyRisk([f("migrations/1.sql")], "medium", rules).level).toBe("low");
    expect(classifyRisk([f("src/a.ts", 60, 0)], "low", rules).level).toBe("medium");
  });

  it("validates project rules and explains the first problem", () => {
    expect(validateRiskRules(DEFAULT_RISK_RULES)).toEqual(DEFAULT_RISK_RULES);
    const base = structuredClone(DEFAULT_RISK_RULES) as unknown as Record<string, unknown>;
    expect(() => validateRiskRules({ ...base, patterns: "x" })).toThrow("patterns must be a list");
    expect(() =>
      validateRiskRules({ ...base, patterns: [{ name: "X", level: "low", globs: ["a"] }] }),
    ).toThrow('pattern "X": level must be medium or high');
    expect(() =>
      validateRiskRules({ ...base, patterns: [{ name: "X", level: "high", globs: [" "] }] }),
    ).toThrow('pattern "X": 1-50 globs');
    expect(() =>
      validateRiskRules({
        ...base,
        size: { mediumLines: 10, highLines: 5, mediumFiles: 1, highFiles: 2 },
      }),
    ).toThrow("size.highLines must be at least size.mediumLines");
    expect(() =>
      validateRiskRules({ ...base, complexity: { low: "low", medium: "x", high: "high" } }),
    ).toThrow("complexity.medium must be low, medium or high");
  });
});
