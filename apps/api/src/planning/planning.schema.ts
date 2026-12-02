import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { architectureVersions } from "../architecture/architecture.schema.js";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Planning module (spec Part 8): milestones, epics and tickets from a locked architecture. */
export const planningSchema = pgSchema("planning");

export const planStatusEnum = planningSchema.enum("plan_status", [
  "generating",
  "ready",
  "superseded",
  "failed",
]);

/** Spec Part 8.4. */
export const TICKET_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "blocked",
  "code_completed",
  "testing",
  "review_pending",
  "changes_requested",
  "approved",
  "merged",
  "done",
] as const;
export const ticketStatusEnum = planningSchema.enum("ticket_status", TICKET_STATUSES);

export const PRIORITIES = ["critical", "high", "medium", "low"] as const;
export const priorityEnum = planningSchema.enum("priority", PRIORITIES);

/** Same scale the allocation service uses to pick a model tier. */
export const COMPLEXITIES = ["low", "medium", "high"] as const;
export const complexityEnum = planningSchema.enum("complexity", COMPLEXITIES);

/** One planning run for a project, always made from one locked architecture version. */
export const plans = planningSchema.table(
  "plans",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id").notNull(),
    architectureVersionId: uuid("architecture_version_id")
      .notNull()
      .references(() => architectureVersions.id),
    number: integer("number").notNull(),
    status: planStatusEnum("status").notNull().default("generating"),
    summary: text("summary"),
    workflowId: text("workflow_id"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("plans_project_number_idx").on(t.projectId, t.number),
    // At most one plan generating and one current plan per project.
    uniqueIndex("plans_one_generating_idx")
      .on(t.projectId)
      .where(sql`${t.status} = 'generating'`),
    uniqueIndex("plans_one_ready_idx")
      .on(t.projectId)
      .where(sql`${t.status} = 'ready'`),
  ],
);

export const milestones = planningSchema.table(
  "milestones",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    position: smallint("position").notNull(),
    title: text("title").notNull(),
    goal: text("goal").notNull(),
  },
  (t) => [uniqueIndex("milestones_plan_key_idx").on(t.planId, t.key)],
);

export const epics = planningSchema.table(
  "epics",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id")
      .notNull()
      .references(() => milestones.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    position: smallint("position").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
  },
  (t) => [uniqueIndex("epics_plan_key_idx").on(t.planId, t.key)],
);

/** Spec Part 8.2: every field a ticket must carry. */
export const tickets = planningSchema.table(
  "tickets",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    /** The locked architecture this ticket was planned from (never null). */
    architectureVersionId: uuid("architecture_version_id")
      .notNull()
      .references(() => architectureVersions.id),
    epicId: uuid("epic_id")
      .notNull()
      .references(() => epics.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => tickets.id, { onDelete: "set null" }),
    key: text("key").notNull(),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    businessContext: text("business_context").notNull(),
    technicalContext: text("technical_context").notNull(),
    acceptanceCriteria: text("acceptance_criteria").array().notNull(),
    priority: priorityEnum("priority").notNull(),
    complexity: complexityEnum("complexity").notNull(),
    /** Agent role that will implement it (developer roles arrive with later tickets). */
    assignedRole: text("assigned_role").notNull(),
    requiredSkills: text("required_skills").array().notNull(),
    deliverables: text("deliverables").array().notNull(),
    testingRequirements: text("testing_requirements").array().notNull(),
    reviewRequirements: text("review_requirements").array().notNull(),
    /** Service or app the change lands in, for cross-service dependencies. */
    service: text("service").notNull(),
    userStoryIds: text("user_story_ids").array().notNull(),
    status: ticketStatusEnum("status").notNull().default("backlog"),
    onCriticalPath: boolean("on_critical_path").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tickets_plan_key_idx").on(t.planId, t.key),
    index("tickets_plan_idx").on(t.planId, t.position),
    check("not_own_parent", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  ],
);

/** ticket depends on dependsOn: dependsOn must finish first. Always within one plan. */
export const ticketDependencies = planningSchema.table(
  "ticket_dependencies",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    dependsOnId: uuid("depends_on_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.dependsOnId] }),
    index("ticket_dependencies_depends_on_idx").on(t.dependsOnId),
    check("not_self_dependency", sql`${t.ticketId} <> ${t.dependsOnId}`),
  ],
);

export type PlanRow = typeof plans.$inferSelect;
export type TicketRow = typeof tickets.$inferSelect;
