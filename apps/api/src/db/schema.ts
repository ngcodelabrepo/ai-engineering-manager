import { sql } from "drizzle-orm";
import { check, index, pgSchema, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { ROLES } from "../identity/roles.js";
import { uuidv7 } from "./uuid.js";

/** Identity module tables (plan doc, Section 5). Each module owns its own Postgres schema. */
export const identity = pgSchema("identity");

export const roleEnum = identity.enum("role", ROLES);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const users = identity.table("users", {
  id: uuid("id").primaryKey().$defaultFn(uuidv7),
  /** Auth0 subject, e.g. "auth0|abc" or "google-oauth2|123". */
  authSubject: text("auth_subject").notNull().unique(),
  email: text("email"),
  name: text("name"),
  createdAt: createdAt(),
});

export const organizations = identity.table(
  "organizations",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [check("slug_format", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,62}$'`)],
);

export const memberships = identity.table(
  "memberships",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] }), index("memberships_user_idx").on(t.userId)],
);

export type User = typeof users.$inferSelect;
export type Organization = typeof organizations.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export * from "../audit/audit.schema.js";
export * from "../projects/projects.schema.js";
export * from "../models/models.schema.js";
export * from "../gateway/gateway.schema.js";
export * from "../agents/agents.schema.js";
export * from "../architecture/architecture.schema.js";
export * from "../planning/planning.schema.js";
export * from "../github/github.schema.js";
export * from "../execution/execution.schema.js";
export * from "../review/review.schema.js";
export * from "../merge/merge.schema.js";
export * from "../eval/eval.schema.js";
export * from "../notifications/notifications.schema.js";
