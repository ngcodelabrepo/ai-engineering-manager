import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { REVIEW_OUTCOMES, REVIEW_SEVERITIES } from "../agents/roles/code-reviewer.js";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";
import { ticketRuns } from "../execution/execution.schema.js";
import type { RiskLevel, RiskReason, RiskRules } from "./risk.js";

/** Review module (spec Parts 10.2-10.5 and 12.3): independent review and quality gates. */
export const reviewSchema = pgSchema("review");

export const reviewStatusEnum = reviewSchema.enum("review_status", [
  "running",
  "completed",
  "failed",
]);
export const reviewOutcomeEnum = reviewSchema.enum("review_outcome", REVIEW_OUTCOMES);
export const severityEnum = reviewSchema.enum("severity", REVIEW_SEVERITIES);
export const gateStatusEnum = reviewSchema.enum("gate_status", [
  "pending",
  "passed",
  "failed",
  "skipped",
]);

/** One review round of a ticket run's pull request, by an agent other than the implementer. */
export const reviews = reviewSchema.table(
  "reviews",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id").notNull(),
    ticketRunId: uuid("ticket_run_id")
      .notNull()
      .references(() => ticketRuns.id),
    ticketId: uuid("ticket_id").notNull(),
    round: smallint("round").notNull(),
    status: reviewStatusEnum("status").notNull().default("running"),
    outcome: reviewOutcomeEnum("outcome"),
    summary: text("summary"),
    headSha: text("head_sha").notNull(),
    reviewerRole: text("reviewer_role").notNull(),
    reviewerModel: text("reviewer_model"),
    reviewerTier: smallint("reviewer_tier"),
    implementerModel: text("implementer_model").notNull(),
    implementerTier: smallint("implementer_tier").notNull(),
    /** The implementer ran at Tier 4: no stronger reviewer exists, so a person must approve. */
    humanApprovalRequired: boolean("human_approval_required").notNull().default(false),
    agentRunId: uuid("agent_run_id"),
    githubReviewId: integer("github_review_id"),
    error: text("error"),
    requestedBy: uuid("requested_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("reviews_run_round_idx").on(t.ticketRunId, t.round),
    uniqueIndex("reviews_one_running_idx")
      .on(t.ticketRunId)
      .where(sql`${t.status} = 'running'`),
  ],
);

/** A review comment: severity, category, where, what to do; resolved or waived by a person. */
export const reviewComments = reviewSchema.table(
  "comments",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    reviewId: uuid("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    severity: severityEnum("severity").notNull(),
    category: text("category").notNull(),
    /** File path, or "" for the whole change. */
    path: text("path").notNull(),
    /** Line in the new file, or 0 for the whole file. */
    line: integer("line").notNull(),
    body: text("body").notNull(),
    suggestion: text("suggestion").notNull().default(""),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** "resolved" (fixed) or "waived" (blocking comment accepted by an approver). */
    resolution: text("resolution"),
    resolutionNote: text("resolution_note"),
  },
  (t) => [index("comments_review_idx").on(t.reviewId, t.position)],
);

/** Current state of each quality gate for a ticket run's pull request. */
export const gateResults = reviewSchema.table(
  "gate_results",
  {
    ticketRunId: uuid("ticket_run_id")
      .notNull()
      .references(() => ticketRuns.id),
    key: text("key").notNull(),
    label: text("label").notNull(),
    status: gateStatusEnum("status").notNull(),
    /** A failed or pending critical gate prevents merging (spec 12.3). */
    critical: boolean("critical").notNull(),
    /** platform, github_checks or review */
    source: text("source").notNull(),
    summary: text("summary").notNull().default(""),
    detailsUrl: text("details_url"),
    headSha: text("head_sha").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ticketRunId, t.key] })],
);

/** A project's quality-gate settings (spec 12.3). Safety floors are enforced in code. */
export const gatePolicies = reviewSchema.table("gate_policies", {
  projectId: uuid("project_id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  /** Severities that block merging until resolved or waived. Always includes "blocker". */
  blockingSeverities: text("blocking_severities").array().notNull(),
  /** "required": every CI check on the commit must pass; "advisory": shown, not blocking. */
  ciChecks: text("ci_checks").notNull(),
  /** CI checks ignored entirely (e.g. a known-flaky job), by exact name. */
  ignoredChecks: text("ignored_checks").array().notNull(),
  /** Fix cycles before the ticket is escalated to a person (spec 10.4). */
  maxFixCycles: smallint("max_fix_cycles").notNull().default(3),
  /** MB-4: "required" (a QA agent writes acceptance tests that must pass) or "off". */
  qa: text("qa").notNull().default("required"),
  /** MC-4: static analysis findings "required" (block, and go to the fix loop), "advisory", "off". */
  analysis: text("analysis").notNull().default("advisory"),
  /** MD-2: the Android build of Flutter apps "required", "advisory" or "off". */
  build: text("build").notNull().default("advisory"),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * MB-7: a project's own change-risk rules (patterns, size thresholds, complexity). No row means
 * the platform defaults (review/risk.ts DEFAULT_RISK_RULES).
 */
export const riskPolicies = reviewSchema.table("risk_policies", {
  projectId: uuid("project_id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  rules: jsonb("rules").$type<RiskRules>().notNull(),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * MB-7: the change risk of a run's pull request at one commit, under one version of the rules
 * (rulesHash). Recomputed when either changes; the latest is what the run shows.
 */
export const riskAssessments = reviewSchema.table(
  "risk_assessments",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    ticketRunId: uuid("ticket_run_id")
      .notNull()
      .references(() => ticketRuns.id),
    headSha: text("head_sha").notNull(),
    rulesHash: text("rules_hash").notNull(),
    level: text("level").$type<RiskLevel>().notNull(),
    reasons: jsonb("reasons").$type<RiskReason[]>().notNull(),
    files: integer("files").notNull(),
    linesChanged: integer("lines_changed"),
    /** Why line counts are missing, when they are (e.g. GitHub unreachable). */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("risk_assessments_run_head_rules_idx").on(t.ticketRunId, t.headSha, t.rulesHash),
  ],
);

export type RiskAssessmentRow = typeof riskAssessments.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type ReviewCommentRow = typeof reviewComments.$inferSelect;
export type GateResultRow = typeof gateResults.$inferSelect;
