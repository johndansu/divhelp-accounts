ALTER TYPE "public"."audit_action" ADD VALUE 'edit';--> statement-breakpoint
CREATE TABLE "field_edits" (
	"table_name" text NOT NULL,
	"row_id" uuid NOT NULL,
	"field" text NOT NULL,
	"edited_at" timestamp with time zone NOT NULL,
	"edited_by" uuid NOT NULL,
	"device_id" uuid,
	"sync_entry_id" uuid NOT NULL,
	CONSTRAINT "field_edits_table_name_row_id_field_pk" PRIMARY KEY("table_name","row_id","field")
);
--> statement-breakpoint
ALTER TABLE "field_edits" ADD CONSTRAINT "field_edits_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_edits" ADD CONSTRAINT "field_edits_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;