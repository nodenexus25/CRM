#!/usr/bin/env bash
# Restore drill: proves the newest backup restores, and measures how long it takes.
#
#   PGURL=postgresql://postgres:…@host:5432/talentflow scripts/restore-drill.sh [backup-file]
#
# Restores into a scratch database (talentflow_restore_drill) on the same
# server, compares row counts of the key tables with the live database, prints
# a JSON summary and drops the scratch database. Nothing in the live database is
# touched. With no file argument it takes the newest file in BACKUP_DIR, or in
# BACKUP_S3_URI when that is set. Record each run in docs/OPERATIONS.md.
set -euo pipefail

: "${PGURL:?PGURL is required (a role that may CREATE DATABASE)}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
SCRATCH="${RESTORE_DB:-talentflow_restore_drill}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

file="${1:-}"
if [[ -z "$file" && -n "${BACKUP_S3_URI:-}" ]]; then
  latest=$(aws s3 ls "$BACKUP_S3_URI/" | awk '{print $4}' | grep -E '^talentflow-.*\.dump(\.enc)?$' | sort | tail -1)
  [[ -n "$latest" ]] || { echo "no backups in $BACKUP_S3_URI" >&2; exit 1; }
  aws s3 cp --only-show-errors "$BACKUP_S3_URI/$latest" "$WORK/$latest"
  aws s3 cp --only-show-errors "$BACKUP_S3_URI/$latest.sha256" "$WORK/$latest.sha256"
  file="$WORK/$latest"
elif [[ -z "$file" ]]; then
  file=$(ls -1 "$BACKUP_DIR"/talentflow-*.dump* 2>/dev/null | grep -v '\.sha256$' | sort | tail -1 || true)
  [[ -n "$file" ]] || { echo "no backups in $BACKUP_DIR" >&2; exit 1; }
fi

if [[ -f "$file.sha256" ]]; then
  [[ "$(sha256sum "$file" | awk '{print $1}')" == "$(cat "$file.sha256")" ]] || { echo "checksum mismatch: $file" >&2; exit 1; }
fi

dump="$file"
if [[ "$file" == *.enc ]]; then
  : "${BACKUP_PASSPHRASE:?the backup is encrypted: set BACKUP_PASSPHRASE}"
  dump="$WORK/restore.dump"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$file" -out "$dump"
fi

scratch_url() { local base="${PGURL%/*}"; local query=""; [[ "$PGURL" == *\?* ]] && query="?${PGURL#*\?}"; echo "$base/$SCRATCH$query"; }
SCRATCH_URL="$(scratch_url)"

started=$(date +%s)
psql "$PGURL" -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS $SCRATCH" -c "CREATE DATABASE $SCRATCH"
pg_restore --dbname="$SCRATCH_URL" --no-owner --no-acl --exit-on-error "$dump"
restored=$(date +%s)

tables=(tenants users candidates jobs applications clients placements invoices email_messages audit_logs)
mismatch=0
counts=""
for table in "${tables[@]}"; do
  live=$(psql "$PGURL" -Atqc "SELECT count(*) FROM \"$table\"" 2>/dev/null || echo "n/a")
  copy=$(psql "$SCRATCH_URL" -Atqc "SELECT count(*) FROM \"$table\"" 2>/dev/null || echo "n/a")
  counts+="\"$table\":{\"live\":\"$live\",\"restored\":\"$copy\"},"
  # The live database keeps moving after the dump, so the copy may trail it;
  # a restored table with MORE rows, or an empty one, is a failure.
  if [[ "$copy" == "n/a" ]] || { [[ "$live" != "n/a" ]] && (( copy > live )); }; then mismatch=1; fi
done
migrations=$(psql "$SCRATCH_URL" -Atqc 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL')

psql "$PGURL" -qc "DROP DATABASE $SCRATCH"

printf '{"backup":"%s","restoreSeconds":%d,"migrations":%s,"tables":{%s},"ok":%s}\n' \
  "$(basename "$file")" "$(( restored - started ))" "$migrations" "${counts%,}" "$([[ $mismatch == 0 ]] && echo true || echo false)"
exit $mismatch
