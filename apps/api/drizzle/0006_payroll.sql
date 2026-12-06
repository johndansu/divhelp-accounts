CREATE TYPE "public"."loan_kind" AS ENUM('loan', 'advance');--> statement-breakpoint
CREATE TABLE "payroll_remittances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"payroll_run_id" uuid NOT NULL,
	"pay_component_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	CONSTRAINT "payroll_remittances_one" UNIQUE("payroll_run_id","pay_component_id"),
	CONSTRAINT "payroll_remittances_amount" CHECK ("payroll_remittances"."amount_kobo" > 0)
);
--> statement-breakpoint
CREATE TABLE "payslip_adjustments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"payroll_run_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"pay_component_id" uuid NOT NULL,
	"amount_kobo" bigint,
	"note" text,
	CONSTRAINT "payslip_adjustments_one" UNIQUE("payroll_run_id","staff_id","pay_component_id"),
	CONSTRAINT "payslip_adjustments_amount" CHECK ("payslip_adjustments"."amount_kobo" IS NULL OR "payslip_adjustments"."amount_kobo" >= 0)
);
--> statement-breakpoint
ALTER TABLE "staff_loans" ADD COLUMN "kind" "loan_kind" DEFAULT 'loan' NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_loans" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "school_settings" ADD COLUMN "bank_schedule_layout" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_remittances" ADD CONSTRAINT "payroll_remittances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_remittances" ADD CONSTRAINT "payroll_remittances_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_remittances" ADD CONSTRAINT "payroll_remittances_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_remittances" ADD CONSTRAINT "payroll_remittances_pay_component_id_pay_components_id_fk" FOREIGN KEY ("pay_component_id") REFERENCES "public"."pay_components"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_adjustments" ADD CONSTRAINT "payslip_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_adjustments" ADD CONSTRAINT "payslip_adjustments_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_adjustments" ADD CONSTRAINT "payslip_adjustments_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_adjustments" ADD CONSTRAINT "payslip_adjustments_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_adjustments" ADD CONSTRAINT "payslip_adjustments_pay_component_id_pay_components_id_fk" FOREIGN KEY ("pay_component_id") REFERENCES "public"."pay_components"("id") ON DELETE no action ON UPDATE no action;