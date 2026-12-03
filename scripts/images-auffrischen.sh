#!/bin/bash
# Wöchentliche Auffrischung der Images (Härtung 2026-12-02). Ohne sie bekommt ein App-Image die
# Sicherheitsupdates seines Basis-Images (node:24-alpine, Alpine-Pakete) erst, wenn die App ohnehin
# neu gebaut wird — eine selten geänderte App läuft sonst monatelang auf altem Unterbau.
# Cron (install.sh): sonntags 03:35, nach dem Nachtbackup und vor docker-aufraeumen.sh.
# Protokoll /var/log/stack-images.log.
#
# Was passiert:
#   - Fremd-Images mit fest gepinnter Version (caddy, postgres, authentik) werden unter DEMSELBEN
#     Tag neu gezogen. Die Version bleibt, nur ein vom Hersteller neu gebautes Image (gepatchter
#     Unterbau) kommt an. Versionssprünge bleiben Handarbeit in docker-compose.yml.
#   - Alle selbst gebauten Images werden mit frischem Basis-Image neu gebaut (--pull). Der Code ist
#     der ausgerollte Stand des Arbeitsbaums, package-lock.json hält die Abhängigkeiten fest.
#   - `up -d` tauscht nur Container, deren Image sich wirklich geändert hat.
# Scheitert Ziehen oder Bauen, bleibt alles, wie es war (Abbruch vor `up -d`).
set -uo pipefail

STACK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$STACK_DIR" || exit 1
melde() { echo "$(date -Iseconds) $*"; }

melde "== Images auffrischen (Stand $(git rev-parse --short=12 HEAD 2>/dev/null || echo unbekannt))"

if ! docker compose pull -q --ignore-buildable; then
  melde "FEHLER: Ziehen der Fremd-Images gescheitert — nichts geändert"
  exit 1
fi
if ! docker compose build -q --pull --build-arg "BUILD_ID=$(git rev-parse --short=12 HEAD 2>/dev/null || date +%s)" --build-arg "OS_REFRESH=$(date +%G-%V)"; then
  melde "FEHLER: Neubau gescheitert — nichts geändert"
  exit 1
fi

vorher="$(docker compose ps -q | sort | tr '\n' ' ')"
if ! docker compose up -d --remove-orphans >/dev/null 2>&1; then
  melde "FEHLER: docker compose up gescheitert"
  exit 1
fi
nachher="$(docker compose ps -q | sort | tr '\n' ' ')"
if [ "$vorher" = "$nachher" ]; then
  melde "kein Image hat sich geändert — kein Container getauscht"
  exit 0
fi

# Bis zu fünf Minuten auf „healthy" warten, dann den Stand festhalten.
for _ in $(seq 1 30); do
  krank="$(docker compose ps --format '{{.Name}} {{.Status}}' | grep -v healthy || true)"
  [ -z "$krank" ] && break
  sleep 10
done
if [ -n "$krank" ]; then
  melde "WARNUNG: nach dem Tausch nicht gesund:"
  printf '%s\n' "$krank"
  exit 1
fi
melde "Container getauscht, alle Dienste gesund"
