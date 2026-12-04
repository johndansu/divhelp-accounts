-- docs/06-offline-sync.md (approved by John, 4 Dec 2026). Hand-written.

-- §5: every write stamps the row with its transaction, whatever the client sent, so a PC's
-- download bookmark can never skip a row.
CREATE FUNCTION divhelp_stamp_sync_txid() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_txid := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  synced text;
BEGIN
  FOR synced IN
    SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'sync_txid' AND table_name <> 'sync_tombstones'
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION divhelp_stamp_sync_txid()',
      synced || '_sync_txid', synced);
    EXECUTE format('CREATE INDEX %I ON %I (sync_txid, id)', synced || '_sync', synced);
  END LOOP;
END
$$;
--> statement-breakpoint

-- §5: a removed draft payslip line leaves a marker, so the PCs remove their copy too.
CREATE FUNCTION divhelp_leave_tombstone() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sync_tombstones (row_id, table_name) VALUES (OLD.id, TG_TABLE_NAME)
    ON CONFLICT (row_id) DO UPDATE SET sync_txid = pg_current_xact_id(), removed_at = now();
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payslip_lines_tombstone AFTER DELETE ON payslip_lines
  FOR EACH ROW EXECUTE FUNCTION divhelp_leave_tombstone();
--> statement-breakpoint

-- sync_uploads and cancelled_receipts are history, like the ledger: never changed or removed.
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
    'balance_checks', 'sync_uploads', 'cancelled_receipts'
  ] LOOP
    EXECUTE format('REVOKE UPDATE ON %I FROM divhelp_app', append_only);
  END LOOP;
  GRANT DELETE ON payment_allocations, payslip_lines TO divhelp_app;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  append_only text;
BEGIN
  FOREACH append_only IN ARRAY ARRAY['sync_uploads', 'cancelled_receipts'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION divhelp_refuse_change()',
      append_only || '_append_only', append_only);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION divhelp_refuse_change()',
      append_only || '_no_truncate', append_only);
  END LOOP;
END
$$;
