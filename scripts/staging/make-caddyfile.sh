#!/bin/bash
# Erzeugt caddy/Caddyfile.staging aus caddy/Caddyfile: dieselbe Routing-Logik, Hostnamen auf
# *.staging.emha.app, kein TLS (das macht der Produktiv-Caddy davor). Läuft bei jedem Staging-
# Deploy — die Datei wird nie von Hand gepflegt, sonst laufen die beiden Caddyfiles auseinander.
set -euo pipefail
cd "$(dirname "$0")/../.."
SRC=caddy/Caddyfile
DST=caddy/Caddyfile.staging

{
  echo "# ERZEUGT von scripts/staging/make-caddyfile.sh aus caddy/Caddyfile — nicht von Hand ändern."
  sed -E \
    -e 's#^\{$#{\n\tauto_https off#' \
    -e 's#^www\.emha\.app \{#http://www.staging.emha.app {#' \
    -e 's#^([a-z]+)\.emha\.app \{#http://\1.staging.emha.app {#' \
    -e 's#^emha\.app \{#http://staging.emha.app {#' \
    -e 's#redir https://emha\.app\{uri\} 308#redir https://staging.emha.app{uri} 308#' \
    "$SRC"
} > "$DST"

# Sicherheitsnetz: es darf kein produktiver Host mehr als Site-Adresse auftauchen.
if grep -qE '^[a-z]*\.?emha\.app \{' "$DST"; then
  echo "FEHLER: produktiver Host in $DST" >&2; exit 1
fi
echo "$DST erzeugt: $(grep -cE '^http://' "$DST") Hosts"
