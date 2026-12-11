ALTER TYPE "execution"."fix_trigger" ADD VALUE 'build';--> statement-breakpoint
CREATE TABLE "execution"."build_artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"ticket_run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"head_sha" text,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_status" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_command" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_exit_code" integer;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_summary" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_output" text;--> statement-breakpoint
ALTER TABLE "execution"."ticket_runs" ADD COLUMN "build_duration_ms" integer;--> statement-breakpoint
ALTER TABLE "review"."gate_policies" ADD COLUMN "build" text DEFAULT 'advisory' NOT NULL;--> statement-breakpoint
ALTER TABLE "execution"."build_artifacts" ADD CONSTRAINT "build_artifacts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution"."build_artifacts" ADD CONSTRAINT "build_artifacts_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "build_artifacts_run_idx" ON "execution"."build_artifacts" USING btree ("ticket_run_id");--> statement-breakpoint
CREATE INDEX "build_artifacts_expires_idx" ON "execution"."build_artifacts" USING btree ("expires_at");