#!/bin/bash
# Vollständigkeitsprüfung des Backup-Umfangs: jede Datenbank im laufenden Cluster und jedes
# Daten-Volume muss in scripts/backup-scope.sh entweder gesichert oder ausdrücklich ausgenommen
# sein. Läuft (a) bei jedem Push als Teil von scripts/ci.sh und (b) im monatlichen Restore-Test.
#
# Grund: genau diese Lücke entsteht im Alltag. Am 16.09.2026 bekamen pass, labels, status und
# lookup im Parallel-Durchlauf eigene Volumes mit echten Inhalten — backup.sh wusste davon
# nichts, und im Ernstfall wären Passwort-Tresor, Etikettenvorlagen, Verfügbarkeitshistorie und
# die SSL-Wachliste weg gewesen. Ein Backup, das niemand gegen den Ist-Stand prüft, altert still.
#
# Braucht kein Passwort: psql läuft über den Unix-Socket im Container (trust), wie in ci.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck disable=SC1091
source scripts/backup-scope.sh

FEHLER=0

echo "-- Datenbanken"
LIVE_DBS="$(docker exec -i stack-postgresql-1 psql -U authentik -d postgres -Atc \
  "SELECT datname FROM pg_database WHERE datistemplate = false AND datname <> 'postgres' AND datname NOT LIKE 'restoretest\\_%' ORDER BY datname")"
for db in $LIVE_DBS; do
  if grep -qw -- "$db" <<<"$BACKUP_DATABASES"; then
    echo "   ok      $db"
  else
    echo "   FEHLT   $db — existiert im Cluster, steht aber nicht in scripts/backup-scope.sh"
    FEHLER=1
  fi
done

echo "-- Volumes"
LIVE_VOLS="$(docker volume ls --format '{{.Name}}' | sed -n 's/^stack_//p' | sort)"
for vol in $LIVE_VOLS; do
  if grep -qw -- "$vol" <<<"$BACKUP_VOLUMES"; then
    echo "   ok      $vol"
  elif grep -qw -- "$vol" <<<"$BACKUP_VOLUMES_SKIP"; then
    echo "   bewusst $vol"
  else
    BELEGT="$(docker run --rm -v "stack_${vol}:/s:ro" alpine du -sh /s 2>/dev/null | cut -f1 || true)"
    echo "   FEHLT   $vol (${BELEGT:-?}) — weder in BACKUP_VOLUMES noch als Ausnahme begründet"
    FEHLER=1
  fi
done

if [ "$FEHLER" -ne 0 ]; then
  echo "Backup-Umfang unvollständig: scripts/backup-scope.sh ergänzen (sichern ODER mit Begründung ausnehmen)."
  exit 1
fi
echo "Backup-Umfang vollständig."
