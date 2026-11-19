#!/bin/bash
# Startet eine Entwicklungsinstanz von doku auf dem Dev-Server emha01 aus dem lokalen Arbeitsbaum —
# gegen eine WEGWERF-KOPIE der dortigen doku-Datenbank (doku_dev, TEMPLATE doku; emha01 ist ein
# 1:1-Klon von Prod, docs/betrieb/staging.md) und mit
# dem lokalen Entwicklungs-Proxy (scripts/dev/dev-proxy.js) statt Caddy/Authentik davor.
# Lokal gibt es weder Postgres noch Docker, deshalb läuft alles auf emha01; erreichbar wird es
# über einen SSH-Tunnel (siehe unten) unter http://localhost:8099.
#
# Aufruf:  scripts/dev/doku-dev-up.sh            (Arbeitsbaum kopieren, Image bauen, neu starten)
#          scripts/dev/doku-dev-up.sh --fresh    (zusätzlich doku_dev aus der Vorlage neu kopieren)
#          scripts/dev/doku-dev-up.sh --down     (Container stoppen, doku_dev löschen)
#
# Danach einmal (bleibt im Hintergrund):
#          ssh -i ~/.ssh/emha_ed25519 -N -L 8099:127.0.0.1:8099 root@emha01 &   (Host-Alias, staging.md)
#
# Geheimnisse (DOKU_ENCRYPTION_KEY, Postgres-Passwort) liest emha01 in-process aus seiner
# /opt/stack/.env; sie tauchen weder hier noch in argv oder Ausgaben auf. Der
# Verschlüsselungsschlüssel muss der des Klons sein, weil doku_dev dessen Chiffrate enthält.
# Der Produktiv-VPS wird nie berührt.
set -euo pipefail
cd "$(dirname "$0")/../.."

HOST="${DOKU_DEV_HOST:-root@emha01}"
KEY="${DOKU_DEV_KEY:-$HOME/.ssh/emha_ed25519}"
BRANCH="$(git branch --show-current | tr '/' '-')"
REMOTE_DIR="/opt/work/doku-dev/${BRANCH:-detached}"
MODE="${1:-}"

if [ "$MODE" = "--down" ]; then
  ssh -i "$KEY" -o BatchMode=yes "$HOST" "docker rm -f doku-dev doku-dev-proxy >/dev/null 2>&1 || true; docker exec stack-postgresql-1 psql -U authentik -d postgres -c 'DROP DATABASE IF EXISTS doku_dev' >/dev/null && echo 'doku-dev gestoppt, doku_dev gelöscht'"
  exit 0
fi

FILES="$( (git ls-files doku packages shared scripts/dev; git ls-files --others --exclude-standard doku packages shared scripts/dev) | sort -u )"
echo "== Arbeitsbaum (doku, packages, shared, scripts/dev) nach $HOST:$REMOTE_DIR kopieren =="
# shellcheck disable=SC2086
tar czf - $FILES | ssh -i "$KEY" -o BatchMode=yes "$HOST" "mkdir -p '$REMOTE_DIR' && cd '$REMOTE_DIR' && rm -rf doku packages shared scripts && tar xzf - && find doku packages shared scripts -type f \( -name '*.js' -o -name '*.sql' -o -name '*.sh' -o -name '*.css' -o -name '*.html' \) -print0 | xargs -0 -r sed -i 's/\r\$//'"

FRESH_SQL=""
if [ "$MODE" = "--fresh" ]; then
  FRESH_SQL="docker rm -f doku-dev >/dev/null 2>&1 || true; docker exec stack-postgresql-1 psql -U authentik -d postgres -c 'DROP DATABASE IF EXISTS doku_dev' >/dev/null;"
fi

echo "== Image bauen, doku_dev bereitstellen, Container starten =="
ssh -i "$KEY" -o BatchMode=yes "$HOST" "set -e; cd '$REMOTE_DIR'
docker build -q -t stack-doku-dev --build-context core=packages/stack-core doku >/dev/null
$FRESH_SQL
if ! docker exec stack-postgresql-1 psql -U authentik -d postgres -Atc \"SELECT 1 FROM pg_database WHERE datname='doku_dev'\" | grep -q 1; then
  docker exec stack-postgresql-1 psql -U authentik -d postgres -c 'CREATE DATABASE doku_dev TEMPLATE doku' >/dev/null
  echo 'doku_dev aus Vorlage doku angelegt'
fi
set -a; source /opt/stack/.env; set +a
docker rm -f doku-dev doku-dev-proxy >/dev/null 2>&1 || true
# stack_db (vor der Netz-Segmentierung stack_internal, docs/betrieb/netze.md) ist ein internes
# Netz — dort lässt Docker keine Port-Freigabe zu. Deshalb wird der Container erst im Standardnetz
# mit Freigabe angelegt, dann zusätzlich ans interne Netz gehängt (für postgresql) und erst danach
# gestartet.
PGPASSWORD=\"\$PG_PASS\" docker create --name doku-dev --network bridge \
  -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD -e PGDATABASE=doku_dev \
  -e DOKU_ENCRYPTION_KEY -e INTERNAL_SECRET=dev-secret -e PUBLIC_BASE_URL=http://localhost:8099 \
  -e DOMAIN=localhost -e BRAND_NAME -e BRAND_WORDMARK -e BRAND_TAGLINE \
  -p 127.0.0.1:3998:3000 stack-doku-dev >/dev/null
DB_NETZ=stack_db
docker network inspect \$DB_NETZ >/dev/null 2>&1 || DB_NETZ=stack_internal
docker network connect \$DB_NETZ doku-dev
docker start doku-dev >/dev/null
docker run -d --name doku-dev-proxy --network host -v '$REMOTE_DIR':/w:ro -w /w \
  -e INTERNAL_SECRET=dev-secret -e DOMAIN=localhost -e BRAND_NAME -e BRAND_WORDMARK -e BRAND_TAGLINE \
  node:24-alpine node scripts/dev/dev-proxy.js --app doku --upstream 3998 --port 8099 >/dev/null
sleep 4
docker logs --tail 5 doku-dev 2>&1 | grep -iv 'password\|secret' || true
curl -s -o /dev/null -w 'dev-proxy: HTTP %{http_code}\n' http://127.0.0.1:8099/api/me"
echo "Fertig. Tunnel: ssh -i $KEY -N -L 8099:127.0.0.1:8099 $HOST &   →  http://localhost:8099"
