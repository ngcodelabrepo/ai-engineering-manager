ALTER TYPE "notify"."kind" ADD VALUE 'auto_merged';--> statement-breakpoint
CREATE TABLE "merge"."autonomy_policies" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"pause_reason" text,
	"paused_by" uuid,
	"paused_at" timestamp with time zone,
	"daily_limit" smallint DEFAULT 3 NOT NULL,
	"min_eval_score" real DEFAULT 0.8 NOT NULL,
	"eval_max_age_days" smallint DEFAULT 14 NOT NULL,
	"enabled_by" uuid,
	"enabled_at" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "merge"."requests" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "merge"."requests" ADD COLUMN "auto_skipped" text;--> statement-breakpoint
ALTER TABLE "merge"."autonomy_policies" ADD CONSTRAINT "autonomy_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge"."autonomy_policies" ADD CONSTRAINT "autonomy_policies_paused_by_users_id_fk" FOREIGN KEY ("paused_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge"."autonomy_policies" ADD CONSTRAINT "autonomy_policies_enabled_by_users_id_fk" FOREIGN KEY ("enabled_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merge"."autonomy_policies" ADD CONSTRAINT "autonomy_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;