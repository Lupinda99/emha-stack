#!/usr/bin/env bash
# Hängt fehlende Kundenstamm-Geheimnisse an die .env an (Härtung 2026-09-26):
#   CUSTOMERS_SECRET_<APP>  je aufrufendem Dienst (customers/lib/caller-auth.js)
#   CUSTOMERS_UI_SECRET     Oberfläche von customers, kennen nur Caddy und customers
# Idempotent: vorhandene Schlüssel bleiben unangetastet. Gibt KEINE Werte aus, nur Namen.
# Neu ergänzte Schlüssel landen im Rotationsprotokoll (scripts/secrets/rotation-log.sh).
#
#   scripts/secrets/add-customers-secrets.sh [pfad/zur/.env]     (Standard: .env im Repo-Wurzelverzeichnis)
#
# Danach ALLE betroffenen Dienste in EINEM Aufruf neu erzeugen (Caddy braucht bei geänderter
# Umgebung einen neuen Container, kein reload):
#   docker compose up -d caddy customers doku emergency go know labels lookup pass runbooks settings share speak status tickets
# Werden sie einzeln erzeugt, scheitert dazwischen alles, was schon das neue Geheimnis schickt,
# an einem customers, der es noch nicht kennt (401/403) — bzw. die customers-Oberfläche, wenn
# customers vor Caddy neu startet. Der Code muss vorher überall ausgerollt sein.
set -euo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE="${1:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Keine $ENV_FILE gefunden." >&2
  exit 1
fi
command -v openssl >/dev/null || { echo "openssl fehlt." >&2; exit 1; }

APPS="DOKU EMERGENCY GO KNOW LABELS LOOKUP PASS RUNBOOKS SETTINGS SHARE SPEAK STATUS TICKETS"
VARS="CUSTOMERS_UI_SECRET"
for app in $APPS; do VARS="$VARS CUSTOMERS_SECRET_${app}"; done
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
