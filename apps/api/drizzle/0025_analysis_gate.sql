ALTER TYPE "execution"."fix_trigger" ADD VALUE 'analysis';--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "analysis_status" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "analysis_command" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "analysis_exit_code" integer;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "analysis_summary" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "analysis_output" text;--> statement-breakpoint
ALTER TABLE "review"."gate_policies" ADD COLUMN "analysis" text DEFAULT 'advisory' NOT NULL;