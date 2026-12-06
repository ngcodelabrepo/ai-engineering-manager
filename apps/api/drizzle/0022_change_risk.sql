CREATE TABLE "review"."risk_assessments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"ticket_run_id" uuid NOT NULL,
	"head_sha" text NOT NULL,
	"rules_hash" text NOT NULL,
	"level" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"files" integer NOT NULL,
	"lines_changed" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "review"."risk_policies" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"rules" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "review"."risk_assessments" ADD CONSTRAINT "risk_assessments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."risk_assessments" ADD CONSTRAINT "risk_assessments_ticket_run_id_ticket_runs_id_fk" FOREIGN KEY ("ticket_run_id") REFERENCES "execution"."ticket_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."risk_policies" ADD CONSTRAINT "risk_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review"."risk_policies" ADD CONSTRAINT "risk_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "risk_assessments_run_head_rules_idx" ON "review"."risk_assessments" USING btree ("ticket_run_id","head_sha","rules_hash");