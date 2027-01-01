CREATE TABLE "staff_rents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"staff_id" uuid NOT NULL,
	"yearly_rent_kobo" bigint NOT NULL,
	"effective_from_month" date NOT NULL,
	CONSTRAINT "staff_rents_amount" CHECK ("staff_rents"."yearly_rent_kobo" >= 0)
);
--> statement-breakpoint
ALTER TABLE "staff_rents" ADD CONSTRAINT "staff_rents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rents" ADD CONSTRAINT "staff_rents_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rents" ADD CONSTRAINT "staff_rents_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_rents_staff" ON "staff_rents" USING btree ("staff_id");--> statement-breakpoint

-- Hand-written. docs/06 §5: the office PCs find their changes by sync_txid, as for every
-- copied table: they work payslips out offline, so they need each person's rent too.
CREATE TRIGGER staff_rents_sync_txid BEFORE INSERT OR UPDATE ON staff_rents
  FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid();
--> statement-breakpoint
CREATE INDEX staff_rents_sync ON staff_rents (sync_txid, id);
