#!/usr/bin/env bash
# Neues Kennwort für das MeshCentral-Dienstkonto emha (Site-Admin; Paket secret-hygiene, 2026-10-01).
#
# Seit dem Paket remote-sicher (2026-09-26) braucht kein Dienst das Kennwort: meshctrl und doku melden
# sich mit REMOTE_LOGIN_KEY an. Ein altes Kennwort aus früheren Installationen gilt in MeshCentral
# aber weiter, bis es geändert wird — dieses Skript verwirft es:
#   1. erzeugt ein neues Zufallskennwort (32 Zeichen, nie ausgegeben, nie in einer Befehlszeile:
#      es geht nur als Umgebungsvariable an docker),
#   2. hält remote kurz an und setzt es mit `meshcentral --resetaccount emha --pass` im Container
#      (die Agenten verbinden sich danach von selbst neu),
#   3. startet remote und prüft per meshctrl: Anmeldung mit dem Login-Schlüssel (der Weg von doku)
#      und mit dem neuen Kennwort,
#   4. ersetzt den Wert von REMOTE_ADMIN_PASS in der .env, falls die Zeile existiert (nie anzeigen;
#      ohne Zeile bleibt das Kennwort ungespeichert, ein Formular-Login als emha ist dann nicht vorgesehen),
#   5. vermerkt die Rotation im Rotationsprotokoll.
# doku braucht keinen Neustart: es öffnet den Steuerkanal je Vorgang neu und nutzt das Kennwort nicht.
#
#   scripts/secrets/rotate-meshcentral-admin.sh [--env <.env>] [--wait <sekunden>]
set -euo pipefail

cd "$(dirname "$0")/../.."
# shellcheck source=scripts/secrets/lib.sh
source scripts/secrets/lib.sh

ENV_FILE=".env"
WAIT=180
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_FILE="${2:?--env braucht einen Pfad}"; shift 2 ;;
    --wait) WAIT="${2:?--wait braucht Sekunden}"; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unbekannte Option $1" >&2; exit 2 ;;
  esac
done
[ -f "$ENV_FILE" ] || { echo "Keine $ENV_FILE gefunden." >&2; exit 1; }
command -v docker >/dev/null || { echo "docker fehlt." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl fehlt." >&2; exit 1; }

# Login-Schlüssel für die Prüfung (Wert bleibt in der Variablen, wird nicht ausgegeben).
K="$(sed -n 's/^REMOTE_LOGIN_KEY=//p' "$ENV_FILE" | head -n1 | tr -d '"'"'"'\r')"
if ! [[ "$K" =~ ^[0-9a-fA-F]{160}$ ]]; then
  echo "REMOTE_LOGIN_KEY fehlt oder ist ungültig (160 Hex-Zeichen) — erst scripts/remote-setup.sh." >&2
  exit 1
fi
P="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-32)"
[ "${#P}" -eq 32 ] || { echo "Kennwort ließ sich nicht erzeugen." >&2; exit 1; }
export K P

meshctrl_ok() {
  # meshctrl endet auch bei falscher Anmeldung mit 0 — deshalb an der Ausgabe erkennen.
  local out
  out="$(stack_compose exec -T "$@" 2>&1 || true)"
  ! grep -qiE "invalid login|unable to connect|error|denied" <<<"$out"
}
login_key_ok() {
  meshctrl_ok -e K remote sh -c 'cd /opt/meshcentral && node meshcentral/meshctrl.js --url ws://127.0.0.1:4430 --loginuser emha --loginkey "$K" serverinfo'
}
login_pass_ok() {
  meshctrl_ok -e P remote sh -c 'cd /opt/meshcentral && node meshcentral/meshctrl.js --url ws://127.0.0.1:4430 --loginuser emha --loginpass "$P" serverinfo'
}

echo "== remote anhalten (Agenten verbinden sich danach neu)"
stack_compose stop remote >/dev/null
echo "== Kennwort von emha setzen"
stack_compose run --rm --no-deps --entrypoint sh -e P remote -c \
  'cd /opt/meshcentral && node meshcentral/meshcentral --configfile meshcentral-data/config.json --resetaccount emha --pass "$P" >/dev/null 2>&1' \
  || { stack_compose start remote >/dev/null || true; echo "Zurücksetzen fehlgeschlagen — remote wieder gestartet, .env unverändert." >&2; exit 1; }
echo "== remote starten"
stack_compose start remote >/dev/null

echo "== Anmeldung prüfen"
deadline=$(( $(date +%s) + WAIT ))
until login_key_ok; do
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "Anmeldung mit REMOTE_LOGIN_KEY scheitert nach ${WAIT} s — doku kann MeshCentral nicht steuern. .env unverändert; docker compose logs remote prüfen." >&2
    exit 1
  fi
  sleep 3
done
echo "   Login-Schlüssel (Weg von doku): ok"
if ! login_pass_ok; then
  echo "Anmeldung mit dem neuen Kennwort scheitert — .env unverändert, Rotation nicht vermerkt." >&2
  exit 1
fi
echo "   neues Kennwort: ok"

if grep -q '^REMOTE_ADMIN_PASS=' "$ENV_FILE"; then
  # Wert über die Umgebung an awk (nicht als Argument: das stünde in der Prozessliste). Datei atomar
  # ersetzen, Rechte behalten.
  tmp="$(mktemp "${ENV_FILE}.rotate.XXXXXX")"
  awk 'BEGIN { p = ENVIRON["P"] } /^REMOTE_ADMIN_PASS=/ { print "REMOTE_ADMIN_PASS=" p; next } { print }' "$ENV_FILE" > "$tmp"
  chmod --reference="$ENV_FILE" "$tmp" 2>/dev/null || chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  echo "   REMOTE_ADMIN_PASS in $ENV_FILE ersetzt (Wert nicht angezeigt)"
else
  echo "   REMOTE_ADMIN_PASS steht nicht in $ENV_FILE — Kennwort bleibt ungespeichert (kein Dienst braucht es)"
fi

scripts/secrets/rotation-log.sh --env "$ENV_FILE" REMOTE_ADMIN_PASS >/dev/null \
  || echo "Hinweis: Rotationsprotokoll nicht geschrieben (scripts/secrets/rotation-log.sh)." >&2
echo "Fertig: Kennwort des MeshCentral-Dienstkontos emha erneuert."
