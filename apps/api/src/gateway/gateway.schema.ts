import {
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Model Gateway tables (plan doc, Section 4): the cost ledger and budget alerts. */
export const gatewaySchema = pgSchema("gateway");

export const invocationStatusEnum = gatewaySchema.enum("invocation_status", [
  "reserved",
  "completed",
  "failed",
]);

/**
 * One row per model call. A call first *reserves* its worst-case cost (under a per-org lock),
 * so parallel calls can't overspend; it is then settled with the real cost from the response.
 */
export const modelInvocations = gatewaySchema.table(
  "model_invocations",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    ticketId: text("ticket_id"),
    /** "provider/model_id" */
    model: text("model").notNull(),
    attempt: smallint("attempt").notNull(),
    status: invocationStatusEnum("status").notNull().default("reserved"),
    maxTokens: integer("max_tokens").notNull(),
    reservedUsd: numeric("reserved_usd", { precision: 12, scale: 6, mode: "number" }).notNull(),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    latencyMs: integer("latency_ms"),
    stopReason: text("stop_reason"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("model_invocations_org_created_idx").on(t.orgId, t.createdAt),
    index("model_invocations_run_idx").on(t.runId),
    index("model_invocations_ticket_idx").on(t.ticketId),
  ],
);

/** A budget threshold (50%, 80%, 100%) is reported once per organisation and month. */
export const budgetAlerts = gatewaySchema.table(
  "budget_alerts",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** "YYYY-MM" in UTC */
    month: text("month").notNull(),
    thresholdPct: smallint("threshold_pct").notNull(),
    spentUsd: numeric("spent_usd", { precision: 12, scale: 6, mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.month, t.thresholdPct] })],
);

export type ModelInvocationRow = typeof modelInvocations.$inferSelect;
