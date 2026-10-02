#!/bin/bash
# Produktiv auf den Stand bringen, der auf dem Dev-Server emha01 geprüft wurde (Kap. 157: erst
# Staging, dann Produktion; docs/betrieb/staging.md). Baut nur die Dienste neu, deren Verzeichnis
# sich geändert hat.
# Aufruf: /opt/stack/scripts/promote.sh   (holt origin/main per fast-forward)
#
# Die Umschaltlogik steht seit dem Installer-Umbau (2026-09-18) als stack_aktualisieren in
# scripts/install/lib.sh und wird von update.sh (Kundeninstallation) genauso benutzt — eine
# Definition, zwei Aufrufer. Dabei sind zwei Fehler dieser Datei mitgegangen: 'caddy/' passte nie
# auf die per `cut -d/ -f1` gekürzten Namen (Caddy wurde also nie neu gestartet), und eine
# Änderung an sites/ hätte `docker compose build sites` versucht — der Dienst heißt sites-gateway.
set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck source=scripts/install/lib.sh
source scripts/install/lib.sh

BEFORE="$(git rev-parse HEAD)"
git pull -q --ff-only origin main
AFTER="$(git rev-parse HEAD)"
if [ "$BEFORE" = "$AFTER" ]; then echo "Produktiv ist bereits auf $(git log --oneline -1)"; exit 0; fi

# PG_PASS wird für die Statusabfrage der Blueprints gebraucht (nur wenn authentik/ sich änderte).
set -a
# shellcheck disable=SC1091
source .env
set +a

stack_aktualisieren "$BEFORE" "$AFTER"

sleep 8
docker compose ps --format '{{.Name}} {{.Status}}' | grep -v healthy || echo "alle Dienste gesund"
echo "Produktiv auf $(git log --oneline -1)"
