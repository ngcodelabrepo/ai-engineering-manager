import {
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Agent roles and runs (plan doc, Section 3). Agents are configurations, not processes. */
export const agentsSchema = pgSchema("agents");

export const runStatusEnum = agentsSchema.enum("run_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
]);

export const agentRoles = agentsSchema.table("agent_roles", {
  id: uuid("id").primaryKey().$defaultFn(uuidv7),
  /** Stable key used in code, e.g. "product_manager". */
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Immutable snapshot of a role's instructions. A changed prompt or schema becomes a new
 * version; runs point at the exact version they used.
 */
export const agentRoleVersions = agentsSchema.table(
  "agent_role_versions",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    roleId: uuid("role_id")
      .notNull()
      .references(() => agentRoles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** sha256 of the definition, so an unchanged definition is never re-versioned. */
    contentHash: text("content_hash").notNull(),
    systemPrompt: text("system_prompt").notNull(),
    /** Allocation responsibility, e.g. "requirements_analysis". */
    responsibility: text("responsibility").notNull(),
    outputSchema: jsonb("output_schema").$type<Record<string, unknown>>().notNull(),
    maxTokens: integer("max_tokens").notNull(),
    tools: text("tools").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_role_versions_role_version_idx").on(t.roleId, t.version),
    uniqueIndex("agent_role_versions_role_hash_idx").on(t.roleId, t.contentHash),
  ],
);

/** One invocation of a role against one task. */
export const agentRuns = agentsSchema.table(
  "agent_runs",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    ticketId: text("ticket_id"),
    roleVersionId: uuid("role_version_id")
      .notNull()
      .references(() => agentRoleVersions.id),
    status: runStatusEnum("status").notNull().default("queued"),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    /** Model and effort actually used on the final attempt. */
    model: text("model"),
    effort: text("effort"),
    allocationId: uuid("allocation_id"),
    attempts: smallint("attempts").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    error: text("error"),
    /** Set by workflows: a retried workflow step reuses its finished run instead of paying twice. */
    idempotencyKey: text("idempotency_key").unique(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_runs_org_created_idx").on(t.orgId, t.createdAt),
    index("agent_runs_project_idx").on(t.projectId, t.createdAt),
  ],
);

export type AgentRoleVersionRow = typeof agentRoleVersions.$inferSelect;
export type AgentRunRow = typeof agentRuns.$inferSelect;
