CREATE SCHEMA "audit";
--> statement-breakpoint
CREATE TYPE "audit"."actor_type" AS ENUM('user', 'agent_run', 'system');--> statement-breakpoint
CREATE TABLE "audit"."audit_events" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit"."audit_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"org_id" uuid,
	"actor_type" "audit"."actor_type" NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "audit_events_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE INDEX "audit_events_org_idx" ON "audit"."audit_events" USING btree ("org_id","seq");--> statement-breakpoint
CREATE INDEX "audit_events_subject_idx" ON "audit"."audit_events" USING btree ("subject_type","subject_id");