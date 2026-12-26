import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgSchema,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Evaluation module (MA-14): sample repositories x tickets, scored per role and model. */
export const evalSchema = pgSchema("eval");

export const evalRunStatusEnum = evalSchema.enum("run_status", [
  "running",
  "completed",
  "failed",
  "interrupted",
]);
export const evalCaseStatusEnum = evalSchema.enum("case_status", [
  "pending",
  "running",
  "passed",
  "partial",
  "failed",
]);

/** The project an organisation dedicated to a suite (never one of its real projects). */
export const suiteProjects = evalSchema.table(
  "suite_projects",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    suite: text("suite").notNull(),
    projectId: uuid("project_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("suite_projects_org_suite_idx").on(t.orgId, t.suite),
    uniqueIndex("suite_projects_project_idx").on(t.projectId),
  ],
);

/** One manual run of a suite: every case, one after another. */
export const evalRuns = evalSchema.table(
  "runs",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id").notNull(),
    planId: uuid("plan_id").notNull(),
    suite: text("suite").notNull(),
    /** "agent" (real model calls) or "scripted" (model calls off: checks the pipeline only). */
    mode: text("mode").notNull(),
    status: evalRunStatusEnum("status").notNull().default("running"),
    score: real("score"),
    costUsd: real("cost_usd").notNull().default(0),
    error: text("error"),
    triggeredBy: uuid("triggered_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("eval_runs_org_idx").on(t.orgId, t.createdAt),
    // One evaluation at a time per organisation.
    uniqueIndex("eval_runs_one_running_idx")
      .on(t.orgId)
      .where(sql`${t.status} = 'running'`),
  ],
);

/** One ticket of a suite in one evaluation run. */
export const evalCases = evalSchema.table(
  "cases",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    evalRunId: uuid("eval_run_id")
      .notNull()
      .references(() => evalRuns.id),
    caseKey: text("case_key").notNull(),
    position: integer("position").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    ticketRunId: uuid("ticket_run_id"),
    status: evalCaseStatusEnum("status").notNull().default("pending"),
    role: text("role").notNull(),
    model: text("model"),
    score: real("score"),
    fixCycles: integer("fix_cycles").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    durationMs: integer("duration_ms"),
    detail: text("detail"),
    /** MD-6: the ticket run's Android build (passed, failed, skipped), for Flutter app suites. */
    buildStatus: text("build_status"),
    /** Review suites: the change has a planted defect (null for implementation suites). */
    expectDefect: boolean("expect_defect"),
    /** Review suites: the reviewer left at least one blocking comment. */
    flagged: boolean("flagged"),
    /** Review suites: a blocking comment points at the defect's file. */
    located: boolean("located"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("eval_cases_run_key_idx").on(t.evalRunId, t.caseKey)],
);

/**
 * A suite's score for one role and model in one evaluation run, with the baseline it was
 * compared to. `regression` is the alert: a drop of more than 10% of the baseline.
 */
export const evalScores = evalSchema.table(
  "scores",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    evalRunId: uuid("eval_run_id")
      .notNull()
      .references(() => evalRuns.id),
    suite: text("suite").notNull(),
    role: text("role").notNull(),
    model: text("model").notNull(),
    mode: text("mode").notNull(),
    cases: integer("cases").notNull(),
    passed: integer("passed").notNull(),
    score: real("score").notNull(),
    costUsd: real("cost_usd").notNull().default(0),
    baselineScore: real("baseline_score"),
    baselineScoreId: uuid("baseline_score_id"),
    changePct: real("change_pct"),
    regression: boolean("regression").notNull().default(false),
    /** Review suites: share of planted defects the reviewer blocked on. */
    recall: real("recall"),
    /** Review suites: share of clean changes the reviewer wrongly blocked. */
    falsePositiveRate: real("false_positive_rate"),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("eval_scores_series_idx").on(t.orgId, t.suite, t.role, t.model, t.mode, t.createdAt),
    uniqueIndex("eval_scores_run_role_model_idx").on(t.evalRunId, t.role, t.model),
  ],
);

export type EvalRunRow = typeof evalRuns.$inferSelect;
export type EvalCaseRow = typeof evalCases.$inferSelect;
export type EvalScoreRow = typeof evalScores.$inferSelect;
