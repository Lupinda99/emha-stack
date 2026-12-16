#!/bin/bash
# Daily local backup of the emha.app stack (D4, 2026-09-11): Postgres databases via pg_dump
# (consistent, restorable — a raw tar of a live pg_data directory is not), the named volumes
# that hold real user-uploaded content, and (2026-09-14) the stack's own config/code/.env so a
# full rebuild is actually possible — DB+volume backups alone are useless for disaster recovery
# without the app source and the secrets (DOKU_ENCRYPTION_KEY especially: lose it and every
# encrypted customer credential in doku becomes permanently undecryptable even with a perfect
# DB restore). This protects against data mistakes (bad migration, accidental delete, app bug,
# total VPS loss) on this VPS; it is NOT yet off-site — that's a separate, deliberately deferred
# step (target TBD, see docs/betrieb/backup.md). Seit 2026-09-26 holt ein Rechner außerhalb die
# Nachtbackups verschlüsselt ab (scripts/backup-offsite.sh); unten steht eine Warnung im Protokoll,
# wenn das länger als OFFSITE_MAX_DAYS nicht mehr gelungen ist.
#
# What is backed up is defined in scripts/backup-scope.sh, which scripts/backup-restore-test.sh
# reads as well and checks back against the running cluster once a month.
set -euo pipefail

# Alles, was hier entsteht, enthaelt Kundendaten oder Zugangsdaten. Bis 2026-09-16 bekamen die
# Datenbank-Dumps und Volume-Archive 644 und die Zeitstempel-Ordner 755 — folgenlos, solange nur
# root eine Shell hat, aber eine Voraussetzung, die sich aendern kann. umask an einer Stelle ist
# verlaesslicher als ein chmod je Datei.
umask 077

# Relativ zum Skript, nicht fest /opt/stack: eine Kundeninstallation kann in einem anderen
# Verzeichnis liegen (install.sh traegt diesen Pfad so in die crontab ein).
STACK_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Ausgang an status melden (Heartbeat-Monitor „Tägliches Backup“, scripts/backup-heartbeat.sh): am
# Ende ein Erfolgssignal, bei jedem vorzeitigen Abbruch (set -e, Pipe, Signal) per EXIT-Falle ein
# Fehlschlag. Best effort — ist status nicht erreichbar, scheitert das Backup deshalb nie.
# shellcheck disable=SC1091
source "$STACK_DIR/scripts/backup-heartbeat.sh"
trap backup_exit_trap EXIT

BACKUP_ROOT=/opt/backups
RETENTION_DAYS=14
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_ROOT/$TIMESTAMP"
mkdir -p "$DEST"

# shellcheck disable=SC1091
source "$STACK_DIR/scripts/backup-scope.sh"

# The "authentik" Postgres role is the cluster superuser (created via POSTGRES_USER at first
# init), so it can dump every app database, not just its own — no need for DOKU_PG_PASS/
# KNOW_PG_PASS here. No PGPASSWORD either: pg_dump runs inside the container and connects over
# the Unix socket, which the official image's pg_hba.conf sets to "trust". Until 2026-09-21 the
# script sourced .env only to put PG_PASS into `docker exec -e PGPASSWORD=…`, where it was
# readable host-wide via `ps` for the duration of the dump (audit N9) — dropped for the same reason.
for db in $BACKUP_DATABASES; do
  docker exec stack-postgresql-1 pg_dump -U authentik -d "$db" \
    | gzip > "$DEST/${db}.sql.gz"
done

# Cluster-Globals: die Login-Rollen (doku, know, go, profile) samt Passwort-Hashes. pg_dump legt
# die NICHT mit ab — jeder Dump oben enthält zwar "ALTER TABLE ... OWNER TO doku", aber kein
# "CREATE ROLE doku". Auf einem frischen Cluster bricht das Einspielen deshalb sofort ab. Diese
# Datei ist die fehlende erste Zeile jeder Wiederherstellung (2026-09-16 beim Restore-Test
# aufgefallen). Enthält Passwort-Hashes → 600, wie stack-config.tar.gz.
docker exec stack-postgresql-1 pg_dumpall -U authentik --globals-only \
  | gzip > "$DEST/globals.sql.gz"
chmod 600 "$DEST/globals.sql.gz"

# Named volumes with real uploaded/generated content worth restoring. pg_data is deliberately
# excluded — it's covered by the pg_dumps above. See backup-scope.sh for the full reasoning.
for vol in $BACKUP_VOLUMES; do
  # umask muss INNERHALB des Containers gesetzt werden — das umask der Host-Shell wirkt nicht auf
  # Dateien, die ein Containerprozess anlegt (sonst bleiben die Volume-Archive bei 644).
  docker run --rm \
    -v "stack_${vol}:/source:ro" \
    -v "$DEST:/backup" \
    alpine sh -c "umask 077 && tar czf '/backup/${vol}.tar.gz' -C /source ."
done

# Host-Pfade ausserhalb von Docker-Volumes (2026-09-17: sites-gateway-Kundendaten unter
# /opt/client-sites -- siehe scripts/backup-scope.sh, BACKUP_HOST_PATHS). Existiert der Pfad
# (noch) nicht, wird er stillschweigend uebersprungen, statt das ganze Backup abzubrechen.
for hostpath in $BACKUP_HOST_PATHS; do
  [ -d "$hostpath" ] || continue
  name="$(basename "$hostpath")"
  docker run --rm \
    -v "${hostpath}:/source:ro" \
    -v "$DEST:/backup" \
    alpine sh -c "umask 077 && tar czf '/backup/hostpath-${name}.tar.gz' -C /source ."
done

# Stack config/code/.env — everything needed to rebuild the app from nothing on a fresh server:
# every app's source (server.js, Dockerfiles, public/), docker-compose.yml, Caddyfile, and .env
# (INTERNAL_SECRET, DOKU_ENCRYPTION_KEY, PG_PASS, API keys), plus the full .git history.
#
# Excluded: stale manual .bak-* dirs (clutter from before version control), node_modules (comes
# from npm ci during the image build) and the C#/.NET intermediates under agent/**/{bin,obj} —
# the same things .gitignore keeps out, for the same reason: they are reproducible and they are
# large. Leaving bin/obj in made this archive 136 MB instead of 35 MB. agent/dist IS kept on
# purpose (29 MB): it holds the signed installer customers download, so a restored server can
# hand out the agent immediately instead of first rebuilding it.
# Pfade relativ zu STACK_DIR (Kundeninstallation kann anderswo als /opt/stack liegen); im Archiv
# steht das Verzeichnis unter seinem Basisnamen, backup-restore-test.sh liest ihn genauso.
STACK_PARENT="$(dirname "$STACK_DIR")"
STACK_BASE="$(basename "$STACK_DIR")"
tar czf "$DEST/stack-config.tar.gz" \
  --exclude='doku.bak-*' \
  --exclude='*.bak-*' \
  --exclude='node_modules' \
  --exclude="$STACK_BASE/agent/*/bin" \
  --exclude="$STACK_BASE/agent/*/obj" \
  --exclude="$STACK_BASE/backups" \
  -C "$STACK_PARENT" "$STACK_BASE"
chmod 600 "$DEST/stack-config.tar.gz"

find "$BACKUP_ROOT" -maxdepth 1 -mindepth 1 -type d -name '[0-9]*-[0-9]*' -mtime +"$RETENTION_DAYS" -exec rm -rf {} +

# Fertig-Marke für scripts/backup-offsite.sh: nur vollständige Stände gehen nach außen.
touch "$DEST/.complete"
echo "$(date -Iseconds) backup complete: $DEST ($(du -sh "$DEST" | cut -f1))"
BACKUP_FINISHED=1
status_heartbeat ok "backup.sh ok: $TIMESTAMP ($(du -sh "$DEST" | cut -f1))"

# Off-Site-Abholung (scripts/backup-offsite.sh) überwachen. Der Abholer pingt zusätzlich einen
# Heartbeat-Monitor in status — dort kommt der Alarm her; diese Zeile ist die Spur im Protokoll.
# Erst prüfen, wenn Off-Site eingerichtet ist (Empfängerschlüssel vorhanden).
OFFSITE_MAX_DAYS=3
if [ -f "$BACKUP_ROOT/.offsite/recipient.asc" ]; then
  MARKER="$BACKUP_ROOT/.offsite/last-confirmed"
  if [ ! -s "$MARKER" ]; then
    echo "$(date -Iseconds) WARNUNG: noch keine Off-Site-Kopie bestätigt"
  elif [ $(( ( $(date +%s) - $(stat -c %Y "$MARKER") ) / 86400 )) -ge "$OFFSITE_MAX_DAYS" ]; then
    echo "$(date -Iseconds) WARNUNG: letzte Off-Site-Kopie älter als $OFFSITE_MAX_DAYS Tage: $(cat "$MARKER")"
  fi
fi

# Zweite Off-Site-Kopie in einen Objektspeicher außerhalb (scripts/backup-offsite-push.sh), nur wenn
# dort eine Upload-Adresse hinterlegt ist. Ein Fehlschlag lässt das Backup nicht scheitern — der
# Stand liegt ja hier und beim Abholer; die WARNUNG ist die Spur im Protokoll.
if [ -s "$BACKUP_ROOT/.offsite/push-url" ]; then
  "$STACK_DIR/scripts/backup-offsite-push.sh" "$TIMESTAMP" \
    || echo "$(date -Iseconds) WARNUNG: Off-Site-Upload fehlgeschlagen"
fi
