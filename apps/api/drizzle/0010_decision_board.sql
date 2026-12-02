CREATE TABLE "architecture"."adrs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "architecture"."architecture_versions" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD COLUMN "selected" text;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD COLUMN "decided_by" uuid;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "architecture"."adrs" ADD CONSTRAINT "adrs_version_id_architecture_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "architecture"."architecture_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."adrs" ADD CONSTRAINT "adrs_decision_id_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "architecture"."decisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "adrs_version_number_idx" ON "architecture"."adrs" USING btree ("version_id","number");--> statement-breakpoint
ALTER TABLE "architecture"."architecture_versions" ADD CONSTRAINT "architecture_versions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD CONSTRAINT "decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "architecture_versions_one_approved_idx" ON "architecture"."architecture_versions" USING btree ("project_id") WHERE "architecture"."architecture_versions"."status" = 'approved';--> statement-breakpoint
ALTER TABLE "architecture"."architecture_versions" ADD CONSTRAINT "locked_when_approved" CHECK ("architecture"."architecture_versions"."status" <> 'approved' or "architecture"."architecture_versions"."locked_at" is not null);--> statement-breakpoint
ALTER TABLE "architecture"."decisions" ADD CONSTRAINT "approved_by_a_person" CHECK ("architecture"."decisions"."status" <> 'approved' or ("architecture"."decisions"."decided_by" is not null and "architecture"."decisions"."selected" is not null));