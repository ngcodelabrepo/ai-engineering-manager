CREATE SCHEMA "models";
--> statement-breakpoint
CREATE TYPE "models"."effort" AS ENUM('low', 'medium', 'high', 'max');--> statement-breakpoint
CREATE TYPE "models"."model_status" AS ENUM('active', 'deprecated', 'disabled');--> statement-breakpoint
CREATE TABLE "models"."models" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"display_name" text NOT NULL,
	"context_window" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"pricing" jsonb NOT NULL,
	"capabilities" jsonb NOT NULL,
	"status" "models"."model_status" DEFAULT 'active' NOT NULL,
	"source" text DEFAULT 'seed' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "models"."tier_policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"tier" smallint NOT NULL,
	"models" text[] NOT NULL,
	"effort" "models"."effort" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tier_range" CHECK ("models"."tier_policies"."tier" between 1 and 4),
	CONSTRAINT "models_not_empty" CHECK (cardinality("models"."tier_policies"."models") > 0)
);
--> statement-breakpoint
ALTER TABLE "models"."tier_policies" ADD CONSTRAINT "tier_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "models_provider_model_idx" ON "models"."models" USING btree ("provider","model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tier_policies_default_idx" ON "models"."tier_policies" USING btree ("tier") WHERE "models"."tier_policies"."org_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "tier_policies_org_idx" ON "models"."tier_policies" USING btree ("org_id","tier") WHERE "models"."tier_policies"."org_id" is not null;