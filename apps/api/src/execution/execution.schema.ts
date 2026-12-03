import { sql } from "drizzle-orm";
import { index, integer, pgSchema, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    agentSummary: text("agent_summary"),
    /** Last part of the run's log: agent messages, tool calls, git output (capped). */
    log: text("log"),
    headSha: text("head_sha"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    error: text("error"),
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

export type TicketRunRow = typeof ticketRuns.$inferSelect;
