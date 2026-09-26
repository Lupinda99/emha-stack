#!/bin/bash
# Fernsteuerung (Masterplan Kap. 26, 74–78; Nutzerentscheidung 2026-09-23: MeshCentral selbst
# gehostet hinter remote.<DOMAIN>).
#
# Schreibt bei jedem Start die config.json aus der Umgebung und übergibt dann an den Einstiegspunkt
# des Images (DYNAMIC_CONFIG=false: der lässt die Datei, wie sie ist). So steht die Konfiguration im
# Repository und in .env — nicht als handgepflegter Zustand im Volume.
#
#   REMOTE_HOST          remote.<DOMAIN>
#   REMOTE_LOGIN_KEY     80 Byte hex — derselbe Schlüssel liegt bei doku (Sitzungen per Login-Token)
#
# Caddy terminiert TLS (tlsOffload); MeshCentral spricht intern HTTP auf 4430. Selbstregistrierung
# gibt es nicht (newAccounts: false). Konten legt nur doku an: das Dienstkonto `emha` (Site-Admin,
# scripts/remote-setup.sh) und je Techniker `t-<Authentik-UID-Präfix>` ohne Admin-Rechte, das doku
# über den Steuerkanal ws://remote:4430/control.ashx beim Sitzungsstart anlegt und beim
# Offboarding bzw. im Aufräumlauf wieder löscht (doku/lib/mesh-control.js, doku/lib/mesh-users.js).
#
# Wer an die Oberfläche darf, entscheidet NICHT diese Datei, sondern Caddy davor (SSO + Recht
# "Fernsteuerung" über doku /api/remote/gate; öffentlich nur die Agent-Pfade). Laufzeit und
# Einmal-Nutzung des Login-Tokens stehen im Token selbst (doku/remote-routes.js: expire + once) —
# MeshCentral hat dafür keine Einstellung, seine feste Grenze von 60 Minuten greift nur ohne expire.
set -euo pipefail

CONFIG=/opt/meshcentral/meshcentral-data/config.json
mkdir -p "$(dirname "$CONFIG")"

if [[ -z "${REMOTE_HOST:-}" ]]; then
  echo "REMOTE_HOST fehlt — Fernsteuerung bleibt aus." >&2
  sleep infinity
fi

jq -n \
  --arg host "$REMOTE_HOST" \
  --arg key "${REMOTE_LOGIN_KEY:-}" \
  --arg title "${BRAND_NAME:-emha.app} Fernsteuerung" \
  '{
    "$schema": "https://raw.githubusercontent.com/Ylianst/MeshCentral/master/meshcentral-config-schema.json",
    settings: ({
      cert: $host,
      port: 4430,
      aliasPort: 443,
      redirPort: 0,
      tlsOffload: true,
      trustedProxy: true,
      WANonly: true,
      selfUpdate: false,
      AgentPong: 300,
      AllowFraming: false,
      WebRTC: false,
      plugins: { enabled: false },
      # MPS (Intel AMT) braucht hier niemand und soll keinen Port öffnen.
      mpsPort: 0
    } + (if ($key | length) == 160 then { loginCookieEncryptionKey: $key } else {} end)),
    domains: {
      "": {
        title: $title,
        newAccounts: false,
        minify: true,
        certUrl: ("https://" + $host + ":443/"),
        localSessionRecording: true,
        # Nur der Anzeigename: ein eigener Dienstname verlegte auch den Installationsordner, und der
        # EMHA-Agent findet MeshAgent.exe am Standardort (C:\Program Files\Mesh Agent).
        agentCustomization: { displayName: $title }
      }
    }
  }' > "$CONFIG"

exec /bin/bash /opt/meshcentral/entrypoint.sh
