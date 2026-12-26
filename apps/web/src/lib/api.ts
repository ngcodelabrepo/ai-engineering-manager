import "server-only";
import { notFound, redirect } from "next/navigation";
import { getApiToken } from "./session";
import type { Language } from "./languages";
import { loginUrl, stepUpLoginUrl } from "./step-up";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

const API_URL = () => process.env.API_URL ?? "http://127.0.0.1:3001/api/v1";

/**
 * Calls the platform API from the server with the caller's access token. Browsers never
 * see the token. Throws ApiError for non-2xx responses.
 */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const token = await getApiToken();
  if (!token) throw new ApiError(401, "unauthenticated", "not signed in");
  const res = await fetch(API_URL() + path, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const code = data?.code ?? data?.message?.code;
    const message =
      typeof data?.message === "string" ? data.message : (data?.message?.message ?? res.statusText);
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}

/**
 * Turns API errors on page loads into the right navigation: sign in again, step up to MFA,
 * or a 404 for things the caller may not see. Anything else is rethrown.
 */
export function handlePageError(err: unknown, currentPath: string): never {
  if (err instanceof ApiError) {
    if (err.status === 401) redirect(loginUrl(currentPath));
    if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(currentPath));
    if (err.status === 403 || err.status === 404) notFound();
  }
  throw err;
}

// Shapes returned by the API (subset used by the web app).
export interface Org {
  id: string;
  name: string;
  slug: string;
  role: string;
}
export interface Me {
  user: { id: string; email: string | null; name: string | null };
  organizations: Org[];
}
export interface Project {
  id: string;
  name: string;
  description: string;
  autonomyMode: string;
  status: string;
  createdAt: string;
}
export interface Member {
  userId: string;
  email: string | null;
  name: string | null;
  role: string;
}
export interface Requirement {
  requirementId: string;
  kind: string;
  version: number;
  body: string;
}
export interface TechPreference {
  layer: string;
  preference: string;
  isHardConstraint: boolean;
}
export interface UserStory {
  id: string;
  asA: string;
  iWant: string;
  soThat: string;
  priority: "must" | "should" | "could";
  acceptanceCriteria: string[];
  requirementIds: string[];
}
export interface RequirementsAnalysis {
  summary: string;
  userStories: UserStory[];
  missingRequirements: string[];
  openQuestions: string[];
  risks: string[];
}
export interface AgentRun {
  id: string;
  role: string;
  roleVersion: number;
  status: "queued" | "running" | "succeeded" | "failed";
  model: string | null;
  effort: string | null;
  attempts: number;
  costUsd: number;
  error: string | null;
  output: RequirementsAnalysis | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface OpenRisk {
  risk: string;
  raisedBy: string;
  severity: "blocker" | "major" | "minor";
}
export interface ArchitectureVersionSummary {
  id: string;
  number: number;
  status: "generating" | "draft" | "approved" | "superseded" | "failed";
  error: string | null;
  createdAt: string;
  lockedAt: string | null;
}
export interface DecisionOption {
  id: string;
  technology: string;
  summary: string;
  advantages: string[];
  disadvantages: string[];
  scalability: string;
  performance: string;
  security: string;
  operationalComplexity: string;
  cost: string;
  compatibility: string;
  recommended: boolean;
}
export interface Decision {
  id: string;
  category: string;
  title: string;
  context: string;
  status: "proposed" | "approved" | "rejected" | "replacement_requested";
  source: "ai" | "user";
  recommended: string;
  rationale: string;
  dependsOn: string[];
  selected: string | null;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  options: DecisionOption[];
}
export interface DiscussionMessage {
  id: string;
  round: number;
  role: string;
  kind: string;
  body: Record<string, unknown>;
}
export interface Adr {
  id: string;
  number: number;
  title: string;
  body: string;
}
export interface ArchitectureVersion extends ArchitectureVersionSummary {
  projectId: string;
  summary: string | null;
  openRisks: OpenRisk[];
  decisions: Decision[];
  discussion: DiscussionMessage[];
  adrs: Adr[];
}
export interface PlanSummary {
  id: string;
  number: number;
  status: "generating" | "ready" | "superseded" | "failed";
  error: string | null;
  architectureVersionId: string;
  createdAt: string;
}
export interface PlanTicket {
  id: string;
  key: string;
  epicKey: string;
  parentKey: string | null;
  title: string;
  description: string;
  businessContext: string;
  technicalContext: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  priority: string;
  complexity: string;
  assignedRole: string;
  requiredSkills: string[];
  deliverables: string[];
  testingRequirements: string[];
  reviewRequirements: string[];
  service: string;
  userStoryIds: string[];
  status: string;
  onCriticalPath: boolean;
  architectureVersionId: string;
  latestRun: { id: string; status: string; prUrl: string | null } | null;
}
export interface Plan extends PlanSummary {
  projectId: string;
  summary: string | null;
  architectureVersion: { id: string; number: number } | null;
  milestones: { id: string; key: string; title: string; goal: string }[];
  epics: { id: string; key: string; milestoneKey: string; title: string; description: string }[];
  tickets: PlanTicket[];
}
export interface GitHubOverview {
  configured: boolean;
  appSlug: string | null;
  installations: {
    id: string;
    githubInstallationId: number;
    accountLogin: string;
    accountType: string;
    suspended: boolean;
  }[];
}
export interface GitHubRepo {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  linkedProjectId: string | null;
}
export interface RepositoryLink {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  githubRepoId: number;
  createdAt: string;
  /** MC-1: null until detected (TypeScript is used meanwhile). */
  language: Language | null;
  languageSource: "detected" | "manual" | null;
  /** What runs use: language, sandbox image and the package hosts they may reach. */
  profile: { language: Language; label: string; image: string; allowHosts: string[] };
}
export interface TicketRun {
  id: string;
  ticketId: string;
  attempt: number;
  status:
    | "queued"
    | "preparing"
    | "implementing"
    | "verifying"
    | "pushing"
    | "pr_opened"
    | "failed"
    | "timed_out";
  mode: "agent" | "scripted";
  model: string;
  branch: string;
  testCommand: string | null;
  testExitCode: number | null;
  testOutput: string | null;
  qaStatus: "passed" | "failed" | "error" | null;
  qaExitCode: number | null;
  qaFiles: string[] | null;
  qaSummary: string | null;
  qaModel: string | null;
  qaOutput: string | null;
  /** MC-4: the platform's static analysis after the tests. */
  analysisStatus: "passed" | "failed" | "skipped" | null;
  /** MC-5: the implementer configuration that wrote the change. */
  /** MD-2: the Android build of a Flutter app. */
  buildStatus: "passed" | "failed" | "skipped" | null;
  buildExitCode: number | null;
  buildSummary: string | null;
  buildOutput: string | null;
  buildDurationMs: number | null;
  implementerRole: string | null;
  implementerRoleVersion: number | null;
  analysisCommand: string | null;
  analysisExitCode: number | null;
  analysisSummary: string | null;
  analysisOutput: string | null;
  changedFiles: string[] | null;
  agentSummary: string | null;
  log: string | null;
  prNumber: number | null;
  prUrl: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  costUsd: number;
  modelCalls: number;
  ticket: { key: string; title: string; planId: string };
  escalation: string | null;
  escalatedAt: string | null;
  fixCycles: {
    id: string;
    cycle: number;
    trigger: "review" | "ci";
    status: "running" | "pushed" | "failed";
    headShaAfter: string | null;
    testExitCode: number | null;
    agentSummary: string | null;
    error: string | null;
    addressing: {
      comments: { severity: string; body: string }[];
      failedChecks: { name: string }[];
    };
  }[];
}
export interface ReviewComment {
  id: string;
  severity: "blocker" | "major" | "minor" | "suggestion";
  category: string;
  path: string;
  line: number;
  body: string;
  suggestion: string;
  resolvedAt: string | null;
  resolution: "resolved" | "waived" | null;
  resolutionNote: string | null;
}
export interface Review {
  id: string;
  round: number;
  status: "running" | "completed" | "failed";
  outcome: "approved" | "approved_with_suggestions" | "changes_requested" | "rejected" | null;
  summary: string | null;
  reviewerModel: string | null;
  reviewerTier: number | null;
  implementerModel: string;
  implementerTier: number;
  humanApprovalRequired: boolean;
  error: string | null;
  createdAt: string;
  comments: ReviewComment[];
}
export interface GateResult {
  key: string;
  label: string;
  status: "pending" | "passed" | "failed" | "skipped";
  critical: boolean;
  summary: string;
  detailsUrl: string | null;
}
export interface MergeReadiness {
  ready: boolean;
  state: "success" | "pending" | "failure";
  blockers: string[];
  gates: GateResult[];
  humanApprovalRequired: boolean;
  risk?: RiskView | null;
}
export interface MergeRequest {
  id: string;
  ticketRunId: string;
  prNumber: number;
  headSha: string;
  status: "pending" | "approved" | "rejected" | "merged" | "refused" | "superseded";
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  mergeCommitSha: string | null;
  error: string | null;
  /** MB-8: approved by autonomous mode, not a person. */
  auto: boolean;
  /** MB-8: why autonomous mode left it to a person. */
  autoSkipped: string | null;
  createdAt: string;
  ticket?: { key: string; title: string; planId: string };
  run?: { branch: string; prUrl: string | null; attempt: number };
}

export interface EvalSuite {
  id: string;
  title: string;
  kind: "implementation" | "review";
  role: string;
  repository: string;
  cases: { key: string; title: string }[];
  projectId: string | null;
  repositoryLinked: string | null;
  estimate: {
    live: boolean;
    mode: string;
    cases: number;
    maxUsd: number;
    perTicketCapUsd: number;
    monthlyCapUsd: number;
  };
}

export interface EvalScore {
  id: string;
  evalRunId: string;
  suite: string;
  role: string;
  model: string;
  mode: string;
  cases: number;
  passed: number;
  score: number;
  costUsd: number;
  baselineScore: number | null;
  changePct: number | null;
  regression: boolean;
  recall: number | null;
  falsePositiveRate: number | null;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface EvalRun {
  id: string;
  suite: string;
  mode: string;
  status: "running" | "completed" | "failed" | "interrupted";
  score: number | null;
  costUsd: number;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface EvalCase {
  id: string;
  caseKey: string;
  title: string;
  status: "pending" | "running" | "passed" | "partial" | "failed";
  role: string;
  model: string | null;
  score: number | null;
  fixCycles: number;
  /** MD-6: the run's Android build (passed, failed, skipped), for suites that score builds. */
  buildStatus: string | null;
  expectDefect: boolean | null;
  flagged: boolean | null;
  located: boolean | null;
  costUsd: number;
  durationMs: number | null;
  detail: string | null;
  ticketRunId: string | null;
  prUrl: string | null;
}

export interface TraceRun {
  id: string;
  attempt: number;
  status: string;
  active: boolean;
  mode: string;
  model: string;
  effort: string | null;
  branch: string;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  testCommand: string | null;
  testExitCode: number | null;
  changedFiles: string[];
  agentSummary: string | null;
  error: string | null;
  escalation: string | null;
  createdAt: string;
  completedAt: string | null;
  cost: { implementationUsd: number; qaUsd: number; reviewUsd: number };
  risk: RiskView | null;
  qa: {
    status: "passed" | "failed" | "error" | null;
    exitCode: number | null;
    files: string[];
    summary: string | null;
    model: string | null;
  };
  commits: { sha: string; message: string; author: string; date: string }[] | null;
  commitsError: string | null;
  fixCycles: {
    cycle: number;
    trigger: string;
    status: string;
    headShaAfter: string | null;
    testExitCode: number | null;
    error: string | null;
  }[];
  reviews: {
    id: string;
    round: number;
    status: string;
    outcome: string | null;
    summary: string | null;
    headSha: string;
    reviewerModel: string | null;
    reviewerTier: number | null;
    humanApprovalRequired: boolean;
    error: string | null;
    costUsd: number;
    comments: {
      id: string;
      severity: string;
      category: string;
      path: string;
      line: number;
      body: string;
      resolution: string | null;
    }[];
  }[];
  mergeRequests: {
    id: string;
    status: string;
    headSha: string;
    note: string | null;
    error: string | null;
    mergeCommitSha: string | null;
  }[];
}

export interface TicketTrace {
  ticket: {
    id: string;
    key: string;
    title: string;
    description: string;
    status: string;
    complexity: string;
    priority: string;
    assignedRole: string;
    acceptanceCriteria: string[];
    planId: string;
    projectId: string;
  };
  repository: string | null;
  costs: {
    totalUsd: number;
    implementationUsd: number;
    qaUsd: number;
    reviewUsd: number;
    otherUsd: number;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    byModel: { model: string; usd: number; calls: number }[];
  };
  runs: TraceRun[];
  timeline: { at: string; action: string; actor: string }[];
}

export interface NotificationItem {
  id: string;
  orgId: string;
  orgName: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferences {
  emailConfigured: boolean;
  kinds: { kind: string; label: string; inApp: boolean; email: boolean; custom: boolean }[];
}

export interface CostView {
  month: string;
  live: boolean;
  limits: { monthlyUsd: number; perRunUsd: number; perTicketUsd: number };
  spentUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  usedPct: number | null;
  calls: number;
  alerts: { thresholdPct: number; createdAt: string }[];
  byDay: { day: string; usd: number; calls: number }[];
  byModel: { model: string; usd: number; calls: number }[];
  byProject: { projectId: string | null; name: string; usd: number; calls: number }[];
  byRole: { role: string; usd: number; calls: number }[];
  byTicket: { ticketId: string | null; usd: number; calls: number }[];
}

/** MB-7: a pull request's change risk at one commit. */
export interface RiskView {
  level: "low" | "medium" | "high";
  reasons: { rule: string; level: "low" | "medium" | "high"; detail: string }[];
  files: number;
  linesChanged: number | null;
  note: string | null;
  headSha: string;
  assessedAt: string;
}

export interface RiskRules {
  patterns: { name: string; level: "medium" | "high"; globs: string[] }[];
  size: { mediumLines: number; highLines: number; mediumFiles: number; highFiles: number };
  complexity: Record<"low" | "medium" | "high", "low" | "medium" | "high">;
}

/** MB-8: a project's autonomous mode. */
export interface AutonomyView {
  enabled: boolean;
  paused: boolean;
  pauseReason: string | null;
  pausedAt: string | null;
  dailyLimit: number;
  minEvalScore: number;
  evalMaxAgeDays: number;
  enabledAt: string | null;
  autoMergesLast24h: number;
  recent: {
    id: string;
    ticketRunId: string;
    prNumber: number;
    status: string;
    decidedAt: string | null;
    key: string;
    title: string;
  }[];
}

/** MD-2: a file a run built. */
export interface BuildArtifact {
  id: string;
  kind: "apk";
  name: string;
  sizeBytes: number;
  sha256: string;
  headSha: string | null;
  expiresAt: string;
  deletedAt: string | null;
  createdAt: string;
}

/** MD-3: the platform's Flutter CI workflow for a project's repository. */
export interface CiWorkflowStatus {
  eligible: boolean;
  reason: string | null;
  path: string;
  installed: boolean;
  otherWorkflows: string[];
  checks: string[];
  proposal: {
    number: number;
    url: string;
    proposedAt: string | null;
    state: "open" | "merged" | "closed" | "unknown";
  } | null;
}

/** MD-3: files the repository's GitHub Actions runs uploaded for a run's commit. */
export interface CiArtifacts {
  available: boolean;
  reason: string | null;
  artifacts: {
    name: string;
    sizeBytes: number;
    expired: boolean;
    expiresAt: string | null;
    /** MD-5: GitHub's "sha256:…" checksum of the zip, when it gives one. */
    digest: string | null;
    runUrl: string;
    workflowName: string;
  }[];
}
