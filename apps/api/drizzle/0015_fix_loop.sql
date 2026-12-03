CREATE TYPE "execution"."fix_status" AS ENUM('running', 'pushed', 'failed');--> statement-breakpoint
CREATE TYPE "execution"."fix_trigger" AS ENUM('review', 'ci');--> statement-breakpoint
CREATE TABLE "execution"."fix_cycles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_run_id" uuid NOT NULL,
	"cycle" smallint NOT NULL,
	"trigger" "execution"."fix_trigger" NOT NULL,
	"status" "execution"."fix_status" DEFAULT 'running' NOT NULL,
	"addressing" jsonb NOT NULL,
	"review_id" uuid,
	"head_sha_before" text,
	"head_sha_after" text,
	"test_exit_code" integer,
	"agent_summary" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "escalation" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "escalated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "review"."gate_policies" ADD COLUMN "max_fix_cycles" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "execution"."fix_cycles" ADD CONSTRAINT "fix_cycles_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fix_cycles_run_cycle_idx" ON "execution"."fix_cycles" USING btree ("ticket_run_id","cycle");