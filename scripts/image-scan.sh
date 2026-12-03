#!/bin/bash
# Wöchentliche Schwachstellen-Prüfung aller laufenden Images (Härtung 2026-12-03).
# Cron (install.sh): sonntags 04:20, nach images-auffrischen.sh. Protokoll /var/log/stack-image-scan.log.
#
# Was passiert:
#   - Aus jedem laufenden Container des Stacks werden Betriebssystem-Kennung, Paketliste (apk oder
#     dpkg) und package-lock.json gelesen — je Image einmal, nur lesend.
#   - scripts/image-scan.js fragt damit die öffentliche Datenbank OSV (osv.dev), für welche Pakete
#     es eine korrigierte Version gibt. Es läuft in einem Wegwerf-Container aus dem eigenen
#     Basis-Image (ohne Rechte, Dateisystem nur lesbar); nach außen gehen nur Paketnamen und
#     Versionen. Kein fremder Scanner auf dem Server.
#   - Das Ergebnis geht an den gesperrten status-Monitor „Image-Prüfung“: grün, solange keine
#     Korrektur länger als 14 Tage offen ist (IMAGE_SCAN_FRIST_TAGE; Hersteller-Images ohne eigenes
#     Dockerfile 45 Tage, IMAGE_SCAN_FRIST_FREMD_TAGE), sonst gestört. Bleibt die Meldung aus, wird
#     der Monitor nach 7 + 1 Tagen „überfällig“.
# Handlauf jederzeit möglich (ändert nichts außer Merkzettel und Monitor-Signal):
#   /opt/stack/scripts/image-scan.sh
# Siehe docs/betrieb/backup.md, Abschnitt „Image-Prüfung“.
set -uo pipefail

STACK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$STACK_DIR" || exit 1
STATE_DIR="${IMAGE_SCAN_STATE_DIR:-/var/lib/emha-image-scan}"
RUNNER_IMAGE="${IMAGE_SCAN_RUNNER:-node:24-alpine}"
BACKUP_HEARTBEAT_MONITOR="${IMAGE_SCAN_MONITOR:-Image-Prüfung}"
# shellcheck source=scripts/backup-heartbeat.sh
source "$STACK_DIR/scripts/backup-heartbeat.sh"
melde() { echo "$(date -Iseconds) $*"; }

# Je Image ein Container; aus ihm die vier Abschnitte für image-scan.js.
sammeln() {
  local name image dienst projekt
  docker compose ps -q | xargs -r docker inspect --format '{{.Name}} {{.Config.Image}} {{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.project"}}' | sed 's|^/||' | sort -u -k2,2 |
    while read -r name image dienst projekt; do
      [ -n "$name" ] && [ -n "$image" ] || continue
      # Selbst gebaut → kurze Frist; Hersteller-Images bekommen die lange. Selbst gebaut heißt:
      # Compose hat das Image nach Projekt und Dienst benannt (kein image: im Dienst), oder der
      # Dienst hat ein eigenes Dockerfile (remote: image: + build:).
      if [ "$image" = "$projekt-$dienst" ] || { [ -n "$dienst" ] && [ -f "$STACK_DIR/$dienst/Dockerfile" ]; }; then echo "@@ eigen $image"; fi
      echo "@@ osrelease $image"
      docker exec "$name" cat /etc/os-release 2>/dev/null </dev/null
      echo
      echo "@@ apk $image"
      docker exec "$name" cat /lib/apk/db/installed 2>/dev/null </dev/null
      echo
      echo "@@ dpkg $image"
      # shellcheck disable=SC2016
      docker exec "$name" dpkg-query -W -f '${source:Package}\t${source:Version}\n' 2>/dev/null </dev/null
      echo
      echo "@@ npm $image"
      docker exec "$name" cat package-lock.json 2>/dev/null </dev/null
      echo
    done
}

melde "== Image-Prüfung (Stand $(git rev-parse --short=12 HEAD 2>/dev/null || echo unbekannt))"
mkdir -p "$STATE_DIR" && chown 1000:1000 "$STATE_DIR" && chmod 700 "$STATE_DIR"

ausgabe="$(sammeln | docker run --rm -i --cap-drop ALL --security-opt no-new-privileges --read-only \
  --pids-limit 64 --memory 512m --user 1000:1000 \
  -v "$STACK_DIR/scripts/image-scan.js:/scan.js:ro" -v "$STATE_DIR:/state" \
  -e IMAGE_SCAN_STATE=/state/state.json -e "IMAGE_SCAN_FRIST_TAGE=${IMAGE_SCAN_FRIST_TAGE:-14}" \
  -e "IMAGE_SCAN_FRIST_FREMD_TAGE=${IMAGE_SCAN_FRIST_FREMD_TAGE:-45}" \
  "$RUNNER_IMAGE" node /scan.js 2>&1)"
rc=$?
printf '%s\n' "$ausgabe"
ergebnis="$(printf '%s\n' "$ausgabe" | grep '^ERGEBNIS ' | tail -n 1 | cut -c10-200)"

case "$rc" in
  0) status_heartbeat ok "${ergebnis:-ohne Befund}" ;;
  1) status_heartbeat fail "${ergebnis:-Korrekturen über der Frist}, siehe /var/log/stack-image-scan.log" ;;
  *) status_heartbeat fail "${ergebnis:-Image-Prüfung gescheitert (Exit $rc)}, siehe /var/log/stack-image-scan.log" ;;
esac
exit "$rc"
