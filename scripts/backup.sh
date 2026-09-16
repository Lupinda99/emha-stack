#!/bin/bash
# Daily local backup of the emha.app stack (D4, 2026-09-11): Postgres databases via pg_dump
# (consistent, restorable — a raw tar of a live pg_data directory is not), the named volumes
# that hold real user-uploaded content, and (2026-09-14) the stack's own config/code/.env so a
# full rebuild is actually possible — DB+volume backups alone are useless for disaster recovery
# without the app source and the secrets (DOKU_ENCRYPTION_KEY especially: lose it and every
# encrypted customer credential in doku becomes permanently undecryptable even with a perfect
# DB restore). This protects against data mistakes (bad migration, accidental delete, app bug,
# total VPS loss) on this VPS; it is NOT yet off-site — that's a separate, deliberately deferred
# step (FTPS target TBD).
set -euo pipefail

STACK_DIR=/opt/stack
BACKUP_ROOT=/opt/backups
RETENTION_DAYS=14
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_ROOT/$TIMESTAMP"
mkdir -p "$DEST"

# Source PG_PASS from the same .env file docker compose itself reads — never echoed, only used
# in-process by pg_dump below.
set -a
# shellcheck disable=SC1091
source "$STACK_DIR/.env"
set +a

# The "authentik" Postgres role is the cluster superuser (created via POSTGRES_USER at first
# init), so it can dump every app database, not just its own — no need for DOKU_PG_PASS/
# KNOW_PG_PASS here.
for db in authentik doku know go profile; do
  docker exec -e PGPASSWORD="$PG_PASS" stack-postgresql-1 pg_dump -U authentik -d "$db" \
    | gzip > "$DEST/${db}.sql.gz"
done

# Named volumes with real uploaded/generated content worth restoring. pg_data is deliberately
# excluded — it's covered by the pg_dumps above.
for vol in authentik_media know_uploads speak_library share_files doku_uploads go_uploads; do
  docker run --rm \
    -v "stack_${vol}:/source:ro" \
    -v "$DEST:/backup" \
    alpine tar czf "/backup/${vol}.tar.gz" -C /source .
done

# Stack config/code/.env — everything needed to rebuild the app from nothing on a fresh server:
# every app's source (server.js, Dockerfiles, public/), docker-compose.yml, Caddyfile, and .env
# (INTERNAL_SECRET, DOKU_ENCRYPTION_KEY, PG_PASS, API keys). Excludes stale manual .bak-* dirs
# left over from past sessions (not current state, just clutter) and this backup dir itself.
tar czf "$DEST/stack-config.tar.gz" \
  --exclude='doku.bak-*' \
  -C / opt/stack
chmod 600 "$DEST/stack-config.tar.gz"

find "$BACKUP_ROOT" -maxdepth 1 -mindepth 1 -type d -mtime +"$RETENTION_DAYS" -exec rm -rf {} +

echo "$(date -Iseconds) backup complete: $DEST ($(du -sh "$DEST" | cut -f1))"
