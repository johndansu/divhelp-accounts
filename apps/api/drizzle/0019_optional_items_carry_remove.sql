ALTER TYPE "public"."approval_kind" ADD VALUE 'optional_item_removal';--> statement-breakpoint
ALTER TABLE "student_optional_items" DROP CONSTRAINT "student_optional_items_once";--> statement-breakpoint
ALTER TABLE "fee_items" ADD COLUMN "carries_on" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD COLUMN "removed_by" uuid;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD COLUMN "removed_reason" text;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD COLUMN "removal_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD CONSTRAINT "student_optional_items_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD CONSTRAINT "student_optional_items_removal_approval_id_approvals_id_fk" FOREIGN KEY ("removal_approval_id") REFERENCES "public"."approvals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_optional_items_once" ON "student_optional_items" USING btree ("student_id","fee_item_id","term_id") WHERE "student_optional_items"."removed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "student_optional_items" ADD CONSTRAINT "student_optional_items_removed" CHECK (("student_optional_items"."removed_at" IS NULL) = ("student_optional_items"."removed_by" IS NULL)
        AND ("student_optional_items"."removed_at" IS NULL) = (coalesce(btrim("student_optional_items"."removed_reason"), '') = ''));