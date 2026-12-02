CREATE SCHEMA "github";
--> statement-breakpoint
CREATE TABLE "github"."installations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"github_installation_id" bigint NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"suspended" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"installed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github"."repository_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"github_repo_id" bigint NOT NULL,
	"full_name" text NOT NULL,
	"default_branch" text NOT NULL,
	"private" boolean NOT NULL,
	"linked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github"."webhook_deliveries" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"github_installation_id" bigint,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github"."installations" ADD CONSTRAINT "installations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github"."installations" ADD CONSTRAINT "installations_installed_by_users_id_fk" FOREIGN KEY ("installed_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github"."repository_links" ADD CONSTRAINT "repository_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github"."repository_links" ADD CONSTRAINT "repository_links_installation_id_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "github"."installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github"."repository_links" ADD CONSTRAINT "repository_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "installations_active_idx" ON "github"."installations" USING btree ("github_installation_id") WHERE "github"."installations"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_links_project_idx" ON "github"."repository_links" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_links_repo_idx" ON "github"."repository_links" USING btree ("github_repo_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_event_idx" ON "github"."webhook_deliveries" USING btree ("event","received_at");