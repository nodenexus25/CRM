#!/usr/bin/env bash
# TalentFlow logical backup: pg_dump (custom format) → optional AES-256 → local
# retention → optional off-site copy to S3. Exit code is non-zero on any failure
# so a scheduler (cron, ECS scheduled task, the compose `backup` service) alerts.
#
#   PGURL=postgresql://postgres:…@host:5432/talentflow scripts/backup.sh
#   scripts/backup.sh --daemon        # run daily at BACKUP_AT_UTC (HH:MM)
#
# Environment:
#   PGURL                  connection with read access to every table (the
#                          bootstrap superuser or the migrator, never the app role:
#                          RLS would hide other tenants' rows from it)
#   BACKUP_DIR             default ./backups
#   BACKUP_RETENTION_DAYS  local files older than this are deleted (default 14)
#   BACKUP_S3_URI          e.g. s3://bucket/postgres — uploaded with the AWS CLI
#   BACKUP_PASSPHRASE      when set, dumps are encrypted (openssl, AES-256-CBC, PBKDF2)
#   BACKUP_AT_UTC          daemon mode only, default 20:30 (02:00 IST)
set -euo pipefail

: "${PGURL:?PGURL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-14}"

log() { printf '{"time":"%s","msg":"%s"}\n' "$(date -u +%FT%TZ)" "$*"; }

backup_once() {
  mkdir -p "$BACKUP_DIR"
  local stamp file started
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  file="$BACKUP_DIR/talentflow-$stamp.dump"
  started=$(date +%s)

  log "backup started: $file"
  # --no-owner/--no-acl: a restore recreates ownership through db:roles and
  # migrations, so the dump stays portable between environments.
  pg_dump --dbname="$PGURL" --format=custom --compress=6 --no-owner --no-acl --file="$file.partial"
  mv "$file.partial" "$file"

  if [[ -n "${BACKUP_PASSPHRASE:-}" ]]; then
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$file" -out "$file.enc"
    rm -f "$file"
    file="$file.enc"
  fi
  sha256sum "$file" | awk '{print $1}' > "$file.sha256"

  if [[ -n "${BACKUP_S3_URI:-}" ]]; then
    aws s3 cp --only-show-errors "$file" "$BACKUP_S3_URI/$(basename "$file")"
    aws s3 cp --only-show-errors "$file.sha256" "$BACKUP_S3_URI/$(basename "$file").sha256"
    log "uploaded to $BACKUP_S3_URI"
  fi

  find "$BACKUP_DIR" -maxdepth 1 -name 'talentflow-*' -type f -mtime "+$RETENTION" -print -delete | sed 's/^/pruned: /' || true
  log "backup finished in $(( $(date +%s) - started ))s, $(du -h "$file" | cut -f1)"
}

if [[ "${1:-}" == "--daemon" ]]; then
  at="${BACKUP_AT_UTC:-20:30}"
  log "backup daemon: daily at $at UTC"
  while true; do
    now=$(date -u +%s)
    next=$(date -u -d "today $at" +%s)
    (( next <= now )) && next=$(date -u -d "tomorrow $at" +%s)
    sleep $(( next - now ))
    backup_once || log "backup FAILED"
  done
else
  backup_once
fi
