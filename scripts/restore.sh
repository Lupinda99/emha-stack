#!/bin/bash
# Neuaufbau auf einem FRISCHEN Server aus einem Nachtbackup (docs/betrieb/notfall.md, Lage C).
# Spielt Rollen, Datenbanken, Volumes und Host-Pfade zurück — genau den Umfang aus
# scripts/backup-scope.sh, aus dem auch backup.sh liest. Bis 2026-12-04 stand dieser Ablauf als
# abgetippte Liste in backup.md und war dort veraltet (10 von 18 Volumes): wer ihr im Ernstfall
# gefolgt wäre, hätte tickets, customers, settings, runbooks, emergency, remote und portal verloren.
#
# Aufruf:  scripts/restore.sh <Backup-Verzeichnis> [--dry-run]
#   --dry-run   nur prüfen und anzeigen, was geschehen würde (braucht kein Docker)
#
# Voraussetzung: stack-config.tar.gz ist nach /opt ausgepackt (daraus stammt dieses Skript samt
# .env), Docker Engine mit Compose v2 ist installiert, es läuft noch KEIN Dienst des Stacks.
#
# Schutz: Das Skript weigert sich, sobald ein App-Container läuft, eine Zieldatenbank schon
# Tabellen hat oder ein Zielvolume schon Dateien enthält. Es gibt bewusst keinen Schalter zum
# Überschreiben — eine einzelne Datenbank oder ein einzelnes Volume in einem laufenden System
# zurückzuholen steht in docs/betrieb/backup.md.
set -euo pipefail
cd "$(dirname "$0")/.."

DRY=0
BACKUP=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "FEHLER: unbekannter Schalter $arg"; exit 2 ;;
    *) BACKUP="${arg%/}" ;;
  esac
done
[ -n "$BACKUP" ] || { echo "Aufruf: scripts/restore.sh <Backup-Verzeichnis> [--dry-run]"; exit 2; }
[ -d "$BACKUP" ] || { echo "FEHLER: $BACKUP ist kein Verzeichnis"; exit 1; }
BACKUP="$(cd "$BACKUP" && pwd)"

# shellcheck disable=SC1091
source scripts/backup-scope.sh

# RESTORE_PROJEKT nur für die Probe neben einem laufenden Stack (docs/betrieb/notfall.md, „die Probe“):
# ein anderer Projektname legt eigene Container und Volumes an und berührt den Betrieb nicht.
PROJEKT="${RESTORE_PROJEKT:-stack}"
PG="${PROJEKT}-postgresql-1"
schritt() { echo; echo "== $* =="; }
tun() { if [ "$DRY" = 1 ]; then echo "   würde:  $*"; else "$@"; fi; }
psql_exec() { docker exec -i "$PG" psql -U authentik "$@"; }

# ------------------------------------------------------------------ 1. Vollständigkeit
schritt "1. Backup vollständig? ($BACKUP)"
FEHLT=""
[ -f "$BACKUP/.complete" ] || echo "   WARNUNG keine Fertig-Marke .complete — das Backup wurde womöglich abgebrochen"
pruefe() { if [ -s "$BACKUP/$1" ]; then echo "   ok      $1"; else echo "   FEHLT   $1"; FEHLT="$FEHLT $1"; fi; }
pruefe globals.sql.gz
for db in $BACKUP_DATABASES; do pruefe "${db}.sql.gz"; done
for vol in $BACKUP_VOLUMES; do pruefe "${vol}.tar.gz"; done
for hostpath in $BACKUP_HOST_PATHS; do
  # backup.sh überspringt Host-Pfade, die es beim Sichern nicht gab — hier also kein Fehler.
  f="hostpath-$(basename "$hostpath").tar.gz"
  if [ -s "$BACKUP/$f" ]; then echo "   ok      $f"; else echo "   —       $f (nicht im Backup, wird übersprungen)"; fi
done
if [ -n "$FEHLT" ]; then
  echo "FEHLER: im Backup fehlen:$FEHLT"
  echo "        Ein älteres Backup nehmen oder den Umfang (scripts/backup-scope.sh) mit dem Stand des Backups vergleichen."
  exit 1
fi
if [ ! -f .env ]; then
  echo "FEHLER: .env fehlt in $PWD — stack-config.tar.gz zuerst nach /opt auspacken"
  [ "$DRY" = 1 ] || exit 1
fi

# ------------------------------------------------------------------ 2. Ziel wirklich leer?
schritt "2. Ziel ist ein frischer Server?"
if [ "$DRY" = 1 ]; then
  echo "   würde:  prüfen, dass kein App-Container läuft und Datenbanken/Volumes leer sind"
else
  command -v docker >/dev/null || { echo "FEHLER: docker fehlt"; exit 1; }
  LAUFEND="$(docker ps --filter "label=com.docker.compose.project=$PROJEKT" --format '{{.Label "com.docker.compose.service"}}' | grep -v '^postgresql$' || true)"
  if [ -n "$LAUFEND" ]; then
    echo "FEHLER: hier läuft bereits ein Stack ($(echo "$LAUFEND" | tr '\n' ' ')). restore.sh ist nur für den Neuaufbau."
    exit 1
  fi
  for vol in $BACKUP_VOLUMES; do
    if docker volume inspect "${PROJEKT}_${vol}" >/dev/null 2>&1; then
      INHALT="$(docker run --rm -v "${PROJEKT}_${vol}:/ziel:ro" alpine sh -c 'ls -A /ziel | head -1')"
      [ -z "$INHALT" ] || { echo "FEHLER: Volume ${PROJEKT}_${vol} enthält schon Daten"; exit 1; }
    fi
  done
  echo "   ok      kein App-Container, keine gefüllten Volumes"
fi

# ------------------------------------------------------------------ 3. Postgres
schritt "3. Postgres starten"
tun docker compose -p "$PROJEKT" up -d postgresql
if [ "$DRY" = 0 ]; then
  for _ in $(seq 1 60); do docker exec "$PG" pg_isready -U authentik -q 2>/dev/null && break; sleep 2; done
  docker exec "$PG" pg_isready -U authentik -q || { echo "FEHLER: Postgres wird nicht bereit — docker compose logs postgresql"; exit 1; }
  for db in $BACKUP_DATABASES; do
    if [ "$(psql_exec -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='$db'")" = 1 ]; then
      TABELLEN="$(psql_exec -d "$db" -Atc "SELECT count(*) FROM pg_stat_user_tables")"
      [ "$TABELLEN" = 0 ] || { echo "FEHLER: Datenbank $db hat schon $TABELLEN Tabellen"; exit 1; }
    fi
  done
fi

schritt "4. Rollen (globals.sql.gz)"
# Ohne ON_ERROR_STOP: die Rolle authentik hat das Image beim ersten Start schon angelegt, ihr
# CREATE ROLE schlägt erwartbar fehl; das folgende ALTER ROLE setzt trotzdem den Passwort-Hash.
if [ "$DRY" = 1 ]; then echo "   würde:  globals.sql.gz einspielen"
else gunzip -c "$BACKUP/globals.sql.gz" | psql_exec -d postgres -q 2>&1 | grep -v 'already exists' || true; fi

schritt "5. Datenbanken"
for db in $BACKUP_DATABASES; do
  if [ "$DRY" = 1 ]; then echo "   würde:  $db anlegen (Besitzer $db) und ${db}.sql.gz einspielen"; continue; fi
  [ "$(psql_exec -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='$db'")" = 1 ] \
    || psql_exec -d postgres -v ON_ERROR_STOP=1 -qc "CREATE DATABASE \"$db\" OWNER \"$db\""
  gunzip -c "$BACKUP/${db}.sql.gz" | psql_exec -d "$db" -v ON_ERROR_STOP=1 -q >/dev/null
  echo "   ok      $db ($(psql_exec -d "$db" -Atc "SELECT count(*) FROM pg_stat_user_tables") Tabellen)"
done

schritt "6. Volumes"
for vol in $BACKUP_VOLUMES; do
  if [ "$DRY" = 1 ]; then echo "   würde:  ${PROJEKT}_${vol} aus ${vol}.tar.gz füllen"; continue; fi
  # Mit den Compose-Etiketten angelegt, sonst meldet `docker compose up` jedes Volume als fremd.
  docker volume inspect "${PROJEKT}_${vol}" >/dev/null 2>&1 || docker volume create \
    --label "com.docker.compose.project=$PROJEKT" --label "com.docker.compose.volume=$vol" \
    "${PROJEKT}_${vol}" >/dev/null
  docker run --rm -v "${PROJEKT}_${vol}:/ziel" -v "$BACKUP:/backup:ro" alpine \
    tar xzf "/backup/${vol}.tar.gz" -C /ziel
  echo "   ok      $vol"
done

schritt "7. Host-Pfade"
for hostpath in $BACKUP_HOST_PATHS; do
  f="$BACKUP/hostpath-$(basename "$hostpath").tar.gz"
  [ -s "$f" ] || continue
  if [ "$DRY" = 1 ]; then echo "   würde:  $hostpath aus $(basename "$f") füllen"; continue; fi
  mkdir -p "$hostpath"
  [ -z "$(ls -A "$hostpath")" ] || { echo "FEHLER: $hostpath enthält schon Daten"; exit 1; }
  tar xzf "$f" -C "$hostpath"
  echo "   ok      $hostpath"
done

schritt "Fertig — so geht es weiter"
cat <<'EOF'
   1. DNS auf diesen Server zeigen lassen (A-Record der Domain und Wildcard), erst JETZT.
   2. docker compose up -d --build      (Images werden neu gebaut, 15 bis 30 Minuten)
   3. docker compose ps                 (alles „healthy“)
   4. scripts/backup-restore-test.sh <dieses Backup-Verzeichnis>
   5. Anmelden, einen Kunden öffnen, ein gespeichertes Passwort aufdecken (prüft die Schlüssel in .env)
   6. Cron-Einträge neu setzen: Abschnitt „Wann, wohin, wie lange“ in docs/betrieb/backup.md
   7. Agenten und Sperren: docs/betrieb/wiederanlauf.md
EOF
