#!/usr/bin/env bash
# Hängt fehlende Kundenstamm-Geheimnisse je Dienst (CUSTOMERS_SECRET_<APP>, Härtung 2026-09-26,
# customers/lib/caller-auth.js) an die .env an. Idempotent: vorhandene Schlüssel bleiben
# unangetastet. Gibt KEINE Werte aus, nur die Namen der ergänzten Schlüssel.
#
#   scripts/secrets/add-customers-secrets.sh [pfad/zur/.env]     (Standard: .env im Repo-Wurzelverzeichnis)
#
# Danach: customers UND die Aufrufer neu erzeugen, damit alle die neuen Variablen sehen, z. B.
#   docker compose up -d customers doku emergency go know labels lookup runbooks settings share speak status tickets
# Reihenfolge ist egal: solange ein Aufrufer sein Geheimnis noch nicht hat, akzeptiert customers
# für ihn weiter CUSTOMERS_INTERNAL_SECRET; ein Aufrufer mit neuem Geheimnis gegen ein altes
# customers-Image fällt dagegen durch — deshalb customers zuerst oder gleichzeitig ausrollen.
set -euo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE="${1:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Keine $ENV_FILE gefunden." >&2
  exit 1
fi
command -v openssl >/dev/null || { echo "openssl fehlt." >&2; exit 1; }

APPS="DOKU EMERGENCY GO KNOW LABELS LOOKUP RUNBOOKS SETTINGS SHARE SPEAK STATUS TICKETS"
added=""
# Letzte Zeile ohne Zeilenumbruch? Dann erst einen anhängen, sonst klebt der Schlüssel dran.
if [ -s "$ENV_FILE" ] && [ -n "$(tail -c1 "$ENV_FILE")" ]; then printf '\n' >> "$ENV_FILE"; fi
for app in $APPS; do
  var="CUSTOMERS_SECRET_${app}"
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
else
  echo "nichts zu tun — alle CUSTOMERS_SECRET_* vorhanden."
fi
