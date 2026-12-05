CREATE SCHEMA "eval";
--> statement-breakpoint
CREATE TYPE "eval"."case_status" AS ENUM('pending', 'running', 'passed', 'partial', 'failed');--> statement-breakpoint
CREATE TYPE "eval"."run_status" AS ENUM('running', 'completed', 'failed', 'interrupted');--> statement-breakpoint
CREATE TABLE "eval"."cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"eval_run_id" uuid NOT NULL,
	"case_key" text NOT NULL,
	"position" integer NOT NULL,
	"ticket_id" uuid NOT NULL,
	"ticket_run_id" uuid,
	"status" "eval"."case_status" DEFAULT 'pending' NOT NULL,
	"role" text NOT NULL,
	"model" text,
	"score" real,
	"fix_cycles" integer DEFAULT 0 NOT NULL,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"detail" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "eval"."runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"suite" text NOT NULL,
	"mode" text NOT NULL,
	"status" "eval"."run_status" DEFAULT 'running' NOT NULL,
	"score" real,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"error" text,
	"triggered_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "eval"."scores" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"eval_run_id" uuid NOT NULL,
	"suite" text NOT NULL,
	"role" text NOT NULL,
	"model" text NOT NULL,
	"mode" text NOT NULL,
	"cases" integer NOT NULL,
	"passed" integer NOT NULL,
	"score" real NOT NULL,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"baseline_score" real,
	"baseline_score_id" uuid,
	"change_pct" real,
	"regression" boolean DEFAULT false NOT NULL,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval"."suite_projects" (
	"org_id" uuid NOT NULL,
	"suite" text NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eval"."cases" ADD CONSTRAINT "cases_eval_run_id_runs_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "eval"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."runs" ADD CONSTRAINT "runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."runs" ADD CONSTRAINT "runs_triggered_by_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."scores" ADD CONSTRAINT "scores_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."scores" ADD CONSTRAINT "scores_eval_run_id_runs_id_fk" FOREIGN KEY ("eval_run_id") REFERENCES "eval"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."scores" ADD CONSTRAINT "scores_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval"."suite_projects" ADD CONSTRAINT "suite_projects_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "eval_cases_run_key_idx" ON "eval"."cases" USING btree ("eval_run_id","case_key");--> statement-breakpoint
CREATE INDEX "eval_runs_org_idx" ON "eval"."runs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_runs_one_running_idx" ON "eval"."runs" USING btree ("org_id") WHERE "eval"."runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "eval_scores_series_idx" ON "eval"."scores" USING btree ("org_id","suite","role","model","mode","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_scores_run_role_model_idx" ON "eval"."scores" USING btree ("eval_run_id","role","model");--> statement-breakpoint
CREATE UNIQUE INDEX "suite_projects_org_suite_idx" ON "eval"."suite_projects" USING btree ("org_id","suite");--> statement-breakpoint
CREATE UNIQUE INDEX "suite_projects_project_idx" ON "eval"."suite_projects" USING btree ("project_id");