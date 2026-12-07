CREATE TABLE "previous_admission_numbers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sync_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"student_id" uuid NOT NULL,
	"admission_no" text NOT NULL,
	"replaced_on" date NOT NULL,
	"term_id" uuid,
	CONSTRAINT "previous_admission_numbers_admission_no_unique" UNIQUE("admission_no")
);
--> statement-breakpoint
ALTER TABLE "previous_admission_numbers" ADD CONSTRAINT "previous_admission_numbers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "previous_admission_numbers" ADD CONSTRAINT "previous_admission_numbers_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "previous_admission_numbers" ADD CONSTRAINT "previous_admission_numbers_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "previous_admission_numbers" ADD CONSTRAINT "previous_admission_numbers_term_id_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."terms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "previous_admission_numbers_student" ON "previous_admission_numbers" USING btree ("student_id");--> statement-breakpoint
-- docs/06 §5: the office PCs find their changes by sync_txid, as for every copied table.
CREATE TRIGGER previous_admission_numbers_sync_txid BEFORE INSERT OR UPDATE ON previous_admission_numbers
  FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid();
--> statement-breakpoint
CREATE INDEX previous_admission_numbers_sync ON previous_admission_numbers (sync_txid, id);
--> statement-breakpoint
-- John, 7 Dec 2026: a number a student had before is never another student's current number,
-- and the other way round, so an old number always finds the one student who had it.
CREATE FUNCTION divhelp_admission_no_unused() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'students' THEN
    IF EXISTS (SELECT 1 FROM previous_admission_numbers
                WHERE admission_no = NEW.admission_no AND student_id <> NEW.id) THEN
      RAISE EXCEPTION 'Admission number % was used before by another student.', NEW.admission_no
        USING ERRCODE = 'unique_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM students
                 WHERE admission_no = NEW.admission_no AND id <> NEW.student_id) THEN
    RAISE EXCEPTION 'Admission number % is another student''s number.', NEW.admission_no
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER students_admission_no_unused BEFORE INSERT OR UPDATE OF admission_no ON students
  FOR EACH ROW EXECUTE FUNCTION divhelp_admission_no_unused();
--> statement-breakpoint
CREATE TRIGGER previous_admission_numbers_unused BEFORE INSERT OR UPDATE ON previous_admission_numbers
  FOR EACH ROW EXECUTE FUNCTION divhelp_admission_no_unused();
