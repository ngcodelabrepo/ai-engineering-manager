import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";
import { tickets } from "../planning/planning.schema.js";

/** Execution module (spec Part 9): agents implementing tickets in sandboxes. */
export const executionSchema = pgSchema("execution");

export const RUN_STATUSES = [
  "queued",
  "preparing",
  "implementing",
  "verifying",
  "pushing",
  "pr_opened",
  "merged",
  "failed",
  "timed_out",
] as const;
export const ticketRunStatusEnum = executionSchema.enum("run_status", RUN_STATUSES);
export const ACTIVE_RUN_STATUSES = [
  "queued",
  "preparing",
  "implementing",
  "verifying",
  "pushing",
] as const;

/** One attempt by an agent to implement one ticket, from clone to pull request. */
export const ticketRuns = executionSchema.table(
  "ticket_runs",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id").notNull(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    attempt: integer("attempt").notNull(),
    status: ticketRunStatusEnum("status").notNull().default("queued"),
    /** "agent": the Claude Agent SDK; "scripted": the free pipeline check when model calls are off. */
    mode: text("mode").notNull(),
    /** Allocated registry models, fallback order, comma-separated. */
    model: text("model").notNull(),
    effort: text("effort"),
    allocationId: uuid("allocation_id"),
    branch: text("branch").notNull(),
    workflowId: text("workflow_id"),
    testCommand: text("test_command"),
    testExitCode: integer("test_exit_code"),
    /** Last part of the test output (capped). */
    testOutput: text("test_output"),
    changedFiles: text("changed_files").array(),
    /**
     * QA (MB-4): a QA agent adds tests for the acceptance criteria, then the platform runs the
     * whole test command again. "passed" / "failed" (those tests), "error" (the QA agent could
     * not write them), null when QA did not run (switched off, or a run from before MB-4).
     */
    qaStatus: text("qa_status"),
    qaExitCode: integer("qa_exit_code"),
    qaFiles: text("qa_files").array(),
    qaSummary: text("qa_summary"),
    qaModel: text("qa_model"),
    /** Last part of the test output after QA's tests were added (capped). */
    qaOutput: text("qa_output"),
    /**
     * MC-4: the language's static analysis, run by the platform after the tests. "passed" /
     * "failed", "skipped" (the repository has no analyser; analysisSummary says why, or the
     * gate is off), null for runs from before MC-4.
     */
    analysisStatus: text("analysis_status"),
    /** MC-5: the implementer configuration (agent role key and version) the run used. */
    /**
     * MD-2: the Android build after the tests and analysis (Flutter apps). "passed" / "failed",
     * "skipped" (not an app, or the gate is off; buildSummary says why), null before MD-2.
     */
    buildStatus: text("build_status"),
    buildCommand: text("build_command"),
    buildExitCode: integer("build_exit_code"),
    buildSummary: text("build_summary"),
    buildOutput: text("build_output"),
    buildDurationMs: integer("build_duration_ms"),
    implementerRole: text("implementer_role"),
    implementerRoleVersion: integer("implementer_role_version"),
    analysisCommand: text("analysis_command"),
    analysisExitCode: integer("analysis_exit_code"),
    analysisSummary: text("analysis_summary"),
    /** Last part of the analyser's output (capped). */
    analysisOutput: text("analysis_output"),
    agentSummary: text("agent_summary"),
    /** Last part of the run's log: agent messages, tool calls, git output (capped). */
    log: text("log"),
    headSha: text("head_sha"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    error: text("error"),
    /** Set when the fix loop gave up: why, and what is still open, for a person to act on. */
    escalation: text("escalation"),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("ticket_runs_ticket_idx").on(t.ticketId, t.createdAt),
    // One active run per ticket at a time.
    uniqueIndex("ticket_runs_one_active_idx")
      .on(t.ticketId)
      .where(sql`${t.status} in ('queued', 'preparing', 'implementing', 'verifying', 'pushing')`),
  ],
);

/** Why a fix cycle ran. */
export const fixTriggerEnum = executionSchema.enum("fix_trigger", [
  "review",
  "ci",
  "qa",
  "analysis",
  "build",
]);
export const fixStatusEnum = executionSchema.enum("fix_status", ["running", "pushed", "failed"]);

/**
 * One round of the fix loop (spec 10.4): the agent addresses the latest findings on the same
 * branch, the platform re-runs the tests, pushes, and a new review round follows.
 */
export const fixCycles = executionSchema.table(
  "fix_cycles",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    ticketRunId: uuid("ticket_run_id")
      .notNull()
      .references(() => ticketRuns.id),
    cycle: smallint("cycle").notNull(),
    trigger: fixTriggerEnum("trigger").notNull(),
    status: fixStatusEnum("status").notNull().default("running"),
    /** The findings the agent was asked to address. */
    addressing: jsonb("addressing").$type<Record<string, unknown>>().notNull(),
    reviewId: uuid("review_id"),
    headShaBefore: text("head_sha_before"),
    headShaAfter: text("head_sha_after"),
    testExitCode: integer("test_exit_code"),
    agentSummary: text("agent_summary"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("fix_cycles_run_cycle_idx").on(t.ticketRunId, t.cycle)],
);

/** MD-2: files a run built (a debug APK), kept in object storage until they expire. */
export const buildArtifacts = executionSchema.table(
  "build_artifacts",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    ticketRunId: uuid("ticket_run_id")
      .notNull()
      .references(() => ticketRuns.id),
    /** "apk" for now; CI artifacts come with MD-3. */
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    /** The commit it was built from. */
    headSha: text("head_sha"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Set when the expired file was removed from storage. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("build_artifacts_run_idx").on(t.ticketRunId),
    index("build_artifacts_expires_idx").on(t.expiresAt),
  ],
);

export type BuildArtifactRow = typeof buildArtifacts.$inferSelect;
export type TicketRunRow = typeof ticketRuns.$inferSelect;
export type FixCycleRow = typeof fixCycles.$inferSelect;
