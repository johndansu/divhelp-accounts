CREATE TABLE "schools" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"name" text NOT NULL,
	"motto" text,
	"logo_key" text NOT NULL,
	"addresses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "schools_name_unique" UNIQUE("name"),
	CONSTRAINT "schools_logo_key" CHECK ("schools"."logo_key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
-- The two schools (John, 7 Dec 2026). The ids match packages/shared/src/schools.ts.
INSERT INTO "schools" ("id", "name", "motto", "logo_key", "addresses") VALUES
  ('01a24fce-74bf-7100-9820-d6caf0e7b9d3', 'Div-Help Schools', 'God Our Helper.', 'div-help-schools',
   '["16 Orobiyi Street, off Arowojobe Street, Oshodi, Lagos", "10 Adeyinka Allen Street, Mafoluku, Oshodi, Lagos", "5 Edun Street (Annex 2), off Arowojobe Street, Oshodi, Lagos", "33 Arowojobe Street (opposite Adidde Supermarket), Oshodi, Lagos"]'),
  ('01a24fce-74c1-71e8-bafb-a8bd701c3f06', 'Div-Help College', 'Leadership per Excellence', 'div-help-college',
   '["9 Orobiyi Street, off Arowojobe Street, Mafoluku/Oshodi, Lagos", "21 Orona Street, off Owoseni Street, Oshodi, Lagos"]');
--> statement-breakpoint
-- Classes already set up: JSS 1 to SS 3 are the College, the rest Div-Help Schools.
ALTER TABLE "classes" ADD COLUMN "school_id" uuid;--> statement-breakpoint
UPDATE "classes" SET "school_id" = CASE
  WHEN "name" ~* '^\s*(JSS|SS)\s*[0-9]' THEN '01a24fce-74c1-71e8-bafb-a8bd701c3f06'::uuid
  ELSE '01a24fce-74bf-7100-9820-d6caf0e7b9d3'::uuid
END;--> statement-breakpoint
ALTER TABLE "classes" ALTER COLUMN "school_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "schools" ADD CONSTRAINT "schools_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schools" ADD CONSTRAINT "schools_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- docs/06 §5: the office PCs find their changes by sync_txid, as for every copied table.
CREATE TRIGGER schools_sync_txid BEFORE INSERT OR UPDATE ON schools
  FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid();
--> statement-breakpoint
CREATE INDEX schools_sync ON schools (sync_txid, id);
