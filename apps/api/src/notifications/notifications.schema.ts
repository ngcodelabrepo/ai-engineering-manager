import {
  boolean,
  index,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** Notifications module (MB-1): who needs to act, in the web inbox and by email. */
export const notifySchema = pgSchema("notify");

export const NOTIFICATION_KINDS = [
  "merge_approval",
  "escalation",
  "eval_regression",
  "run_failed",
  "budget_threshold",
  "auto_merged",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const notificationKindEnum = notifySchema.enum("kind", NOTIFICATION_KINDS);

export const notifications = notifySchema.table(
  "notifications",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: notificationKindEnum("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** Web path to act on it, e.g. /orgs/<id>/approvals. */
    link: text("link").notNull(),
    /** False when the person turned the inbox off for this kind (kept for email and dedup). */
    inbox: boolean("inbox").notNull().default(true),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    emailError: text("email_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.createdAt),
    // The same event never notifies the same person twice.
    uniqueIndex("notifications_once_idx").on(t.userId, t.kind, t.subjectId),
  ],
);

/** A person's choice per organisation and kind; no row means the default. */
export const preferences = notifySchema.table(
  "preferences",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: notificationKindEnum("kind").notNull(),
    inApp: boolean("in_app").notNull(),
    email: boolean("email").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.orgId, t.kind] })],
);

export type NotificationRow = typeof notifications.$inferSelect;
