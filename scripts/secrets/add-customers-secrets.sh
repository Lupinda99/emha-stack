#!/usr/bin/env bash
# Hängt ein fehlendes CUSTOMERS_UI_SECRET an die .env an (App-Sperre der customers-Oberfläche,
# kennen nur Caddy und customers; Härtung 2026-09-26). Die früheren CUSTOMERS_SECRET_<APP> gibt es
# seit Paket vf-w3b-auth (2026-11-19) nicht mehr — Dienstaufrufe laufen nur per Token.
# Idempotent: vorhandene Schlüssel bleiben unangetastet. Gibt KEINE Werte aus, nur Namen.
# Neu ergänzte Schlüssel landen im Rotationsprotokoll (scripts/secrets/rotation-log.sh).
#
#   scripts/secrets/add-customers-secrets.sh [pfad/zur/.env]     (Standard: .env im Repo-Wurzelverzeichnis)
#
# Danach ALLE betroffenen Dienste in EINEM Aufruf neu erzeugen (Caddy braucht bei geänderter
# Umgebung einen neuen Container, kein reload):
#   docker compose up -d caddy customers
# Sonst scheitert die customers-Oberfläche, wenn customers vor Caddy neu startet. Der Code muss vorher überall ausgerollt sein.
set -euo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE="${1:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Keine $ENV_FILE gefunden." >&2
  exit 1
fi
command -v openssl >/dev/null || { echo "openssl fehlt." >&2; exit 1; }

VARS="CUSTOMERS_UI_SECRET"
added=""
# Letzte Zeile ohne Zeilenumbruch? Dann erst einen anhängen, sonst klebt der Schlüssel dran.
if [ -s "$ENV_FILE" ] && [ -n "$(tail -c1 "$ENV_FILE")" ]; then printf '\n' >> "$ENV_FILE"; fi
for var in $VARS; do
  if ! grep -q "^${var}=." "$ENV_FILE"; then
    if grep -q "^${var}=$" "$ENV_FILE"; then
      # Leerer Platzhalter aus .env.example: in place füllen statt doppelt anzuhängen.
      sed -i "s/^${var}=\$/${var}=$(openssl rand -hex 32)/" "$ENV_FILE"
    else
      printf '%s=%s\n' "$var" "$(openssl rand -hex 32)" >> "$ENV_FILE"
    fi
    added="$added $var"
  fi
done

if [ -n "$added" ]; then
  echo "ergänzt:$added"
  # Rotationsprotokoll (Paket secret-hygiene): Alter der neuen Geheimnisse beginnt heute.
  # shellcheck disable=SC2086
  scripts/secrets/rotation-log.sh --env "$ENV_FILE" $added >/dev/null \
    || echo "Hinweis: Rotationsprotokoll nicht geschrieben (scripts/secrets/rotation-log.sh)." >&2
else
  echo "nichts zu tun — alle Kundenstamm-Geheimnisse vorhanden."
fi
