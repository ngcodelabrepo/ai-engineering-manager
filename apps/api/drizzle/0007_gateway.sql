CREATE SCHEMA "gateway";
--> statement-breakpoint
CREATE TYPE "gateway"."invocation_status" AS ENUM('reserved', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "gateway"."budget_alerts" (
	"org_id" uuid NOT NULL,
	"month" text NOT NULL,
	"threshold_pct" smallint NOT NULL,
	"spent_usd" numeric(12, 6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_alerts_org_id_month_threshold_pct_pk" PRIMARY KEY("org_id","month","threshold_pct")
);
--> statement-breakpoint
CREATE TABLE "gateway"."model_invocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" text NOT NULL,
	"ticket_id" text,
	"model" text NOT NULL,
	"attempt" smallint NOT NULL,
	"status" "gateway"."invocation_status" DEFAULT 'reserved' NOT NULL,
	"max_tokens" integer NOT NULL,
	"reserved_usd" numeric(12, 6) NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer,
	"stop_reason" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "gateway"."budget_alerts" ADD CONSTRAINT "budget_alerts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway"."model_invocations" ADD CONSTRAINT "model_invocations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_invocations_org_created_idx" ON "gateway"."model_invocations" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "model_invocations_run_idx" ON "gateway"."model_invocations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "model_invocations_ticket_idx" ON "gateway"."model_invocations" USING btree ("ticket_id");