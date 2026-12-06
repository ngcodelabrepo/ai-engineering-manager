import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  pgSchema,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";
import { ticketRuns } from "../execution/execution.schema.js";

/** Merge module (spec 10.5): the only way agent code reaches the default branch. */
export const mergeSchema = pgSchema("merge");

export const requestStatusEnum = mergeSchema.enum("request_status", [
  "pending",
  "approved",
  "rejected",
  "merged",
  "refused",
  "superseded",
]);

/**
 * A human approval request for one exact commit of a pull request (Supervised mode). Raised when
 * every quality gate passed; an approval is valid only for the commit it names.
 */
export const mergeRequests = mergeSchema.table(
  "requests",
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
    prNumber: smallint("pr_number").notNull(),
    /** The commit the gates passed on, and the only commit an approval may merge. */
    headSha: text("head_sha").notNull(),
    status: requestStatusEnum("status").notNull().default("pending"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    note: text("note"),
    mergeCommitSha: text("merge_commit_sha"),
    /** Why GitHub (branch protection) or a pre-merge check refused the merge. */
    error: text("error"),
    /** MB-8: approved by autonomous mode, not a person. */
    auto: boolean("auto").notNull().default(false),
    /** MB-8: why autonomous mode left this to a person (it was on for the project). */
    autoSkipped: text("auto_skipped"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("requests_org_status_idx").on(t.orgId, t.status),
    // At most one open request per run.
    uniqueIndex("requests_one_open_idx")
      .on(t.ticketRunId)
      .where(sql`${t.status} in ('pending', 'approved')`),
  ],
);

export type MergeRequestRow = typeof mergeRequests.$inferSelect;

/**
 * MB-8: a project's autonomous mode. Off unless the owner turns it on (with MFA). `paused` is the
 * kill switch: anyone who can approve merges, or an admin, can pull it; resuming is the owner's.
 */
export const autonomyPolicies = mergeSchema.table("autonomy_policies", {
  projectId: uuid("project_id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  enabled: boolean("enabled").notNull().default(false),
  paused: boolean("paused").notNull().default(false),
  pauseReason: text("pause_reason"),
  pausedBy: uuid("paused_by").references(() => users.id),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  /** Automatic merges allowed in any 24 hours. */
  dailyLimit: smallint("daily_limit").notNull().default(3),
  /** The implementer's role and model need a recent evaluation score at least this (0-1). */
  minEvalScore: real("min_eval_score").notNull().default(0.8),
  /** "Recent": the evaluation finished within this many days. */
  evalMaxAgeDays: smallint("eval_max_age_days").notNull().default(14),
  enabledBy: uuid("enabled_by").references(() => users.id),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AutonomyPolicyRow = typeof autonomyPolicies.$inferSelect;
