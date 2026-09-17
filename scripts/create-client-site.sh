#!/bin/bash
# Legt einen neuen Kunden fuer das sites-gateway-Tool an: Ordner + Registry-Eintrag unter
# /opt/client-sites (oder --staging: /opt/client-sites-staging). Website-Dateien danach per scp
# in den ausgegebenen Ordner legen -- ohne weiteren Caddy-Restart sofort unter
# https://<slug>.sites.emha.app erreichbar (On-Demand-TLS holt das Zertifikat beim ersten Aufruf).
#
# Aufruf: scripts/create-client-site.sh <slug> <label> [--password <pw>] [--staging]
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <slug> <label> [--password <pw>] [--staging]" >&2
  exit 1
fi
SLUG="$1"; LABEL="$2"; shift 2

DATA_DIR=/opt/client-sites
EXTRA=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --password) EXTRA+=(--password "$2"); shift 2 ;;
    --staging) DATA_DIR=/opt/client-sites-staging; shift ;;
    *) echo "Unbekannte Option: $1" >&2; exit 1 ;;
  esac
done

mkdir -p "$DATA_DIR"
docker run --rm \
  -v "$PWD/sites:/app:ro" \
  -v "$DATA_DIR:/data/sites" \
  -e DATA_DIR=/data/sites \
  -w /app \
  node:20-alpine node scripts/create-client.js "$SLUG" "$LABEL" "${EXTRA[@]}"

echo "Ordner: $DATA_DIR/$SLUG"
echo "Website-Dateien jetzt dort ablegen, z.B.:"
echo "  scp -r ./website/* root@<host>:$DATA_DIR/$SLUG/"
