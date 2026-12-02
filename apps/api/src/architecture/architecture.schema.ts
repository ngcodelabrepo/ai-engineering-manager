import { sql } from "drizzle-orm";
import {
  boolean,
  check,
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

/** Architecture module (plan doc, Section 5). Approval and locking arrive with MA-6. */
export const architectureSchema = pgSchema("architecture");

export const versionStatusEnum = architectureSchema.enum("version_status", [
  "generating",
  "draft",
  "approved",
  "superseded",
  "failed",
]);
/** A locked (approved) version is the source of truth; only one per project at a time. */
export const decisionStatusEnum = architectureSchema.enum("decision_status", [
  "proposed",
  "approved",
  "rejected",
  "replacement_requested",
]);
export const decisionSourceEnum = architectureSchema.enum("decision_source", ["ai", "user"]);
export const messageKindEnum = architectureSchema.enum("message_kind", [
  "proposal",
  "objections",
  "revision",
  "consolidation",
]);

export interface OpenRisk {
  risk: string;
  raisedBy: string;
  severity: "blocker" | "major" | "minor";
}

export const architectureVersions = architectureSchema.table(
  "architecture_versions",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    status: versionStatusEnum("status").notNull().default("generating"),
    summary: text("summary"),
    openRisks: jsonb("open_risks").$type<OpenRisk[]>().notNull().default([]),
    workflowId: text("workflow_id"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => users.id),
  },
  (t) => [
    uniqueIndex("architecture_versions_project_number_idx").on(t.projectId, t.number),
    uniqueIndex("architecture_versions_one_approved_idx")
      .on(t.projectId)
      .where(sql`${t.status} = 'approved'`),
    check("locked_when_approved", sql`${t.status} <> 'approved' or ${t.lockedAt} is not null`),
  ],
);

export const decisions = architectureSchema.table(
  "decisions",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    versionId: uuid("version_id")
      .notNull()
      .references(() => architectureVersions.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    title: text("title").notNull(),
    context: text("context").notNull(),
    status: decisionStatusEnum("status").notNull().default("proposed"),
    /** "user" when the owner fixed this choice (a hard-constraint preference); otherwise "ai". */
    source: decisionSourceEnum("source").notNull(),
    recommended: text("recommended").notNull(),
    rationale: text("rationale").notNull(),
    dependsOn: text("depends_on").array().notNull().default([]),
    /** The technology the owner chose; may differ from the AI recommendation. */
    selected: text("selected"),
    /** Why it was rejected, or why it needs another look (e.g. a decision it depends on changed). */
    note: text("note"),
    /** A person, never an agent: approval requires a user ID (DB check below). */
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("decisions_version_category_idx").on(t.versionId, t.category),
    check(
      "approved_by_a_person",
      sql`${t.status} <> 'approved' or (${t.decidedBy} is not null and ${t.selected} is not null)`,
    ),
  ],
);

/** Architecture Decision Records, written when a version is approved and locked. */
export const adrs = architectureSchema.table(
  "adrs",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    versionId: uuid("version_id")
      .notNull()
      .references(() => architectureVersions.id, { onDelete: "cascade" }),
    decisionId: uuid("decision_id")
      .notNull()
      .references(() => decisions.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    /** Markdown: status, context, decision, alternatives, consequences. */
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("adrs_version_number_idx").on(t.versionId, t.number)],
);

/** Spec Part 6.5 justification fields, one row per option. */
export const decisionOptions = architectureSchema.table(
  "decision_options",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    decisionId: uuid("decision_id")
      .notNull()
      .references(() => decisions.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    technology: text("technology").notNull(),
    summary: text("summary").notNull(),
    advantages: text("advantages").array().notNull(),
    disadvantages: text("disadvantages").array().notNull(),
    scalability: text("scalability").notNull(),
    performance: text("performance").notNull(),
    security: text("security").notNull(),
    operationalComplexity: text("operational_complexity").notNull(),
    cost: text("cost").notNull(),
    compatibility: text("compatibility").notNull(),
    recommended: boolean("recommended").notNull(),
  },
  (t) => [index("decision_options_decision_idx").on(t.decisionId, t.position)],
);

/** The bounded discussion, step by step (spec Part 18.3). */
export const discussionMessages = architectureSchema.table(
  "discussion_messages",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    versionId: uuid("version_id")
      .notNull()
      .references(() => architectureVersions.id, { onDelete: "cascade" }),
    round: smallint("round").notNull(),
    role: text("role").notNull(),
    kind: messageKindEnum("kind").notNull(),
    agentRunId: uuid("agent_run_id"),
    body: jsonb("body").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("discussion_messages_version_idx").on(t.versionId, t.round)],
);

export type ArchitectureVersionRow = typeof architectureVersions.$inferSelect;
