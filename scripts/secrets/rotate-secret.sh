#!/usr/bin/env bash
# Rotiert einfache App-Geheimnisse (Paket secret-hygiene, 2026-10-01): neuer Zufallswert in der .env,
# Eintrag im Rotationsprotokoll, danach ALLE Dienste, die den Schlüssel sehen (laut
# scripts/secrets/manifest.json, also auch Caddy), in EINEM docker compose up -d neu erzeugen.
# Erlaubt nur für Geheimnisse, deren Rotationsweg im Manifest dieses Skript ist — nie für
# Schlüssel mit Datenbezug (DOKU_/SETTINGS_ENCRYPTION_KEY, TICKETS_MAILBOX_/WEBHOOK_KEY),
# Datenbank-Passwörter, Dienstschlüssel (add-service-keys.sh) oder Anbieter-Schlüssel.
# Gibt KEINE Werte aus, nur Namen.
#
#   scripts/secrets/rotate-secret.sh [--env <.env>] [--dry-run] [--no-restart] NAME…
#
# Vorher: scripts/backup.sh (sichert die .env). Zwischen Tausch und Neuerzeugung scheitern Aufrufe
# mit dem alten Wert kurz (401/403) — mehrere Namen deshalb in einem Aufruf rotieren.
# Ablauf und Liste: docs/betrieb/secrets.md.
set -euo pipefail

cd "$(dirname "$0")/../.."
# shellcheck source=scripts/secrets/lib.sh
source scripts/secrets/lib.sh

ENV_FILE=".env"
PASS_ARGS=()
RESTART=1
NAMES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_FILE="${2:?--env braucht einen Pfad}"; shift 2 ;;
    --dry-run) PASS_ARGS+=("--dry-run"); RESTART=0; shift ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unbekannte Option $1" >&2; exit 2 ;;
    *) NAMES+=("$1"); shift ;;
  esac
done
[ ${#NAMES[@]} -gt 0 ] || { echo "Aufruf: rotate-secret.sh [--env <.env>] [--dry-run] [--no-restart] NAME…" >&2; exit 2; }
[ -f "$ENV_FILE" ] || { echo "Keine $ENV_FILE gefunden." >&2; exit 1; }

if command -v node >/dev/null 2>&1; then
  out="$(node scripts/secrets/rotate-secret.js "$ENV_FILE" "${PASS_ARGS[@]}" "${NAMES[@]}")"
else
  command -v docker >/dev/null || { echo "Weder node noch docker gefunden." >&2; exit 1; }
  env_dir="$(cd "$(dirname "$ENV_FILE")" && pwd)"
  out="$(docker run --rm --network none --user "$(id -u):$(id -g)" \
    -v "$PWD/scripts/secrets:/skript:ro" -v "$env_dir:/env" \
    node:24-alpine node /skript/rotate-secret.js "/env/$(basename "$ENV_FILE")" "${PASS_ARGS[@]}" "${NAMES[@]}")"
fi
printf '%s\n' "$out" | grep -v '^dienste: '
[ ${#PASS_ARGS[@]} -eq 0 ] || exit 0

scripts/secrets/rotation-log.sh --env "$ENV_FILE" "${NAMES[@]}" >/dev/null \
  || echo "Hinweis: Rotationsprotokoll nicht geschrieben (scripts/secrets/rotation-log.sh)." >&2

read -r -a SERVICES <<<"$(printf '%s\n' "$out" | sed -n 's/^dienste: //p')"
if [ "$RESTART" = "0" ]; then
  echo "Jetzt neu erzeugen (alle in EINEM Aufruf): docker compose up -d ${SERVICES[*]}"
  exit 0
fi
echo "== docker compose up -d ${SERVICES[*]}"
stack_compose up -d "${SERVICES[@]}"
echo "Fertig. Prüfen: docker compose ps ${SERVICES[*]} und die Logs der Dienste."
