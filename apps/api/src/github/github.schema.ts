import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "../db/schema.js";
import { uuidv7 } from "../db/uuid.js";

/** GitHub module (spec Part 16): App installations, repository links and webhook deliveries. */
export const githubSchema = pgSchema("github");

/** A GitHub App installation that an organisation connected. */
export const installations = githubSchema.table(
  "installations",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    githubInstallationId: bigint("github_installation_id", { mode: "number" }).notNull(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type").notNull(),
    suspended: boolean("suspended").notNull().default(false),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    installedBy: uuid("installed_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One active connection per GitHub installation.
    uniqueIndex("installations_active_idx")
      .on(t.githubInstallationId)
      .where(sql`${t.removedAt} is null`),
  ],
);

/** The repository a project builds in. One repository per project, one project per repository. */
export const repositoryLinks = githubSchema.table(
  "repository_links",
  {
    id: uuid("id").primaryKey().$defaultFn(uuidv7),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id").notNull(),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => installations.id),
    githubRepoId: bigint("github_repo_id", { mode: "number" }).notNull(),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    private: boolean("private").notNull(),
    /** MC-1: the repository's language profile; null for links made before detection existed. */
    language: text("language"),
    /** "detected" when linked or first run, "manual" after an admin chose it. */
    languageSource: text("language_source"),
    /** MD-3: the pull request proposing the platform's CI workflow (the latest one). */
    ciWorkflowPrNumber: integer("ci_workflow_pr_number"),
    ciWorkflowPrUrl: text("ci_workflow_pr_url"),
    ciWorkflowProposedAt: timestamp("ci_workflow_proposed_at", { withTimezone: true }),
    linkedBy: uuid("linked_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("repository_links_project_idx").on(t.projectId),
    uniqueIndex("repository_links_repo_idx").on(t.githubRepoId),
  ],
);

/** Every webhook delivery, once (GitHub redelivers; the delivery ID makes handling idempotent). */
export const webhookDeliveries = githubSchema.table(
  "webhook_deliveries",
  {
    deliveryId: text("delivery_id").primaryKey(),
    event: text("event").notNull(),
    action: text("action"),
    githubInstallationId: bigint("github_installation_id", { mode: "number" }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_event_idx").on(t.event, t.receivedAt)],
);

export type InstallationRow = typeof installations.$inferSelect;
export type RepositoryLinkRow = typeof repositoryLinks.$inferSelect;
