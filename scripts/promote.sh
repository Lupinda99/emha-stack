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

# Browser-Netz (scripts/e2e, docs/betrieb/browser-netz.md): prüft nach dem Umschalten Anmeldung und
# Kernwege im Browser. Nur Meldung — der Exitcode von promote.sh ändert sich dadurch nie. Läuft nur,
# wenn es eingerichtet ist (Node, installierte Abhängigkeiten, Zugangsdatei), sonst ein Hinweis.
if command -v node >/dev/null 2>&1 && [ -d scripts/e2e/node_modules/playwright ] && [ -f "${E2E_ENV_FILE:-$HOME/.config/stack-e2e.env}" ]; then
  echo "== Browser-Netz =="
  # timeout, damit ein hängender Browser promote nicht aufhält (ein Lauf der Suite dauert rund 3 Minuten).
  (cd scripts/e2e && timeout 900 node run.mjs) || echo "Browser-Netz: ROT oder abgebrochen (Befund oben, Screenshots in scripts/e2e/out/) — promote selbst ist durch."
else
  echo "Browser-Netz nicht eingerichtet (docs/betrieb/browser-netz.md)."
fi
