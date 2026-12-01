import { AUTONOMY_MODES } from "@aiem/shared";
import {
  bigint,
  boolean,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Projects module tables (plan doc, Section 5). Owned by the projects module only. */
export const projectsSchema = pgSchema("projects");

export const autonomyModeEnum = projectsSchema.enum("autonomy_mode", AUTONOMY_MODES);
export const PROJECT_STATUSES = ["draft", "active", "archived"] as const;
export const projectStatusEnum = projectsSchema.enum("project_status", PROJECT_STATUSES);
export const REQUIREMENT_KINDS = ["functional", "non_functional", "constraint"] as const;
export const requirementKindEnum = projectsSchema.enum("requirement_kind", REQUIREMENT_KINDS);
export const TECH_LAYERS = [
  "backend",
  "frontend",
  "mobile",
  "database",
  "cloud",
  "infrastructure",
  "other",
] as const;
export const techLayerEnum = projectsSchema.enum("tech_layer", TECH_LAYERS);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const projects = projectsSchema.table(
  "projects",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    autonomyMode: autonomyModeEnum("autonomy_mode").notNull().default("supervised"),
    status: projectStatusEnum("status").notNull().default("draft"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("projects_org_idx").on(t.orgId)],
);

/**
 * Requirements are versioned: an edit inserts a new row with the same requirement_id and
 * version + 1. Rows are never updated, so the full history is kept.
 */
export const requirements = projectsSchema.table(
  "project_requirements",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    requirementId: uuid("requirement_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: requirementKindEnum("kind").notNull(),
    version: integer("version").notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("requirement_version_unique").on(t.requirementId, t.version),
    index("requirements_project_idx").on(t.projectId),
  ],
);

export const techPreferences = projectsSchema.table(
  "project_tech_preferences",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    layer: techLayerEnum("layer").notNull(),
    preference: text("preference").notNull(),
    /** A hard constraint (e.g. "backend must be Go") that AI recommendations may not replace. */
    isHardConstraint: boolean("is_hard_constraint").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("tech_preference_layer_unique").on(t.projectId, t.layer)],
);

export const attachmentStatusEnum = projectsSchema.enum("attachment_status", [
  "pending",
  "uploaded",
]);

export const attachments = projectsSchema.table(
  "project_attachments",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull().unique(),
    /** pending until the client confirms the upload and the object is verified in storage. */
    status: attachmentStatusEnum("status").notNull().default("pending"),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("attachments_project_idx").on(t.projectId)],
);

export type Project = typeof projects.$inferSelect;
export type Requirement = typeof requirements.$inferSelect;
export type TechPreference = typeof techPreferences.$inferSelect;
export type Attachment = typeof attachments.$inferSelect;
