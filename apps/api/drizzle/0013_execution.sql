CREATE SCHEMA "execution";
--> statement-breakpoint
CREATE TYPE "execution"."run_status" AS ENUM('queued', 'preparing', 'implementing', 'verifying', 'pushing', 'pr_opened', 'failed', 'timed_out');--> statement-breakpoint
CREATE TABLE "execution"."ticket_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"status" "execution"."run_status" DEFAULT 'queued' NOT NULL,
	"mode" text NOT NULL,
	"model" text NOT NULL,
	"effort" text,
	"allocation_id" uuid,
	"branch" text NOT NULL,
	"workflow_id" text,
	"test_command" text,
	"test_exit_code" integer,
	"test_output" text,
	"changed_files" text[],
	"agent_summary" text,
	"log" text,
	"head_sha" text,
	"pr_number" integer,
	"pr_url" text,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD CONSTRAINT "ticket_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD CONSTRAINT "ticket_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "planning"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD CONSTRAINT "ticket_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_runs_ticket_idx" ON "execution"."ticket_runs" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_runs_one_active_idx" ON "execution"."ticket_runs" USING btree ("ticket_id") WHERE "execution"."ticket_runs"."status" in ('queued', 'preparing', 'implementing', 'verifying', 'pushing');