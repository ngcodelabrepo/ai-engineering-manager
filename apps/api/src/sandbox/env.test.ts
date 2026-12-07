import { describe, expect, it } from "vitest";
import { buildSandboxEnv, isSecretName, platformSecretValues, SandboxEnvError } from "./env.js";

describe("sandbox environment policy", () => {
  it("recognises credential names by segment, not substring", () => {
    for (const n of [
      "ANTHROPIC_API_KEY",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "APIKEY",
      "NPM_AUTH_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "DATABASE_URL",
      "REDIS_URL",
      "GITHUB_APP_PRIVATE_KEY_PATH",
      "AUTH0_CLIENT_SECRET",
      "PG_PASSWORD",
      "SENTRY_DSN",
      "SESSION_COOKIE",
    ]) {
      expect(isSecretName(n), n).toBe(true);
    }
    for (const n of ["GIT_AUTHOR_NAME", "NODE_ENV", "CI", "TZ", "LANG", "KEYBOARD_LAYOUT"]) {
      expect(isSecretName(n), n).toBe(false);
    }
    // Deliberately conservative: a false positive only means the caller renames the variable.
    expect(isSecretName("MONKEY_COUNT")).toBe(true);
  });

  it("collects this process's secret values", () => {
    expect(
      platformSecretValues({
        ANTHROPIC_API_KEY: "sk-ant-123456789",
        NODE_ENV: "test",
        GH_TOKEN: "short",
      }),
    ).toEqual(["sk-ant-123456789"]);
  });

  it("builds only what was asked for, plus the proxy settings", () => {
    const env = buildSandboxEnv({ CI: "1", GIT_AUTHOR_NAME: "AI" }, [], "http://egress:3128");
    expect(env).toContain("CI=1");
    expect(env).toContain("GIT_AUTHOR_NAME=AI");
    expect(env).toContain("HTTPS_PROXY=http://egress:3128");
    expect(env).toContain("NODE_USE_ENV_PROXY=1");
    // Only the sandbox's own loopback skips the proxy (MC-2: flutter test talks to itself).
    expect(env).toContain("NO_PROXY=localhost,127.0.0.1,::1");
    expect(env.some((e) => e.startsWith("ANTHROPIC"))).toBe(false);
  });

  it("refuses credentials, secret values and runner-owned names", () => {
    const secret = "sk-ant-api03-very-secret";
    const bad: Record<string, string>[] = [
      { ANTHROPIC_API_KEY: "x" },
      { GITHUB_TOKEN: "x" },
      { HARMLESS: `prefix-${secret}` },
      { HTTPS_PROXY: "http://evil" },
      { LD_PRELOAD: "/tmp/x.so" },
      { NODE_OPTIONS: "--require /tmp/x" },
      { "bad-name": "x" },
    ];
    for (const env of bad) {
      expect(
        () => buildSandboxEnv(env, [secret], "http://egress:3128"),
        JSON.stringify(env),
      ).toThrow(SandboxEnvError);
    }
  });
});
