#!/bin/bash
# Ersteinrichtung der Fernsteuerung (MeshCentral, Dienst "remote"). Idempotent: jeder Schritt prüft,
# ob er schon erledigt ist.
#
#   1. Geheimnisse in .env ergänzen, falls sie fehlen (nie ausgeben):
#        REMOTE_LOGIN_KEY   80 Byte hex — gemeinsamer Schlüssel für Login-Token (doku ↔ MeshCentral)
#        REMOTE_ADMIN_PASS  Kennwort des Dienstkontos "emha" (nur für diese Einrichtung gebraucht)
#   2. Dienst starten, Dienstkonto anlegen (MeshCentral muss dafür kurz angehalten sein)
#   3. Zwei Gerätegruppen anlegen und ihre IDs in .env schreiben:
#        REMOTE_MESH_UNATTENDED  ohne Rückfrage, mit Hinweisleiste für den Benutzer
#        REMOTE_MESH_CONSENT     Benutzer muss zustimmen (Desktop, Terminal, Dateien)
#   4. doku neu erstellen, damit es die Werte kennt
#
# Aufruf: /opt/stack/scripts/remote-setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

ensure() {
  local name="$1" value="$2"
  grep -q "^${name}=" .env || { printf '%s=%s\n' "$name" "$value" >> .env; echo "  ${name} ergänzt"; }
}
ensure REMOTE_LOGIN_KEY "$(openssl rand -hex 80)"
ensure REMOTE_ADMIN_PASS "$(openssl rand -base64 30 | tr -d '/+=' | cut -c1-32)"

set -a; source .env; set +a

echo "== remote starten"
docker compose up -d remote >/dev/null
for i in $(seq 1 60); do
  docker compose exec -T remote sh -c 'wget -qO- http://localhost:4430/ >/dev/null 2>&1' && break
  sleep 3
done

meshctrl() {
  docker compose exec -T -e P="$REMOTE_ADMIN_PASS" remote sh -c \
    "cd /opt/meshcentral && node meshcentral/meshctrl.js --url ws://127.0.0.1:4430 --loginuser emha --loginpass \"\$P\" $*"
}

# meshctrl endet auch bei falscher Anmeldung mit 0 — deshalb an der Ausgabe erkennen.
logged_in() { ! meshctrl serverinfo 2>&1 | grep -qiE "invalid login|unable to connect|error"; }

if ! logged_in; then
  echo "== Dienstkonto anlegen"
  docker compose stop remote >/dev/null
  docker compose run --rm --no-deps --entrypoint sh -e P="$REMOTE_ADMIN_PASS" remote -c \
    'cd /opt/meshcentral && node meshcentral/meshcentral --configfile meshcentral-data/config.json --createaccount emha --pass "$P" --email emha@localhost >/dev/null 2>&1; node meshcentral/meshcentral --configfile meshcentral-data/config.json --adminaccount emha >/dev/null 2>&1' || true
  docker compose start remote >/dev/null
  for i in $(seq 1 60); do logged_in && break; sleep 3; done
  logged_in || { echo "Dienstkonto lässt sich nicht anmelden" >&2; exit 1; }
fi

group() {
  local var="$1" name="$2" consent="$3"
  if grep -q "^${var}=." .env; then echo "  ${var} vorhanden"; return; fi
  local id
  id="$(meshctrl adddevicegroup --name "\"$name\"" --consent "$consent" | sed -n 's#^ok mesh//##p' | tr -d '\r')"
  [ -n "$id" ] || { echo "Gerätegruppe $name ließ sich nicht anlegen" >&2; exit 1; }
  # MeshCentral-IDs enthalten $ und @. In .env wären $ Variablen (Compose und bash) — deshalb
  # URL-kodiert ablegen; genau so kommt die ID ohnehin in die Download-Adresse.
  id="${id//\$/%24}"
  id="${id//@/%40}"
  sed -i "/^${var}=/d" .env
  printf '%s=%s\n' "$var" "$id" >> .env
  echo "  ${var} angelegt"
}
echo "== Gerätegruppen"
# Einwilligungs-Bits (MeshCentral): 64 = Hinweisleiste; 8/16/32 = Rückfrage für Desktop/Terminal/Dateien.
group REMOTE_MESH_UNATTENDED "EMHA ohne Rückfrage" 64
group REMOTE_MESH_CONSENT "EMHA mit Zustimmung" 120

echo "== doku neu erstellen"
docker compose up -d --force-recreate doku >/dev/null
echo "Fertig."
