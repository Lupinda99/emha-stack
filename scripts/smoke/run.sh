#!/bin/bash
# Browser-Smoke gegen SMOKE_DOMAIN (siehe Kopf von smoke.mjs). Baut das Image stack-smoke bei Bedarf
# und reicht nur die SMOKE_*-Variablen durch — Werte nie in argv (docker -e NAME ohne Wert).
# Aufruf: scripts/smoke/run.sh
# Die Zugangsdaten stehen bewusst NICHT in .env (dort gilt das Secret-Manifest): run.sh liest sie aus
# der Umgebung oder aus SMOKE_ENV_FILE (Vorgabe ~/.config/stack-smoke.env, chmod 600, nur auf dem
# Dev-Server). Inhalt: SMOKE_DOMAIN=…, SMOKE_USER=…, SMOKE_PASSWORD=…, SMOKE_TOTP_SECRET=…
set -euo pipefail
cd "$(dirname "$0")"
SMOKE_ENV_FILE="${SMOKE_ENV_FILE:-$HOME/.config/stack-smoke.env}"
if [ -f "$SMOKE_ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$SMOKE_ENV_FILE"
  set +a
fi
if [ -z "${SMOKE_DOMAIN:-}" ] || [ -z "${SMOKE_USER:-}" ] || [ -z "${SMOKE_PASSWORD:-}" ]; then
  echo "Browser-Smoke übersprungen: SMOKE_DOMAIN, SMOKE_USER und SMOKE_PASSWORD nicht gesetzt."
  exit 0
fi
docker build -q -t stack-smoke . >/dev/null
export SMOKE_DOMAIN SMOKE_USER SMOKE_PASSWORD SMOKE_TOTP_SECRET="${SMOKE_TOTP_SECRET:-}" SMOKE_APPS="${SMOKE_APPS:-}" SMOKE_INSECURE_TLS="${SMOKE_INSECURE_TLS:-}"
# --network host: der Dev-Klon ist oft nur im LAN/WireGuard auflösbar, wie für den Host selbst.
exec docker run --rm --network host --ipc host \
  -e SMOKE_DOMAIN -e SMOKE_USER -e SMOKE_PASSWORD -e SMOKE_TOTP_SECRET -e SMOKE_APPS -e SMOKE_INSECURE_TLS \
  stack-smoke
