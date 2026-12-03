CREATE SCHEMA "review";
--> statement-breakpoint
CREATE TYPE "review"."gate_status" AS ENUM('pending', 'passed', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "review"."review_outcome" AS ENUM('approved', 'approved_with_suggestions', 'changes_requested', 'rejected');--> statement-breakpoint
CREATE TYPE "review"."review_status" AS ENUM('running', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "review"."severity" AS ENUM('blocker', 'major', 'minor', 'suggestion');--> statement-breakpoint
CREATE TABLE "review"."gate_policies" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"blocking_severities" text[] NOT NULL,
	"ci_checks" text NOT NULL,
	"ignored_checks" text[] NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "review"."gate_results" (
	"ticket_run_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"status" "review"."gate_status" NOT NULL,
	"critical" boolean NOT NULL,
	"source" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"details_url" text,
	"head_sha" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gate_results_ticket_run_id_key_pk" PRIMARY KEY("ticket_run_id","key")
);
--> statement-breakpoint
CREATE TABLE "review"."comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"review_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"severity" "review"."severity" NOT NULL,
	"category" text NOT NULL,
	"path" text NOT NULL,
	"line" integer NOT NULL,
	"body" text NOT NULL,
	"suggestion" text DEFAULT '' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"resolution_note" text
);
--> statement-breakpoint
CREATE TABLE "review"."reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_run_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"round" smallint NOT NULL,
	"status" "review"."review_status" DEFAULT 'running' NOT NULL,
	"outcome" "review"."review_outcome",
	"summary" text,
	"head_sha" text NOT NULL,
	"reviewer_role" text NOT NULL,
	"reviewer_model" text,
	"reviewer_tier" smallint,
	"implementer_model" text NOT NULL,
	"implementer_tier" smallint NOT NULL,
	"human_approval_required" boolean DEFAULT false NOT NULL,
	"agent_run_id" uuid,
	"github_review_id" integer,
	"error" text,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "review"."gate_policies" ADD CONSTRAINT "gate_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."gate_policies" ADD CONSTRAINT "gate_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."gate_results" ADD CONSTRAINT "gate_results_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."comments" ADD CONSTRAINT "comments_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "review"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."comments" ADD CONSTRAINT "comments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."reviews" ADD CONSTRAINT "reviews_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."reviews" ADD CONSTRAINT "reviews_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."reviews" ADD CONSTRAINT "reviews_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_review_idx" ON "review"."comments" USING btree ("review_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_run_round_idx" ON "review"."reviews" USING btree ("ticket_run_id","round");--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_one_running_idx" ON "review"."reviews" USING btree ("ticket_run_id") WHERE "review"."reviews"."status" = 'running';