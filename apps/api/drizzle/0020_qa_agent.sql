ALTER TYPE "execution"."fix_trigger" ADD VALUE 'qa';--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_status" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_exit_code" integer;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_files" text[];--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_summary" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_model" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "qa_output" text;