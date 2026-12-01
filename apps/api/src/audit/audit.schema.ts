import { bigint, index, jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Audit module tables (plan doc, Sections 5 and 7). Append-only: a trigger added in the
 * migration rejects UPDATE, DELETE and TRUNCATE. Each row's hash covers the previous row's
 * hash, so any edit or removal breaks the chain and the verifier reports where.
 */
export const audit = pgSchema("audit");

export const actorTypeEnum = audit.enum("actor_type", ["user", "agent_run", "system"]);

export const auditEvents = audit.table(
  "audit_events",
  {
    /** Chain order. Assigned by the database; appends are serialised by an advisory lock. */
    seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { withTimezone: true, precision: 3 }).notNull(),
    orgId: uuid("org_id"),
    actorType: actorTypeEnum("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull().unique(),
  },
  (t) => [
    index("audit_events_org_idx").on(t.orgId, t.seq),
    index("audit_events_subject_idx").on(t.subjectType, t.subjectId),
  ],
);

export type AuditEventRow = typeof auditEvents.$inferSelect;
