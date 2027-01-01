ALTER TABLE "school_settings" ALTER COLUMN "lock_office_pc_minutes" SET DEFAULT 60;--> statement-breakpoint
-- John, 1 Jan 2027: office PCs lock after 1 hour without activity, because the office can be
-- busy for long stretches. A school still on the old 15-minute default moves to the hour; a
-- time an Admin chose is kept.
UPDATE "school_settings" SET "lock_office_pc_minutes" = 60, "updated_at" = now(), "version" = "version" + 1 WHERE "lock_office_pc_minutes" = 15;
