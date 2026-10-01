#!/usr/bin/env bash
# Rotationsprotokoll (Paket secret-hygiene, 2026-10-01): je Rotation eine Zeile „<datum> <name>" in
# /opt/stack/secrets-rotation/rotation.log (neben der .env, nicht im Repo). settings zeigt daraus unter
# Einstellungen → System, wann jeder Schlüssel zuletzt rotiert wurde und welcher fällig ist —
# ohne die .env zu lesen. Die Datei enthält nur Namen und Daten, nie Werte.
#
#   scripts/secrets/rotation-log.sh [--env <.env>] [--date JJJJ-MM-TT] NAME…   Rotation vermerken
#   scripts/secrets/rotation-log.sh --init [--env <.env>]                      Grundstand anlegen
#
# --init vermerkt jedes Geheimnis des Manifests, das in der .env einen Wert hat und noch keinen
# Eintrag besitzt, als „<heute> NAME erfasst" (Alter ab heute; einmal nach der Einführung aufrufen,
# install.sh tut es bei neuen Installationen). Ein zweiter Lauf ändert nichts.
# Die Rotationsskripte (rotate-secret.sh, add-customers-secrets.sh, add-service-keys.sh,
# rotate-meshcentral-admin.sh) rufen das selbst auf. Nach einer Rotation von Hand (Schritte laut
# docs/betrieb/secrets.md) diesen Aufruf mit dem Namen nachholen.
# SECRETS_ROTATION_LOG=<datei> lenkt das Protokoll um.
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/secrets/lib.sh
source "$SELF_DIR/lib.sh"

ENV_FILE="$SELF_DIR/../../.env"
DATE="$(date -u +%Y-%m-%d)"
INIT=0
NAMES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_FILE="${2:?--env braucht einen Pfad}"; shift 2 ;;
    --date) DATE="${2:?--date braucht JJJJ-MM-TT}"; shift 2 ;;
    --init) INIT=1; shift ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unbekannte Option $1" >&2; exit 2 ;;
    *) NAMES+=("$1"); shift ;;
  esac
done

if ! [[ "$DATE" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$ ]]; then
  echo "Datum „$DATE“ ist nicht JJJJ-MM-TT." >&2
  exit 2
fi
LOG="$(secrets_rotation_log "$ENV_FILE")"

if [ "$INIT" = "1" ]; then
  [ -f "$ENV_FILE" ] || { echo "Keine $ENV_FILE gefunden." >&2; exit 1; }
  while IFS= read -r name; do
    # Nur der Name zählt: hat die Zeile einen Wert? Der Wert selbst wird nicht gelesen.
    grep -qE "^${name}=.+" "$ENV_FILE" || continue
    [ -f "$LOG" ] && grep -qE "^[0-9-]+ ${name}( |$)" "$LOG" && continue
    NAMES+=("$name")
  done < <(secrets_manifest_names)
  if [ ${#NAMES[@]} -eq 0 ]; then echo "nichts zu tun — jedes gesetzte Geheimnis hat schon einen Eintrag."; exit 0; fi
fi

[ ${#NAMES[@]} -gt 0 ] || { echo "Aufruf: rotation-log.sh [--env <.env>] [--date JJJJ-MM-TT] NAME… | --init" >&2; exit 2; }
for name in "${NAMES[@]}"; do
  [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] && secrets_manifest_has "$name" || {
    echo "„$name“ ist kein Geheimnis laut scripts/secrets/manifest.json." >&2
    exit 2
  }
done

mkdir -p "$(dirname "$LOG")"
chmod 755 "$(dirname "$LOG")" 2>/dev/null || true
suffix=""
[ "$INIT" = "1" ] && suffix=" erfasst"
for name in "${NAMES[@]}"; do printf '%s %s%s\n' "$DATE" "$name" "$suffix" >> "$LOG"; done
chmod 644 "$LOG" 2>/dev/null || true
echo "vermerkt (${DATE}${suffix}): ${NAMES[*]}"
