#!/bin/sh
# The daily backup (docs/08 §6, docs/13 §3): a full copy of the database, encrypted to the
# school's backup key, kept on the server for a short while and copied off it.
#
# Needs: PGHOST, PGUSER, PGPASSWORD, PGDATABASE (the database owner, to read every table),
# BACKUP_AGE_RECIPIENTS (one or more age public keys, space-separated) and BACKUP_REMOTE
# (an rclone destination such as "offsite:divhelp-backups"). See deploy/backup.env.example.
set -eu
set -o pipefail

say() { echo "divhelp-backup $(date '+%Y-%m-%d %H:%M:%S'): $*"; }

: "${BACKUP_AGE_RECIPIENTS:?Set BACKUP_AGE_RECIPIENTS in backup.env}"
: "${BACKUP_REMOTE:?Set BACKUP_REMOTE in backup.env: a backup kept only on the server is not a backup}"
keep_local_days="${BACKUP_KEEP_LOCAL_DAYS:-14}"
keep_offsite_days="${BACKUP_KEEP_OFFSITE_DAYS:-0}"

recipients=""
for key in $BACKUP_AGE_RECIPIENTS; do
  recipients="$recipients -r $key"
done

mkdir -p /backups
name="divhelp-$(date '+%Y-%m-%d_%H%M').dump.age"
file="/backups/$name"
part="$file.part"
trap 'rm -f "$part"' EXIT

# Custom format, as in the restore drill of 30 Dec 2026. Only the encrypted file touches disk.
# shellcheck disable=SC2086
pg_dump --format=custom --no-password | age $recipients -o "$part"
if [ ! -s "$part" ]; then
  say "FAILED: the backup file is empty."
  exit 1
fi
mv "$part" "$file"
say "made $name ($(du -h "$file" | cut -f1))"

rclone copyto "$file" "$BACKUP_REMOTE/$name"
# Read it back from the off-site store before calling the day done.
if ! rclone lsf "$BACKUP_REMOTE/$name" | grep -qx "$name"; then
  say "FAILED: $name is not in $BACKUP_REMOTE after copying."
  exit 1
fi
say "copied $name off the server"

find /backups -maxdepth 1 -name 'divhelp-*.dump.age' -mtime "+$keep_local_days" -exec rm -f {} +
if [ "$keep_offsite_days" -gt 0 ]; then
  rclone delete --min-age "${keep_offsite_days}d" --include 'divhelp-*.dump.age' "$BACKUP_REMOTE"
fi

date '+%Y-%m-%d %H:%M:%S' > /backups/last-success
say "done"
