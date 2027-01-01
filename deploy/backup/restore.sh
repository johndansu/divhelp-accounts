#!/bin/sh
# Rebuilds the school's database from a backup, on a new or rebuilt server
# (docs/15-server-runbook.md, "If the server is lost"). It refuses to touch a database that
# already holds tables, so it can never overwrite the live records.
#
#   divhelp-restore <name>     a backup from /backups, or else from the off-site store
#
# Afterwards run `docker compose run --rm migrate`: it adds any newer migrations and creates
# the API's login again. The private backup key must be mounted at /run/divhelp/backup-key.txt
# for this run only.
set -eu
set -o pipefail

say() { echo "divhelp-restore: $*"; }
fail() { say "FAILED: $*"; exit 1; }

name="${1:-}"
[ -n "$name" ] || fail "name the backup to restore, for example divhelp-2027-01-31_0130.dump.age."
key="${BACKUP_AGE_IDENTITY:-/run/divhelp/backup-key.txt}"
[ -s "$key" ] || fail "the private backup key is not at $key."

tables=$(psql --no-password -tA -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public', 'drizzle')")
[ "$tables" = "0" ] || fail "database $PGDATABASE already has $tables tables. This only restores into an empty database."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ -s "/backups/$name" ]; then
  cp "/backups/$name" "$work/backup.age"
else
  : "${BACKUP_REMOTE:?Set BACKUP_REMOTE in backup.env}"
  rclone copyto "$BACKUP_REMOTE/$name" "$work/backup.age"
fi
age -d -i "$key" -o "$work/backup.dump" "$work/backup.age" || fail "the key does not open $name."

# The backup's grants name this role, which lives outside any one database.
psql --no-password -q -v ON_ERROR_STOP=1 -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'divhelp_app') THEN CREATE ROLE divhelp_app NOLOGIN; END IF; END \$\$"
# Objects belong to whoever restores them (the owner in .env), so the old owner's name does not
# matter. The API's own login is made again by the migrate step.
pg_restore --no-password --exit-on-error --no-owner -d "$PGDATABASE" "$work/backup.dump" \
  || fail "$name did not restore."

students=$(psql --no-password -tA -c "SELECT count(*) FROM students")
say "restored $name: $students students."
say "Next: docker compose run --rm migrate, then docker compose up -d."
