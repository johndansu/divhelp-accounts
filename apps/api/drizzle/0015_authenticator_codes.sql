ALTER TABLE "sessions" ADD COLUMN "code_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_last_step" integer;