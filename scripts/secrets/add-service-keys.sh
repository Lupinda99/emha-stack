#!/usr/bin/env bash
# Dienstschlüssel für die Dienst-zu-Dienst-Tokens (Paket service-auth, 2026-10-01) in die .env:
#   SERVICE_KEY_<APP>   Ed25519, base64 PKCS8-DER, je App mit Internal-Auth-Routen oder Aufrufen
#   SERVICE_PUBKEYS     app:<base64 SPKI-DER>,… — wird aus den privaten Schlüsseln neu gebaut
# Idempotent: vorhandene Schlüssel bleiben. Gibt KEINE Schlüssel aus, nur Namen.
# Die Arbeit macht scripts/secrets/service-keys.js (node:crypto generateKeyPairSync("ed25519")),
# mit node vom Host oder, falls es keins gibt, im Container node:24-alpine (ohne Netz).
#
#   scripts/secrets/add-service-keys.sh [pfad/zur/.env]                      fehlende ergänzen
#   scripts/secrets/add-service-keys.sh [pfad/zur/.env] --rotate|--promote|--retire <app>
#
# Danach ALLE Dienste in EINEM Aufruf neu erzeugen (jeder braucht SERVICE_PUBKEYS):
#   docker compose up -d
# Ablauf, strict schalten und Rotation: docs/betrieb/service-auth.md.
set -euo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE=".env"
if [ $# -gt 0 ] && [ "${1#--}" = "$1" ]; then ENV_FILE="$1"; shift; fi

if [ ! -f "$ENV_FILE" ]; then
  echo "Keine $ENV_FILE gefunden." >&2
  exit 1
fi

if command -v node >/dev/null 2>&1; then
  exec node scripts/secrets/service-keys.js "$ENV_FILE" "$@"
fi
command -v docker >/dev/null || { echo "Weder node noch docker gefunden." >&2; exit 1; }
env_dir="$(cd "$(dirname "$ENV_FILE")" && pwd)"
env_base="$(basename "$ENV_FILE")"
exec docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$PWD/scripts/secrets:/skript:ro" -v "$env_dir:/env" \
  node:24-alpine node /skript/service-keys.js "/env/$env_base" "$@"
