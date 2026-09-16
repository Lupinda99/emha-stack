#!/bin/bash
# Alles, was vor einem Push grün sein muss (Masterplan Kap. 151: "bestehende Tests grün",
# "Docker Build erfolgreich"). Läuft identisch als pre-push-Hook, in einer späteren CI und vor
# jedem Staging-Deploy — eine Definition, mehrere Aufrufer.
#
# Aufruf: scripts/ci.sh            (prüft gegen HEAD~1: nur geänderte Apps werden gebaut)
#         CI_BASE=<ref> scripts/ci.sh   (anderer Vergleichspunkt)
#         CI_BUILD_ALL=1 scripts/ci.sh  (alle Apps bauen)
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== doku: node --test =="
docker run --rm -v "$PWD/doku:/app:ro" -w /app node:20-alpine node --test

echo "== go: node --test (falls vorhanden) =="
# Die Abhängigkeiten von go liegen nur im Image (npm ci im Dockerfile), nicht auf dem Host —
# deshalb laufen die Tests im frisch gebauten Image, nur das Testverzeichnis wird eingehängt.
if [ -d go/test/unit ]; then
  docker build -q -t stack-go go >/dev/null
  docker run --rm -v "$PWD/go/test:/app/test:ro" -w /app stack-go node --test test/unit/
fi

echo "== doku: API-Tests gegen Wegwerf-Datenbank (TEST_DB=1) =="
# Braucht den Superuser (legt eine Datenbank an) und das doku-Image (npm ci steckt dort).
# Das Passwort kommt aus .env, wird nur in-process gelesen und nie ausgegeben.
set -a; source .env; set +a
docker build -q -t stack-doku doku >/dev/null
docker run --rm --network stack_internal -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD="$PG_PASS" \
  -v "$PWD/doku/agent-api.test.js:/app/agent-api.test.js:ro" -v "$PWD/doku/test-db.js:/app/test-db.js:ro" \
  -w /app stack-doku node --test agent-api.test.js

echo "== Docker-Builds =="
# Nur die Apps, die sich seit CI_BASE geändert haben — ein voller Build aller 14 Dienste dauert
# Minuten und sagt bei einer Doku-Änderung nichts aus. CI_BUILD_ALL=1 erzwingt alle.
CHANGED="$(git diff --name-only "${CI_BASE:-HEAD~1}" HEAD 2>/dev/null | cut -d/ -f1 | sort -u || true)"
for app in doku know go profile status labels share speak lookup convert authbrand dashboard pass; do
  [ -f "$app/Dockerfile" ] || continue
  if [ -z "${CI_BUILD_ALL:-}" ] && [ -n "$CHANGED" ] && ! grep -qx "$app" <<<"$CHANGED"; then continue; fi
  echo "-- build $app"
  docker build -q "$app" >/dev/null
done

echo "== Caddyfile validieren =="
docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1

echo "== Migrationen: keine angewendete Datei geändert (Kap. 150) =="
# Derselbe Check wie runMigrations() in doku/server.js, nur vor dem Push statt beim Containerstart.
# psql über den Unix-Socket im Container (trust), deshalb kein Passwort nötig.
docker compose exec -T postgresql psql -U authentik -d doku -Atc "SELECT version, checksum FROM schema_migrations ORDER BY version" \
 | while IFS='|' read -r v c; do
     [ -n "$v" ] || continue
     [ -f "doku/migrations/$v" ] || { echo "FEHLT im Repo: $v"; exit 1; }
     actual="$(sha256sum "doku/migrations/$v" | cut -d' ' -f1)"
     [ "$actual" = "$c" ] || { echo "GEÄNDERT nach Anwendung: $v (Kap. 150 verletzt)"; exit 1; }
   done

echo "CI grün"
