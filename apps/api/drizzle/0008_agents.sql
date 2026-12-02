CREATE SCHEMA "agents";
--> statement-breakpoint
CREATE TYPE "agents"."run_status" AS ENUM('queued', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "agents"."agent_role_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"role_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"system_prompt" text NOT NULL,
	"responsibility" text NOT NULL,
	"output_schema" jsonb NOT NULL,
	"max_tokens" integer NOT NULL,
	"tools" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agents"."agent_roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_roles_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "agents"."agent_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid,
	"ticket_id" text,
	"role_version_id" uuid NOT NULL,
	"status" "agents"."run_status" DEFAULT 'queued' NOT NULL,
	"input" jsonb NOT NULL,
	"output" jsonb,
	"model" text,
	"effort" text,
	"allocation_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agents"."agent_role_versions" ADD CONSTRAINT "agent_role_versions_role_id_agent_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "agents"."agent_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents"."agent_runs" ADD CONSTRAINT "agent_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents"."agent_runs" ADD CONSTRAINT "agent_runs_role_version_id_agent_role_versions_id_fk" FOREIGN KEY ("role_version_id") REFERENCES "agents"."agent_role_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents"."agent_runs" ADD CONSTRAINT "agent_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_role_versions_role_version_idx" ON "agents"."agent_role_versions" USING btree ("role_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_role_versions_role_hash_idx" ON "agents"."agent_role_versions" USING btree ("role_id","content_hash");--> statement-breakpoint
CREATE INDEX "agent_runs_org_created_idx" ON "agents"."agent_runs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_project_idx" ON "agents"."agent_runs" USING btree ("project_id","created_at");