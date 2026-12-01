CREATE TYPE "projects"."attachment_status" AS ENUM('pending', 'uploaded');--> statement-breakpoint
ALTER TABLE "projects"."project_attachments" ADD COLUMN "status" "projects"."attachment_status" DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects"."project_attachments" ADD COLUMN "uploaded_at" timestamp with time zone;