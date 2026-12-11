/** Pure helpers for ticket runs (unit-tested in steps.test.ts). */

/** The last `max` characters of a text, marked when cut. */
export function tail(text: string, max: number): string {
  return text.length <= max ? text : `[...]\n${text.slice(text.length - max)}`;
}

/** The JSON after the last "AIEM_RESULT " line printed by agent-runner.mjs. */
export function resultLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split("\n").filter((l) => l.startsWith("AIEM_RESULT "));
  if (!lines.length) return null;
  try {
    return JSON.parse(lines.at(-1)!.slice("AIEM_RESULT ".length)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * How the platform tests a JavaScript/TypeScript project: install with the lockfile's package
 * manager (only when there are dependencies), then `test`. Null when there is no test script.
 */
export function detectTestCommand(
  packageJson: string | undefined,
  lockfiles: string[],
): string | null {
  if (!packageJson) return null;
  let pkg: { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object };
  try {
    pkg = JSON.parse(packageJson) as typeof pkg;
  } catch {
    return null;
  }
  const test = pkg.scripts?.test;
  if (!test || /no test specified/.test(test)) return null;
  const hasDeps =
    Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
  if (lockfiles.includes("pnpm-lock.yaml")) {
    return hasDeps ? "pnpm install --frozen-lockfile && pnpm test" : "pnpm test";
  }
  if (lockfiles.includes("package-lock.json")) return hasDeps ? "npm ci && npm test" : "npm test";
  return hasDeps ? "npm install --no-audit --no-fund && npm test" : "npm test";
}

/** Branch for a ticket: ai/<key>/<slug>; the git token may push only under ai/<key>/. */
export function branchFor(key: string, title: string, attempt: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const k = key.toLowerCase().replace(/[^a-z0-9-]/g, "");
  return `ai/${k}/${slug || "change"}${attempt > 1 ? `-${attempt}` : ""}`;
}

export function prBody(a: {
  ticket: { key: string; title: string; acceptanceCriteria: string[] };
  summary: string;
  testCommand: string;
  tests: { exitCode: number | null; durationMs: number };
  model: string;
  mode: string;
  costUsd: number;
  runId: string;
}): string {
  return [
    `Implements **${a.ticket.key}: ${a.ticket.title}**.`,
    "",
    "## What changed",
    "",
    a.summary.trim() || "_No summary from the agent._",
    "",
    "## Acceptance criteria",
    "",
    ...a.ticket.acceptanceCriteria.map((c) => `- [ ] ${c}`),
    "",
    "## Verification",
    "",
    `The platform ran \`${a.testCommand}\` in the sandbox after the agent finished: exit ${a.tests.exitCode} in ${Math.round(a.tests.durationMs / 1000)} s.`,
    "",
    "---",
    `Agent run \`${a.runId}\` · ${a.mode === "scripted" ? "scripted pipeline check (model calls off)" : `model ${a.model}`} · model cost US$${a.costUsd.toFixed(4)}`,
    "",
    "Opened by the AI Engineering Manager. A reviewer agent and a person review it before the platform merges.",
  ].join("\n");
}

/** What the agent must address in a fix cycle (written into the task file). */
export interface FixTask {
  cycle: number;
  /** Unresolved blocking review comments of the latest round. */
  comments: {
    severity: string;
    category: string;
    path: string;
    line: number;
    body: string;
    suggestion: string;
  }[];
  /** Failed critical CI checks. */
  failedChecks: { name: string; summary: string; detailsUrl: string | null }[];
  reviewSummary: string | null;
  /** Why the previous fix cycle failed, if it did. */
  previousFailure: string | null;
  /** MB-4: the QA agent's tests fail; the implementation should be fixed to pass them. */
  qaFailure?: { command: string; output: string; files: string[] } | null;
  /** MC-4: the static analyser's findings (required analysis). */
  analysisFailure?: { command: string; output: string } | null;
  /** MD-2: the Android build's output (required build). */
  buildFailure?: { command: string; output: string } | null;
}

/** The gateway run id of a ticket run's QA agent: its own per-run cap, the same ticket cap. */
export const qaRunId = (ticketRunId: string) => `${ticketRunId}:qa`;

/**
 * Test files only: what the QA agent may add or change. Kept in step with TEST_PATH in
 * infra/sandbox/agent-runner.mjs; the platform checks the QA commit against it as well.
 */
export const TEST_PATH =
  /(^|\/)(test|tests|__tests__|spec|specs|integration_test)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|dart)$|(^|\/)test_[^/]*\.py$/;
export const isTestPath = (path: string) => TEST_PATH.test(path);
