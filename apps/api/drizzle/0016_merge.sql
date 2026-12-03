CREATE SCHEMA "merge";
--> statement-breakpoint
CREATE TYPE "merge"."request_status" AS ENUM('pending', 'approved', 'rejected', 'merged', 'refused', 'superseded');--> statement-breakpoint
ALTER TYPE "execution"."run_status" ADD VALUE 'merged' BEFORE 'failed';--> statement-breakpoint
CREATE TABLE "merge"."requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_run_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"pr_number" smallint NOT NULL,
	"head_sha" text NOT NULL,
	"status" "merge"."request_status" DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"note" text,
	"merge_commit_sha" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "merge"."requests" ADD CONSTRAINT "requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge"."requests" ADD CONSTRAINT "requests_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge"."requests" ADD CONSTRAINT "requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "requests_org_status_idx" ON "merge"."requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "requests_one_open_idx" ON "merge"."requests" USING btree ("ticket_run_id") WHERE "merge"."requests"."status" in ('pending', 'approved');