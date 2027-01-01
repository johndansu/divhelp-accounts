#!/bin/sh
# The restore test, once a month or once a term (docs/08 §6): restores a backup into a
# throwaway database next to the live one, checks it, then deletes it. The live database is
# only read from, never changed.
#
#   divhelp-restore-check            the newest backup in the off-site store
#   divhelp-restore-check <name>     that backup, from /backups or else from the off-site store
#
# The private backup key is needed to open the file. Mount it for this run only, at
# /run/divhelp/backup-key.txt (deploy/compose.yaml shows how), and take it away after.
set -eu
set -o pipefail

say() { echo "divhelp-restore-check: $*"; }
fail() { say "FAILED: $*"; exit 1; }

key="${BACKUP_AGE_IDENTITY:-/run/divhelp/backup-key.txt}"
[ -s "$key" ] || fail "the private backup key is not at $key."

check_db=divhelp_restore_check
work=$(mktemp -d)
cleanup() {
  rm -rf "$work"
  dropdb --if-exists --no-password "$check_db" >/dev/null 2>&1 || true
}
trap cleanup EXIT

name="${1:-}"
if [ -z "$name" ]; then
  : "${BACKUP_REMOTE:?Set BACKUP_REMOTE, or name a backup in /backups}"
  name=$(rclone lsf --include 'divhelp-*.dump.age' "$BACKUP_REMOTE" | sort | tail -n 1)
  [ -n "$name" ] || fail "there is no backup in $BACKUP_REMOTE."
fi
if [ -s "/backups/$name" ] && [ -n "${1:-}" ]; then
  cp "/backups/$name" "$work/backup.age"
  say "checking $name from this server"
else
  rclone copyto "$BACKUP_REMOTE/$name" "$work/backup.age"
  say "checking $name from $BACKUP_REMOTE"
fi

age -d -i "$key" -o "$work/backup.dump" "$work/backup.age" || fail "the key does not open $name."

dropdb --if-exists --no-password "$check_db" 2>/dev/null
createdb --no-password "$check_db"
pg_restore --no-password --exit-on-error -d "$check_db" "$work/backup.dump" || fail "$name did not restore."
rm -f "$work/backup.dump"

q() { psql --no-password -d "$check_db" -tA -v ON_ERROR_STOP=1 -c "$1"; }

students=$(q "SELECT count(*) FROM students")
ledger=$(q "SELECT count(*) FROM ledger_entries")
payments=$(q "SELECT count(*) FROM payments")
audit=$(q "SELECT count(*) FROM audit_log")
say "restored: $students students, $ledger ledger entries, $payments payments, $audit audit rows"

totals=$(q "SELECT (SELECT coalesce(sum(amount_kobo), 0) FROM ledger_entries) = (SELECT coalesce(sum(balance_kobo), 0) FROM students)")
[ "$totals" = "t" ] || fail "the ledger total and the students' balances total differ."
say "the ledger total equals the students' balances total"

# The nightly balance check (docs/01 §2), run on the restored copy.
differences=$(q "SELECT differences_found FROM divhelp_check_balances(gen_random_uuid())")
[ "$differences" = "0" ] || fail "the balance check found $differences students whose balance differs from their ledger."
say "balance check: 0 differences in $students students"

# The append-only rule must come back with the data (CLAUDE.md rule 4).
if [ "$ledger" -gt 0 ]; then
  if psql --no-password -d "$check_db" -q -v ON_ERROR_STOP=1 \
    -c "UPDATE ledger_entries SET amount_kobo = amount_kobo WHERE id = (SELECT id FROM ledger_entries LIMIT 1)" >/dev/null 2>&1; then
    fail "the restored database let a ledger entry be changed."
  fi
  say "the restored database still refuses changes to the ledger"
fi

say "PASSED. $name restores and its balances check out. The throwaway copy is deleted."
