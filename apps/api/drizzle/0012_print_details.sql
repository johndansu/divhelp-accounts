ALTER TABLE "schools" ADD COLUMN "bank_details" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "bank_account_last4" text;