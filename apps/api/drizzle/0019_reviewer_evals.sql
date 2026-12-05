ALTER TABLE "eval"."cases" ADD COLUMN "expect_defect" boolean;--> statement-breakpoint
ALTER TABLE "eval"."cases" ADD COLUMN "flagged" boolean;--> statement-breakpoint
ALTER TABLE "eval"."cases" ADD COLUMN "located" boolean;--> statement-breakpoint
ALTER TABLE "eval"."scores" ADD COLUMN "recall" real;--> statement-breakpoint
ALTER TABLE "eval"."scores" ADD COLUMN "false_positive_rate" real;