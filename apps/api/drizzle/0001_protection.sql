-- Hand-written: what the schema files cannot say. Searching, the app's database role,
-- append-only protection, the payslip lock, ledger checks and the balance cache.

-- Search-as-you-type on student names and admission numbers (docs/02, key indexes).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX students_name_trgm ON students
  USING gin ((first_name || ' ' || coalesce(middle_name, '') || ' ' || last_name) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX students_admission_no_trgm ON students USING gin (admission_no gin_trgm_ops);
--> statement-breakpoint

-- The role the API works through. It owns nothing, so it cannot change the schema, drop
-- the triggers below or grant itself more. Its login is made by the migrate script.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'divhelp_app') THEN
    CREATE ROLE divhelp_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint

-- Called by the migrate script after every run, so tables added by later migrations get
-- the same grants. Nothing is deleted anywhere (CLAUDE.md rule 6), and append-only tables
-- take inserts only (rule 4). The two exceptions are rebuilt, never edited by hand:
-- payment_allocations (from the ledger) and payslip_lines (while their run is a draft).
CREATE FUNCTION divhelp_grant_app_role() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  append_only text;
BEGIN
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM divhelp_app;
  GRANT USAGE ON SCHEMA public TO divhelp_app;
  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO divhelp_app;
  FOREACH append_only IN ARRAY ARRAY[
    'ledger_entries', 'payments', 'cash_movements', 'stock_movements', 'audit_log',
    'balance_checks'
  ] LOOP
    EXECUTE format('REVOKE UPDATE ON %I FROM divhelp_app', append_only);
  END LOOP;
  GRANT DELETE ON payment_allocations, payslip_lines TO divhelp_app;
END
$$;
--> statement-breakpoint

-- The second lock on append-only tables: it stops even the owner, so a mistake in code or
-- a hand-typed query cannot change money history.
CREATE FUNCTION divhelp_refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed. Correct a mistake with a reversal row.',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  append_only text;
BEGIN
  FOREACH append_only IN ARRAY ARRAY[
    'ledger_entries', 'payments', 'cash_movements', 'stock_movements', 'audit_log',
    'balance_checks'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION divhelp_refuse_change()',
      append_only || '_append_only', append_only);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change()',
      append_only || '_no_truncate', append_only);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Payslips can change only while their run is a draft (rules §11; John, 4 Dec 2026), and
-- are never deleted. Their lines follow the same lock, but a draft line can be removed.
CREATE FUNCTION divhelp_payroll_run_status(p_run_id uuid) RETURNS payroll_status
LANGUAGE sql STABLE AS $$
  SELECT status FROM payroll_runs WHERE id = p_run_id
$$;
--> statement-breakpoint
CREATE FUNCTION divhelp_payslip_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Payslips are never deleted.' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (TG_OP = 'UPDATE' AND divhelp_payroll_run_status(OLD.payroll_run_id) <> 'draft')
    OR divhelp_payroll_run_status(NEW.payroll_run_id) <> 'draft' THEN
    RAISE EXCEPTION 'This payroll run has been submitted, so its payslips are locked.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payslips_lock BEFORE INSERT OR UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION divhelp_payslip_lock();
--> statement-breakpoint
CREATE TRIGGER payslips_no_truncate BEFORE TRUNCATE ON payslips
  FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change();
--> statement-breakpoint
CREATE FUNCTION divhelp_payslip_line_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  locked boolean := false;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    locked := locked OR divhelp_payroll_run_status(
      (SELECT payroll_run_id FROM payslips WHERE id = OLD.payslip_id)) <> 'draft';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    locked := locked OR divhelp_payroll_run_status(
      (SELECT payroll_run_id FROM payslips WHERE id = NEW.payslip_id)) <> 'draft';
  END IF;
  IF locked THEN
    RAISE EXCEPTION 'This payroll run has been submitted, so its payslips are locked.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payslip_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON payslip_lines
  FOR EACH ROW EXECUTE FUNCTION divhelp_payslip_line_lock();
--> statement-breakpoint
CREATE TRIGGER payslip_lines_no_truncate BEFORE TRUNCATE ON payslip_lines
  FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change();
--> statement-breakpoint

-- The payslip lock only holds if a run cannot slip back to draft once approved, so a run
-- moves only as payrollTransition() allows: draft → submitted → approved → paid, and a
-- rejection sends a submitted run back to draft. Its month and totals are fixed once submitted.
CREATE FUNCTION divhelp_payroll_run_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status = 'submitted')
    OR (OLD.status = 'submitted' AND NEW.status IN ('approved', 'draft'))
    OR (OLD.status = 'approved' AND NEW.status = 'paid')
  ) THEN
    RAISE EXCEPTION 'A payroll run cannot go from % to %.', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.status <> 'draft'
    AND (NEW.month, NEW.total_gross_kobo, NEW.total_net_kobo)
      IS DISTINCT FROM (OLD.month, OLD.total_gross_kobo, OLD.total_net_kobo) THEN
    RAISE EXCEPTION 'This payroll run has been submitted, so its month and totals are locked.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_runs_guard BEFORE UPDATE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION divhelp_payroll_run_guard();
--> statement-breakpoint

-- Rules §8: a reversal is on the same student as its original and is its exact opposite.
-- (One reversal per entry is the unique index on reverses_entry_id.)
CREATE FUNCTION divhelp_ledger_check_reversal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  original ledger_entries%ROWTYPE;
BEGIN
  IF NEW.entry_type = 'reversal' THEN
    SELECT * INTO original FROM ledger_entries WHERE id = NEW.reverses_entry_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The entry this reversal cancels does not exist.'
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF original.student_id <> NEW.student_id THEN
      RAISE EXCEPTION 'A reversal must be on the same student as the entry it cancels.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.amount_kobo <> -original.amount_kobo THEN
      RAISE EXCEPTION 'A reversal must be the exact opposite of the entry it cancels.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_check_reversal BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION divhelp_ledger_check_reversal();
--> statement-breakpoint

-- CLAUDE.md rule 5: students.balance_kobo is a cache of the ledger sum. Every new entry
-- adds to it in the same transaction, so it cannot drift unless someone bypasses this.
CREATE FUNCTION divhelp_ledger_update_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE students SET balance_kobo = balance_kobo + NEW.amount_kobo WHERE id = NEW.student_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_update_balance AFTER INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION divhelp_ledger_update_balance();
--> statement-breakpoint

-- A student's balance worked out from the ledger alone.
CREATE FUNCTION divhelp_ledger_balance(p_student_id uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(amount_kobo), 0)::bigint FROM ledger_entries WHERE student_id = p_student_id
$$;
--> statement-breakpoint

-- Rebuilds the cache from the ledger: for one student, or for everyone when given null.
-- Returns how many cached balances were wrong and have been put right.
CREATE FUNCTION divhelp_rebuild_balances(p_student_id uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  fixed integer;
BEGIN
  WITH sums AS (
    SELECT s.id, coalesce(sum(l.amount_kobo), 0)::bigint AS ledger_kobo
    FROM students s
    LEFT JOIN ledger_entries l ON l.student_id = s.id
    WHERE p_student_id IS NULL OR s.id = p_student_id
    GROUP BY s.id
  )
  UPDATE students s
  SET balance_kobo = sums.ledger_kobo, updated_at = now()
  FROM sums
  WHERE s.id = sums.id AND s.balance_kobo <> sums.ledger_kobo;
  GET DIAGNOSTICS fixed = ROW_COUNT;
  RETURN fixed;
END
$$;
--> statement-breakpoint

-- The nightly check (rules §2; John, 4 Dec 2026): compares every cached balance with the
-- ledger and records the result in balance_checks. It reports; it does not fix. The id is a
-- UUIDv7 from the caller, like every other id.
CREATE FUNCTION divhelp_check_balances(p_check_id uuid) RETURNS balance_checks
LANGUAGE plpgsql AS $$
DECLARE
  result balance_checks;
BEGIN
  WITH sums AS (
    SELECT s.id, s.balance_kobo, coalesce(sum(l.amount_kobo), 0)::bigint AS ledger_kobo
    FROM students s
    LEFT JOIN ledger_entries l ON l.student_id = s.id
    GROUP BY s.id, s.balance_kobo
  ),
  differences AS (
    SELECT * FROM sums WHERE balance_kobo <> ledger_kobo
  )
  INSERT INTO balance_checks (id, students_checked, differences_found, differences)
  SELECT
    p_check_id,
    (SELECT count(*) FROM sums),
    (SELECT count(*) FROM differences),
    coalesce(
      (SELECT jsonb_agg(jsonb_build_object(
          'student_id', id,
          'cached_kobo', balance_kobo::text,
          'ledger_kobo', ledger_kobo::text) ORDER BY id)
        FROM differences),
      '[]'::jsonb)
  RETURNING * INTO result;
  RETURN result;
END
$$;
