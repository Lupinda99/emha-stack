#!/bin/bash
# Staging auf den Stand von origin/main bringen (Kap. 157): holen, CI, Caddyfile erzeugen, bauen.
# Aufruf: /opt/stack-staging/scripts/staging/deploy.sh [ref]   (Standard: origin/main)
set -euo pipefail
cd "$(dirname "$0")/../.."
REF="${1:-origin/main}"

git fetch -q origin
git checkout -q --detach "$REF"
echo "Staging auf $(git log --oneline -1)"

scripts/staging/make-caddyfile.sh
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --build --remove-orphans
sleep 10
docker compose -f docker-compose.yml -f docker-compose.staging.yml ps --format '{{.Name}} {{.Status}}' | grep -v healthy || true
echo "Staging läuft: https://${DOMAIN:-staging.emha.app}"
