import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
// The only places allowed to touch the provider key: deps.ts reads it once and hands it to the
// gateway's Anthropic provider. Everything else must go through the gateway.
const ALLOWED = new Set(["deps.ts", join("gateway", "anthropic.provider.ts")]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory()
      ? files(p)
      : p.endsWith(".ts") && !p.endsWith(".test.ts")
        ? [p]
        : [];
  });
}

describe("provider key isolation", () => {
  it("reads ANTHROPIC_API_KEY only where the gateway's provider is built", () => {
    const offenders = files(SRC)
      .filter((f) => readFileSync(f, "utf8").includes("ANTHROPIC_API_KEY"))
      .map((f) => relative(SRC, f))
      .filter((f) => !ALLOWED.has(f));
    expect(offenders).toEqual([]);
  });

  it("reads the GitHub App private key only in deps.ts", () => {
    const offenders = files(SRC)
      .filter((f) => /GITHUB_APP_PRIVATE_KEY/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f))
      .filter((f) => f !== "deps.ts");
    expect(offenders).toEqual([]);
  });
});
