-- Step 11 (John, 6 Dec 2026). Hand-written: what the schema files cannot say about the two
-- new payroll tables.

-- docs/06 §5: the office PCs find their changes by sync_txid, as for every copied table.
CREATE TRIGGER payslip_adjustments_sync_txid BEFORE INSERT OR UPDATE ON payslip_adjustments
  FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid();
--> statement-breakpoint
CREATE INDEX payslip_adjustments_sync ON payslip_adjustments (sync_txid, id);
--> statement-breakpoint
CREATE TRIGGER payroll_remittances_sync_txid BEFORE INSERT OR UPDATE ON payroll_remittances
  FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid();
--> statement-breakpoint
CREATE INDEX payroll_remittances_sync ON payroll_remittances (sync_txid, id);
--> statement-breakpoint

-- A remittance is money paid out: history, like the ledger (CLAUDE.md rule 4).
CREATE TRIGGER payroll_remittances_append_only BEFORE UPDATE OR DELETE ON payroll_remittances
  FOR EACH ROW EXECUTE FUNCTION divhelp_refuse_change();
--> statement-breakpoint
CREATE TRIGGER payroll_remittances_no_truncate BEFORE TRUNCATE ON payroll_remittances
  FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change();
--> statement-breakpoint

-- Adjustments are locked with the payslips once the run is submitted (rules §11).
CREATE FUNCTION divhelp_payslip_adjustment_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  locked boolean;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    locked := (SELECT status FROM payroll_runs WHERE id = OLD.payroll_run_id) <> 'draft';
    IF locked THEN
      RAISE EXCEPTION 'This payroll run has been submitted, so its payslips are locked.'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    locked := (SELECT status FROM payroll_runs WHERE id = NEW.payroll_run_id) <> 'draft';
    IF locked THEN
      RAISE EXCEPTION 'This payroll run has been submitted, so its payslips are locked.'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payslip_adjustments_lock BEFORE INSERT OR UPDATE OR DELETE ON payslip_adjustments
  FOR EACH ROW EXECUTE FUNCTION divhelp_payslip_adjustment_lock();
--> statement-breakpoint
CREATE TRIGGER payslip_adjustments_no_truncate BEFORE TRUNCATE ON payslip_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change();
--> statement-breakpoint
-- docs/06 §5: a removed draft adjustment leaves a marker, so the PCs remove their copy too.
CREATE TRIGGER payslip_adjustments_tombstone AFTER DELETE ON payslip_adjustments
  FOR EACH ROW EXECUTE FUNCTION divhelp_leave_tombstone();
--> statement-breakpoint

-- The app role: payroll_remittances take inserts only, and a draft adjustment may be removed.
CREATE OR REPLACE FUNCTION divhelp_grant_app_role() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  append_only text;
BEGIN
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM divhelp_app;
  GRANT USAGE ON SCHEMA public TO divhelp_app;
  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO divhelp_app;
  FOREACH append_only IN ARRAY ARRAY[
    'ledger_entries', 'payments', 'cash_movements', 'stock_movements', 'audit_log',
    'balance_checks', 'sync_uploads', 'cancelled_receipts', 'payroll_remittances'
  ] LOOP
    EXECUTE format('REVOKE UPDATE ON %I FROM divhelp_app', append_only);
  END LOOP;
  GRANT DELETE ON payment_allocations, payslip_lines, payslip_adjustments TO divhelp_app;
END
$$;
