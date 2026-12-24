ALTER TABLE "github"."repository_links" ADD COLUMN "ci_workflow_pr_number" integer;--> statement-breakpoint
ALTER TABLE "github"."repository_links" ADD COLUMN "ci_workflow_pr_url" text;--> statement-breakpoint
ALTER TABLE "github"."repository_links" ADD COLUMN "ci_workflow_proposed_at" timestamp with time zone;