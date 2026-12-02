CREATE SCHEMA "planning";
--> statement-breakpoint
CREATE TYPE "planning"."complexity" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "planning"."plan_status" AS ENUM('generating', 'ready', 'superseded', 'failed');--> statement-breakpoint
CREATE TYPE "planning"."priority" AS ENUM('critical', 'high', 'medium', 'low');--> statement-breakpoint
CREATE TYPE "planning"."ticket_status" AS ENUM('backlog', 'ready', 'in_progress', 'blocked', 'code_completed', 'testing', 'review_pending', 'changes_requested', 'approved', 'merged', 'done');--> statement-breakpoint
CREATE TABLE "planning"."epics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "planning"."milestones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan_id" uuid NOT NULL,
	"key" text NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"goal" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "planning"."plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"architecture_version_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" "planning"."plan_status" DEFAULT 'generating' NOT NULL,
	"summary" text,
	"workflow_id" text,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "planning"."ticket_dependencies" (
	"ticket_id" uuid NOT NULL,
	"depends_on_id" uuid NOT NULL,
	CONSTRAINT "ticket_dependencies_ticket_id_depends_on_id_pk" PRIMARY KEY("ticket_id","depends_on_id"),
	CONSTRAINT "not_self_dependency" CHECK ("planning"."ticket_dependencies"."ticket_id" <> "planning"."ticket_dependencies"."depends_on_id")
);
--> statement-breakpoint
CREATE TABLE "planning"."tickets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan_id" uuid NOT NULL,
	"architecture_version_id" uuid NOT NULL,
	"epic_id" uuid NOT NULL,
	"parent_id" uuid,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"business_context" text NOT NULL,
	"technical_context" text NOT NULL,
	"acceptance_criteria" text[] NOT NULL,
	"priority" "planning"."priority" NOT NULL,
	"complexity" "planning"."complexity" NOT NULL,
	"assigned_role" text NOT NULL,
	"required_skills" text[] NOT NULL,
	"deliverables" text[] NOT NULL,
	"testing_requirements" text[] NOT NULL,
	"review_requirements" text[] NOT NULL,
	"service" text NOT NULL,
	"user_story_ids" text[] NOT NULL,
	"status" "planning"."ticket_status" DEFAULT 'backlog' NOT NULL,
	"on_critical_path" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "not_own_parent" CHECK ("planning"."tickets"."parent_id" is null or "planning"."tickets"."parent_id" <> "planning"."tickets"."id")
);
--> statement-breakpoint
ALTER TABLE "planning"."epics" ADD CONSTRAINT "epics_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "planning"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."epics" ADD CONSTRAINT "epics_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "planning"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."milestones" ADD CONSTRAINT "milestones_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "planning"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."plans" ADD CONSTRAINT "plans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."plans" ADD CONSTRAINT "plans_architecture_version_id_architecture_versions_id_fk" FOREIGN KEY ("architecture_version_id") REFERENCES "architecture"."architecture_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."plans" ADD CONSTRAINT "plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."ticket_dependencies" ADD CONSTRAINT "ticket_dependencies_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "planning"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."ticket_dependencies" ADD CONSTRAINT "ticket_dependencies_depends_on_id_tickets_id_fk" FOREIGN KEY ("depends_on_id") REFERENCES "planning"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."tickets" ADD CONSTRAINT "tickets_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "planning"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."tickets" ADD CONSTRAINT "tickets_architecture_version_id_architecture_versions_id_fk" FOREIGN KEY ("architecture_version_id") REFERENCES "architecture"."architecture_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."tickets" ADD CONSTRAINT "tickets_epic_id_epics_id_fk" FOREIGN KEY ("epic_id") REFERENCES "planning"."epics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning"."tickets" ADD CONSTRAINT "tickets_parent_id_tickets_id_fk" FOREIGN KEY ("parent_id") REFERENCES "planning"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "epics_plan_key_idx" ON "planning"."epics" USING btree ("plan_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_plan_key_idx" ON "planning"."milestones" USING btree ("plan_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_project_number_idx" ON "planning"."plans" USING btree ("project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_one_generating_idx" ON "planning"."plans" USING btree ("project_id") WHERE "planning"."plans"."status" = 'generating';--> statement-breakpoint
CREATE UNIQUE INDEX "plans_one_ready_idx" ON "planning"."plans" USING btree ("project_id") WHERE "planning"."plans"."status" = 'ready';--> statement-breakpoint
CREATE INDEX "ticket_dependencies_depends_on_idx" ON "planning"."ticket_dependencies" USING btree ("depends_on_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_plan_key_idx" ON "planning"."tickets" USING btree ("plan_id","key");--> statement-breakpoint
CREATE INDEX "tickets_plan_idx" ON "planning"."tickets" USING btree ("plan_id","position");