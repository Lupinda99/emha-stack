#!/bin/bash
# Produktiv auf den Stand bringen, der auf Staging geprüft wurde (Kap. 157: erst Staging, dann
# Produktion). Baut nur die Dienste neu, deren Verzeichnis sich geändert hat.
# Aufruf: /opt/stack/scripts/promote.sh   (holt origin/main per fast-forward)
set -euo pipefail
cd "$(dirname "$0")/.."

BEFORE="$(git rev-parse HEAD)"
git pull -q --ff-only origin main
AFTER="$(git rev-parse HEAD)"
if [ "$BEFORE" = "$AFTER" ]; then echo "Produktiv ist bereits auf $(git log --oneline -1)"; exit 0; fi

CHANGED="$(git diff --name-only "$BEFORE" "$AFTER" | cut -d/ -f1 | sort -u)"
echo "Geändert: $(echo "$CHANGED" | tr '\n' ' ')"
SERVICES=""
for app in $CHANGED; do
  [ -f "$app/Dockerfile" ] && SERVICES="$SERVICES $app"
done
if [ -n "$SERVICES" ]; then
  docker compose build -q $SERVICES
  docker compose up -d $SERVICES
fi
grep -q '^caddy/' <<<"$CHANGED" && docker compose restart caddy
grep -q '^docker-compose.yml$' <<<"$CHANGED" && docker compose up -d --remove-orphans
sleep 8
docker compose ps --format '{{.Name}} {{.Status}}' | grep -v healthy || echo "alle Dienste gesund"
echo "Produktiv auf $(git log --oneline -1)"
