/**
 * Quality gates and merge readiness (spec 10.5 and 12.3). Pure: the service gathers the facts,
 * these functions decide. Safety floors that no project setting can remove:
 * - the platform's own test run and the independent code review are critical gates;
 * - an unresolved "blocker" comment always blocks.
 */

import type { CheckRun } from "../github/app-client.js";

export type GateStatus = "pending" | "passed" | "failed" | "skipped";
export type Severity = "blocker" | "major" | "minor" | "suggestion";
export type Outcome = "approved" | "approved_with_suggestions" | "changes_requested" | "rejected";

export interface GatePolicy {
  blockingSeverities: Severity[];
  ciChecks: "required" | "advisory";
  ignoredChecks: string[];
  /** Fix cycles before escalating to a person (0-10; 0 escalates at once). */
  maxFixCycles: number;
  /** MB-4: a QA agent writes tests for the acceptance criteria, and they must pass. */
  qa: "required" | "off";
  /** MC-4: the language's static analysis (flutter analyze, lint script, ruff, go vet). */
  analysis: "required" | "advisory" | "off";
  /** MD-2: the Android build of Flutter apps. */
  build: "required" | "advisory" | "off";
}

export const DEFAULT_POLICY: GatePolicy = {
  blockingSeverities: ["blocker", "major"],
  ciChecks: "required",
  ignoredChecks: [],
  maxFixCycles: 3,
  qa: "required",
  analysis: "advisory",
  build: "advisory",
};

/** Applies the floors to a requested policy. */
export function normalisePolicy(p: Partial<GatePolicy>): GatePolicy {
  const severities = new Set<Severity>([
    "blocker",
    ...(p.blockingSeverities ?? DEFAULT_POLICY.blockingSeverities),
  ]);
  return {
    blockingSeverities: (["blocker", "major", "minor", "suggestion"] as Severity[]).filter((s) =>
      severities.has(s),
    ),
    ciChecks: p.ciChecks === "advisory" ? "advisory" : "required",
    ignoredChecks: [...new Set((p.ignoredChecks ?? []).map((n) => n.trim()).filter(Boolean))].slice(
      0,
      50,
    ),
    maxFixCycles: Number.isInteger(p.maxFixCycles)
      ? Math.min(10, Math.max(0, p.maxFixCycles!))
      : DEFAULT_POLICY.maxFixCycles,
    qa: p.qa === "off" ? "off" : "required",
    analysis:
      p.analysis === "required" || p.analysis === "off" ? p.analysis : DEFAULT_POLICY.analysis,
    build: p.build === "required" || p.build === "off" ? p.build : DEFAULT_POLICY.build,
  };
}

export interface Gate {
  key: string;
  label: string;
  status: GateStatus;
  critical: boolean;
  source: "platform" | "github_checks" | "review";
  summary: string;
  detailsUrl?: string | null;
}

/**
 * An outcome consistent with the comments: blocking findings cannot be "approved", and a
 * request for changes needs a finding that blocks.
 */
export function normaliseOutcome(
  outcome: Outcome,
  severities: Severity[],
  blocking: Severity[],
): Outcome {
  if (outcome === "rejected") return "rejected";
  const blocks = severities.some((s) => blocking.includes(s));
  if (blocks) return "changes_requested";
  return severities.length ? "approved_with_suggestions" : "approved";
}

export function testsGate(exitCode: number | null, command: string | null): Gate {
  return {
    key: "tests",
    label: "Tests (run by the platform)",
    status: exitCode === null ? "pending" : exitCode === 0 ? "passed" : "failed",
    critical: true,
    source: "platform",
    summary: command
      ? `${command}: ${exitCode === null ? "not run" : `exit ${exitCode}`}`
      : "not run",
  };
}

/** MB-4: the QA agent's tests for the acceptance criteria. */
export function qaGate(
  run: {
    qaStatus: string | null;
    qaExitCode: number | null;
    qaFiles: string[] | null;
    qaSummary: string | null;
  },
  policy: GatePolicy,
): Gate {
  const files = run.qaFiles?.length ?? 0;
  const base = {
    key: "qa",
    label: "QA tests (acceptance criteria)",
    critical: policy.qa === "required",
    source: "platform" as const,
  };
  if (policy.qa === "off")
    return { ...base, status: "skipped", summary: "QA is switched off for this project" };
  switch (run.qaStatus) {
    case "passed":
      return {
        ...base,
        status: "passed",
        summary: files
          ? `${files} test file(s) added; all tests pass`
          : "no new tests were needed; all tests pass",
      };
    case "failed":
      return { ...base, status: "failed", summary: `QA's tests fail (exit ${run.qaExitCode})` };
    case "error":
      return {
        ...base,
        status: "failed",
        summary: `QA could not write tests: ${run.qaSummary ?? "unknown"}`,
      };
    default:
      return { ...base, status: "skipped", summary: "QA did not run for this run" };
  }
}

/**
 * MD-4: QA's integration tests for a Flutter app (integration_test/). They need a device, so CI
 * runs them on an Android emulator, and that check's result is this gate. None when QA added no
 * integration tests. Unit and widget tests stay in the sandbox (the qa gate).
 */
export function qaIntegrationGate(
  run: { qaFiles: string[] | null },
  checks: CheckRun[] | { error: string } | null,
  policy: GatePolicy,
  checkName: string,
): Gate | null {
  const files = (run.qaFiles ?? []).filter((f) => f.startsWith("integration_test/"));
  if (files.length === 0 || policy.qa === "off") return null;
  const base = {
    key: "qa:integration",
    label: "QA integration tests (Android emulator in CI)",
    critical: policy.qa === "required",
    source: "github_checks" as const,
  };
  if (checks === null || "error" in checks) {
    return {
      ...base,
      status: "pending",
      summary: `${files.length} integration test file(s); CI's result is not readable yet`,
    };
  }
  const check = checks.find((c) => c.name === checkName);
  if (!check) {
    return {
      ...base,
      status: "pending",
      summary: `${files.length} integration test file(s); waiting for the "${checkName}" CI check`,
    };
  }
  const status = checkStatus(check);
  return {
    ...base,
    status: status === "skipped" ? "failed" : status,
    summary:
      status === "passed"
        ? `${files.length} integration test file(s) pass on the emulator`
        : status === "pending"
          ? `${files.length} integration test file(s); running on the emulator`
          : status === "skipped"
            ? `The "${checkName}" check was skipped, so the integration tests did not run`
            : `The integration tests fail on the emulator (${check.conclusion})`,
    detailsUrl: check.detailsUrl,
  };
}

/** MC-4: the platform's static analysis of the change. */
export function analysisGate(
  run: {
    analysisStatus: string | null;
    analysisCommand: string | null;
    analysisExitCode: number | null;
    analysisSummary: string | null;
  },
  policy: GatePolicy,
): Gate {
  const base = {
    key: "analysis",
    label: "Static analysis",
    critical: policy.analysis === "required",
    source: "platform" as const,
  };
  if (policy.analysis === "off") {
    return {
      ...base,
      status: "skipped",
      summary: "Static analysis is switched off for this project",
    };
  }
  const advisory = policy.analysis === "advisory" ? " (advisory)" : "";
  switch (run.analysisStatus) {
    case "passed":
      return { ...base, status: "passed", summary: `${run.analysisCommand}: no findings` };
    case "failed":
      return {
        ...base,
        status: "failed",
        summary: `${run.analysisCommand}: findings (exit ${run.analysisExitCode})${advisory}`,
      };
    case "skipped":
      return {
        ...base,
        critical: false,
        status: "skipped",
        summary: `Skipped: ${run.analysisSummary ?? "no analyser"}`,
      };
    default:
      return {
        ...base,
        critical: false,
        status: "skipped",
        summary: "Analysis did not run for this run",
      };
  }
}

/** MD-2: the platform's Android build of a Flutter app. */
export function buildGate(
  run: {
    buildStatus: string | null;
    buildExitCode: number | null;
    buildSummary: string | null;
  },
  policy: GatePolicy,
): Gate {
  const base = {
    key: "build",
    label: "Android build",
    critical: policy.build === "required",
    source: "platform" as const,
  };
  if (policy.build === "off") {
    return { ...base, status: "skipped", summary: "The build is switched off for this project" };
  }
  switch (run.buildStatus) {
    case "passed":
      return { ...base, status: "passed", summary: "Debug APK built" };
    case "failed":
      return {
        ...base,
        status: "failed",
        summary: `The debug APK did not build (exit ${run.buildExitCode ?? "none"})${
          policy.build === "advisory" ? " (advisory)" : ""
        }`,
      };
    case "skipped":
      return {
        ...base,
        critical: false,
        status: "skipped",
        summary: `Skipped: ${run.buildSummary ?? "nothing to build"}`,
      };
    default:
      return { ...base, critical: false, status: "skipped", summary: "No build for this run" };
  }
}

/**
 * One gate per CI check on the commit (latest run of each), or one pending gate if unreadable.
 * MD-3: `expected` names checks a workflow on the commit declares; one that has not reported yet is
 * pending, so a missing check never passes by its absence.
 */
export function ciGates(
  checks: CheckRun[] | { error: string },
  policy: GatePolicy,
  expected: string[] = [],
): Gate[] {
  const critical = policy.ciChecks === "required";
  if ("error" in checks) {
    return [
      {
        key: "ci",
        label: "CI checks",
        status: "pending",
        critical,
        source: "github_checks",
        summary: `Could not read the checks: ${checks.error}`,
      },
    ];
  }
  const reported = checks
    .filter((c) => !policy.ignoredChecks.includes(c.name))
    .map((c) => ({
      key: `ci:${c.name}`,
      label: c.name,
      status: checkStatus(c),
      critical,
      source: "github_checks" as const,
      summary: c.status === "completed" ? (c.conclusion ?? "completed") : c.status,
      detailsUrl: c.detailsUrl,
    }));
  const names = new Set(checks.map((c) => c.name));
  const waiting = expected
    .filter((name) => !names.has(name) && !policy.ignoredChecks.includes(name))
    .map((name) => ({
      key: `ci:${name}`,
      label: name,
      status: "pending" as GateStatus,
      critical,
      source: "github_checks" as const,
      summary: "Not reported yet (the CI workflow on this commit runs it)",
    }));
  return [...reported, ...waiting];
}

function checkStatus(c: CheckRun): GateStatus {
  if (c.status !== "completed") return "pending";
  if (c.conclusion === "success" || c.conclusion === "neutral") return "passed";
  if (c.conclusion === "skipped") return "skipped";
  return "failed";
}

export interface ReviewFacts {
  status: "running" | "completed" | "failed";
  outcome: Outcome | null;
  round: number;
  /** Severities of this review's unresolved comments. */
  unresolved: Severity[];
  humanApprovalRequired: boolean;
  /** The review was of an older commit: there are new commits nobody reviewed. */
  stale?: boolean;
}

export function reviewGate(review: ReviewFacts | null, policy: GatePolicy): Gate {
  const base = {
    key: "code_review",
    label: "Independent code review",
    critical: true,
    source: "review" as const,
  };
  if (!review) return { ...base, status: "pending", summary: "Not reviewed yet" };
  if (review.status === "running")
    return { ...base, status: "pending", summary: `Round ${review.round} in progress` };
  if (review.stale) {
    return {
      ...base,
      status: "pending",
      summary: `New commits since round ${review.round}: a new review is needed`,
    };
  }
  if (review.status === "failed")
    return { ...base, status: "failed", summary: `Round ${review.round} failed; request it again` };
  const blocking = review.unresolved.filter((s) => policy.blockingSeverities.includes(s));
  if (blocking.length) {
    const counts = countBy(blocking);
    return {
      ...base,
      status: "failed",
      summary: `Unresolved: ${Object.entries(counts)
        .map(([s, n]) => `${n} ${s}`)
        .join(", ")}`,
    };
  }
  if (review.outcome === "rejected") {
    return { ...base, status: "failed", summary: "Rejected: a new implementation is needed" };
  }
  return {
    ...base,
    status: "passed",
    summary: `Round ${review.round}: ${review.outcome?.replaceAll("_", " ")}${review.humanApprovalRequired ? " (a person must also approve)" : ""}`,
  };
}

export interface Readiness {
  ready: boolean;
  /** Commit status for branch protection. */
  state: "success" | "pending" | "failure";
  blockers: string[];
}

export function readiness(gates: Gate[]): Readiness {
  const critical = gates.filter((g) => g.critical);
  const failed = critical.filter((g) => g.status === "failed");
  const pending = critical.filter((g) => g.status === "pending");
  const blockers = [
    ...failed.map((g) => `${g.label}: ${g.summary}`),
    ...pending.map((g) => `${g.label}: waiting (${g.summary})`),
  ];
  return {
    ready: blockers.length === 0,
    state: failed.length ? "failure" : pending.length ? "pending" : "success",
    blockers,
  };
}

function countBy(items: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[i] = (out[i] ?? 0) + 1;
  return out;
}

/** The diff the reviewer sees, capped; large files are listed but not shown. */
export function diffForReview(
  files: { path: string; status: string; additions: number; deletions: number; patch?: string }[],
  maxChars = 150_000,
): { text: string; truncated: boolean } {
  let text = "";
  let truncated = false;
  for (const f of files) {
    const head = `--- ${f.path} (${f.status}, +${f.additions} -${f.deletions})\n`;
    const body = f.patch ? `${f.patch}\n` : "(no textual diff: binary or too large)\n";
    if (text.length + head.length + body.length > maxChars) {
      text += head + "(omitted: the diff is too large to review in one pass)\n";
      truncated = true;
      continue;
    }
    text += head + body;
  }
  return { text, truncated };
}

/** New-file line numbers present in a unified diff patch (GitHub accepts comments only there). */
export function commentableLines(patch: string | undefined): Set<number> {
  const lines = new Set<number>();
  if (!patch) return lines;
  let n = 0;
  for (const l of patch.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      n = Number(h[1]);
      continue;
    }
    if (l.startsWith("-")) continue;
    if (l.startsWith("+") || l.startsWith(" ")) {
      lines.add(n);
      n++;
    }
  }
  return lines;
}
