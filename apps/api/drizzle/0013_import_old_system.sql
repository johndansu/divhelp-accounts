CREATE TYPE "public"."import_file_kind" AS ENUM('students', 'discounts', 'balances');--> statement-breakpoint
CREATE TYPE "public"."import_run_status" AS ENUM('staging', 'admin_signed', 'signed_off', 'discarded');--> statement-breakpoint
ALTER TYPE "public"."entry_type" ADD VALUE 'opening_balance';--> statement-breakpoint
CREATE TABLE "import_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" "import_file_kind" NOT NULL,
	"file_name" text NOT NULL,
	"content" jsonb NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "import_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"kind" "import_file_kind" NOT NULL,
	"columns" jsonb NOT NULL,
	CONSTRAINT "import_mappings_kind_unique" UNIQUE("kind")
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"status" "import_run_status" DEFAULT 'staging' NOT NULL,
	"admin_signed_by" uuid,
	"admin_signed_at" timestamp with time zone,
	"proprietor_signed_by" uuid,
	"proprietor_signed_at" timestamp with time zone,
	"number_year" integer,
	"report" jsonb
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_sign";--> statement-breakpoint
ALTER TABLE "import_files" ADD CONSTRAINT "import_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_files" ADD CONSTRAINT "import_files_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_files" ADD CONSTRAINT "import_files_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_admin_signed_by_users_id_fk" FOREIGN KEY ("admin_signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_proprietor_signed_by_users_id_fk" FOREIGN KEY ("proprietor_signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_runs_one_open" ON "import_runs" USING btree ((true)) WHERE "import_runs"."status" IN ('staging', 'admin_signed');--> statement-breakpoint
CREATE UNIQUE INDEX "import_runs_one_signed_off" ON "import_runs" USING btree ((true)) WHERE "import_runs"."status" = 'signed_off';--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_sign" CHECK (("ledger_entries"."entry_type" IN ('charge', 'credit_transfer_out', 'refund') AND "ledger_entries"."amount_kobo" > 0)
        OR ("ledger_entries"."entry_type" IN ('discount', 'payment', 'credit_transfer_in', 'write_off') AND "ledger_entries"."amount_kobo" < 0)
        OR ("ledger_entries"."entry_type" = 'reversal' AND "ledger_entries"."amount_kobo" <> 0)
        OR ("ledger_entries"."entry_type"::text = 'opening_balance' AND "ledger_entries"."amount_kobo" <> 0 AND "ledger_entries"."fee_item_id" IS NULL));