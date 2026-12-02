CREATE SCHEMA "architecture";
--> statement-breakpoint
CREATE TYPE "architecture"."decision_source" AS ENUM('ai', 'user');--> statement-breakpoint
CREATE TYPE "architecture"."decision_status" AS ENUM('proposed', 'approved', 'rejected', 'replacement_requested');--> statement-breakpoint
CREATE TYPE "architecture"."message_kind" AS ENUM('proposal', 'objections', 'revision', 'consolidation');--> statement-breakpoint
CREATE TYPE "architecture"."version_status" AS ENUM('generating', 'draft', 'approved', 'superseded', 'failed');--> statement-breakpoint
CREATE TABLE "architecture"."architecture_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" "architecture"."version_status" DEFAULT 'generating' NOT NULL,
	"summary" text,
	"open_risks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"workflow_id" text,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"locked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "architecture"."decision_options" (
	"id" uuid PRIMARY KEY NOT NULL,
	"decision_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"technology" text NOT NULL,
	"summary" text NOT NULL,
	"advantages" text[] NOT NULL,
	"disadvantages" text[] NOT NULL,
	"scalability" text NOT NULL,
	"performance" text NOT NULL,
	"security" text NOT NULL,
	"operational_complexity" text NOT NULL,
	"cost" text NOT NULL,
	"compatibility" text NOT NULL,
	"recommended" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "architecture"."decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version_id" uuid NOT NULL,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"context" text NOT NULL,
	"status" "architecture"."decision_status" DEFAULT 'proposed' NOT NULL,
	"source" "architecture"."decision_source" NOT NULL,
	"recommended" text NOT NULL,
	"rationale" text NOT NULL,
	"depends_on" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "architecture"."discussion_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version_id" uuid NOT NULL,
	"round" smallint NOT NULL,
	"role" text NOT NULL,
	"kind" "architecture"."message_kind" NOT NULL,
	"agent_run_id" uuid,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents"."agent_runs" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "architecture"."architecture_versions" ADD CONSTRAINT "architecture_versions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."architecture_versions" ADD CONSTRAINT "architecture_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."decision_options" ADD CONSTRAINT "decision_options_decision_id_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "architecture"."decisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD CONSTRAINT "decisions_version_id_architecture_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "architecture"."architecture_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."discussion_messages" ADD CONSTRAINT "discussion_messages_version_id_architecture_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "architecture"."architecture_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "architecture_versions_project_number_idx" ON "architecture"."architecture_versions" USING btree ("project_id","number");--> statement-breakpoint
CREATE INDEX "decision_options_decision_idx" ON "architecture"."decision_options" USING btree ("decision_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_version_category_idx" ON "architecture"."decisions" USING btree ("version_id","category");--> statement-breakpoint
CREATE INDEX "discussion_messages_version_idx" ON "architecture"."discussion_messages" USING btree ("version_id","round");--> statement-breakpoint
ALTER TABLE "agents"."agent_runs" ADD CONSTRAINT "agent_runs_idempotency_key_unique" UNIQUE("idempotency_key");