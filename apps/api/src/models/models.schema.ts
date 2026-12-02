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
import { uuidv7 } from "../db/uuid.js";
import { organizations } from "../db/schema.js";

/** Model intelligence tables (plan doc, Section 4). */
export const modelsSchema = pgSchema("models");

export const modelStatusEnum = modelsSchema.enum("model_status", [
  "active",
  "deprecated",
  "disabled",
]);
export const effortEnum = modelsSchema.enum("effort", ["low", "medium", "high", "max"]);

/** USD per million tokens. */
export interface PriceSheet {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheWrite5mPerMTok: number;
  cacheReadPerMTok: number;
}

export interface ModelPricing extends PriceSheet {
  /** Higher rates once the prompt exceeds `thresholdTokens` (e.g. Haiku 5.5 above 100K). */
  longContext?: PriceSheet & { thresholdTokens: number };
}

export interface ModelCapabilities {
  tools: boolean;
  structuredOutputs: boolean;
  vision: boolean;
  /** Thinking cannot be switched off (e.g. Opus 5.5, Fable 5.2). */
  thinkingAlwaysOn: boolean;
  defaultEffort: "low" | "medium" | "high" | "max";
}

export const models = modelsSchema.table(
  "models",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    provider: text("provider").notNull(),
    /** Provider's API model ID, e.g. "claude-opus-5-5". */
    modelId: text("model_id").notNull(),
    displayName: text("display_name").notNull(),
    contextWindow: integer("context_window").notNull(),
    maxOutputTokens: integer("max_output_tokens").notNull(),
    pricing: jsonb("pricing").$type<ModelPricing>().notNull(),
    capabilities: jsonb("capabilities").$type<ModelCapabilities>().notNull(),
    status: modelStatusEnum("status").notNull().default("active"),
    /** "seed" rows follow the seed file; "admin" rows were edited and are never overwritten. */
    source: text("source").notNull().default("seed"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("models_provider_model_idx").on(t.provider, t.modelId)],
);

/**
 * Which models serve each capability tier, in fallback order, and at what effort.
 * org_id NULL is the platform default; an organisation row overrides it for that tier.
 */
export const tierPolicies = modelsSchema.table(
  "tier_policies",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    tier: smallint("tier").notNull(),
    /** "provider/model_id" references, first choice first. */
    models: text("models").array().notNull(),
    effort: effortEnum("effort").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("tier_range", sql`${t.tier} between 1 and 4`),
    check("models_not_empty", sql`cardinality(${t.models}) > 0`),
    uniqueIndex("tier_policies_default_idx")
      .on(t.tier)
      .where(sql`${t.orgId} is null`),
    uniqueIndex("tier_policies_org_idx")
      .on(t.orgId, t.tier)
      .where(sql`${t.orgId} is not null`),
  ],
);

export type ModelRow = typeof models.$inferSelect;
export type TierPolicyRow = typeof tierPolicies.$inferSelect;

/** Every model allocation, with its inputs and the reasons it was chosen (spec Part 7). */
export const allocationDecisions = modelsSchema.table(
  "allocation_decisions",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    responsibility: text("responsibility").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    tier: smallint("tier").notNull(),
    model: text("model").notNull(),
    fallbacks: text("fallbacks").array().notNull(),
    effort: effortEnum("effort").notNull(),
    humanApprovalRequired: boolean("human_approval_required").notNull(),
    reasons: text("reasons").array().notNull(),
    /** What the model was allocated for, e.g. ("ticket", id) or ("agent_run", id). */
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("allocation_decisions_org_idx").on(t.orgId, t.createdAt)],
);

export type AllocationDecisionRow = typeof allocationDecisions.$inferSelect;
