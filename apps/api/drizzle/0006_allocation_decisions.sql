CREATE TABLE "models"."allocation_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"responsibility" text NOT NULL,
	"input" jsonb NOT NULL,
	"tier" smallint NOT NULL,
	"model" text NOT NULL,
	"fallbacks" text[] NOT NULL,
	"effort" "models"."effort" NOT NULL,
	"human_approval_required" boolean NOT NULL,
	"reasons" text[] NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "models"."allocation_decisions" ADD CONSTRAINT "allocation_decisions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "allocation_decisions_org_idx" ON "models"."allocation_decisions" USING btree ("org_id","created_at");