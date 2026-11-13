#!/bin/bash
# Wöchentliches Aufräumen von Docker (Sicherheits-Grundcheck 2026-11-13, Befund 5: ≈ 113 GB
# Build-Cache, 7 alte Authentik-Images). Cron (install.sh): sonntags 05:00, Protokoll
# /var/log/stack-docker-prune.log.
#
# Entfernt nur, was sich jederzeit neu bauen oder ziehen lässt:
#   - Build-Cache älter als 7 Tage
#   - Images ohne laufenden oder gestoppten Container, älter als 14 Tage
# Volumes bleiben bewusst unangetastet (können Daten enthalten — nur von Hand nach Sichtung).
set -uo pipefail

echo "== $(date -u +%FT%TZ) Docker aufräumen"
docker builder prune -af --filter until=168h | tail -1
docker image prune -af --filter until=336h | tail -1
df -h / | tail -1
