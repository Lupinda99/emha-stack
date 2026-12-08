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

DATA=/opt/meshcentral/meshcentral-data
CONFIG="$DATA/config.json"
mkdir -p "$DATA"

if [[ -z "${REMOTE_HOST:-}" ]]; then
  echo "REMOTE_HOST fehlt — Fernsteuerung bleibt aus." >&2
  sleep infinity
fi

# --- Branding (2026-09-28) ------------------------------------------------------------------
# Logo und Akzentfarbe kommen aus shared/branding (dasselbe wie in allen Apps, Whitelabel): das
# Logo wird bei jedem Start zu den PNGs, die MeshCentral verlangt, die Farbe landet im Theme-Pack
# „emha" (Bootstrap-Oberfläche, siteStyle 3). Fehlt rsvg-convert oder das Logo, bleibt es beim
# Standardbild — die Fernsteuerung selbst hängt nicht daran.
BRAND_DIR=/branding
# Kommentare zuerst entfernen: brand.css führt ein Beispiel mit anderer Farbe im Kommentar.
BRAND_CSS="$(tr '\n' ' ' < "$BRAND_DIR/brand.css" 2>/dev/null | sed 's#/\*\([^*]\|\*[^/]\)*\*/##g' || true)"
# Hell aus den Blöcken ohne „dark“, Dunkel aus dem Block [data-theme="dark"] — wie in den Apps:
# setzt brand.css nur die helle Farbe, bleibt Dunkel bei der Vorgabe aus shared/tokens.css.
accent_from() { grep -o -- '--accent-solid:[[:space:]]*#[0-9A-Fa-f]\{6\}' | head -1 | grep -o '#[0-9A-Fa-f]\{6\}' || true; }
# (pipefail: grep ohne Treffer endet mit 1 — darum || true hinter der ganzen Kette.)
ACCENT="$(printf '%s' "$BRAND_CSS" | tr '}' '\n' | grep -v 'dark' | accent_from || true)"
ACCENT="${ACCENT:-#1f4e79}"
ACCENT_DARK="$(printf '%s' "$BRAND_CSS" | tr '}' '\n' | grep 'data-theme="dark"' | accent_from || true)"
ACCENT_DARK="${ACCENT_DARK:-#2f6fae}"
LOGO_OK=false
if [[ -f "$BRAND_DIR/logo.svg" ]] && command -v rsvg-convert >/dev/null 2>&1; then
  LOGO_B64="$(base64 -w0 "$BRAND_DIR/logo.svg")"
  # Kopfzeile 450x66: Logo-Kachel links, daneben „Fernsteuerung" in Weiß auf der Akzentfarbe.
  cat > /tmp/emha-title.svg <<SVG
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="450" height="66" viewBox="0 0 450 66">
  <image x="9" y="9" width="48" height="48" xlink:href="data:image/svg+xml;base64,${LOGO_B64}"/>
  <text x="70" y="42" font-family="Inter, sans-serif" font-size="24" font-weight="600" fill="#ffffff">Fernsteuerung</text>
</svg>
SVG
  if rsvg-convert -w 450 -h 66 /tmp/emha-title.svg -o "$DATA/emha-title.png" \
     && rsvg-convert -w 512 -h 512 "$BRAND_DIR/logo.svg" -o "$DATA/emha-logo-512.png" \
     && rsvg-convert -w 128 -h 128 "$BRAND_DIR/logo.svg" -o "$DATA/emha-logo-128.png"; then
    LOGO_OK=true
  else
    echo "Branding: Logo ließ sich nicht umwandeln — MeshCentral-Standardbild bleibt." >&2
  fi
fi

# --- Theme-Pack „emha" (2026-10-01: Fenster im Look der Apps) --------------------------------
# MeshCentral liefert alles unter theme-pack/emha/public/ selbst aus (styles/theme.css und
# scripts/theme.js bindet es in jede Seite ein). Gestaltung und Verhalten stehen in remote/theme/
# (theme.css, theme.js); hier kommen nur dazu: die Schriften der Apps (die @font-face-Regeln aus
# shared/tokens.css samt Dateien), die Akzentfarben aus brand.css und das Logo.
PACK="$DATA/theme-pack/emha/public"
rm -rf "$PACK"
mkdir -p "$PACK/styles/fonts" "$PACK/scripts" "$PACK/emha"
SHARED=/emha-shared
{
  echo "/* Erzeugt von remote/emha-init.sh aus remote/theme/theme.css — nicht von Hand ändern. */"
  if [[ -f "$SHARED/tokens.css" ]]; then
    awk '/@font-face[[:space:]]*\{/{f=1} f{print} f&&/\}/{f=0}' "$SHARED/tokens.css"
  fi
  printf ':root { --emha-accent: %s; --emha-accent-dark: %s; }\n' "$ACCENT" "$ACCENT_DARK"
  # Fehlt der Ordner (ältere docker-compose.yml ohne Volume), startet MeshCentral trotzdem —
  # dann eben im Standard-Look.
  cat /emha-theme/theme.css 2>/dev/null || echo "Branding: remote/theme fehlt — Standard-Look." >&2
} > "$PACK/styles/theme.css"
cp "$SHARED"/fonts/*.woff2 "$PACK/styles/fonts/" 2>/dev/null || echo "Branding: keine Schriften in shared/fonts — Systemschrift." >&2
cp /emha-theme/theme.js "$PACK/scripts/theme.js" 2>/dev/null || true
if [[ -f "$BRAND_DIR/logo.svg" ]]; then cp "$BRAND_DIR/logo.svg" "$PACK/emha/logo.svg"; fi

# --- WebRTC (Nutzerentscheidung 2026-10-01: „fast live“) -----------------------------------
# Bild und Eingaben gehen nach dem Aufbau direkt zwischen Browser und Agent statt über diesen
# Server. Dafür fragt der Browser einen STUN-Server nach seiner öffentlichen Adresse (Cloudflare,
# Google — die sehen dabei die IP von Techniker und Kunden-PC; vom Nutzer so abgenickt). Klappt
# keine direkte Verbindung, bleibt die Sitzung auf dem Weg über den Server. Die Konsole nutzt
# WebRTC nie (der Agent lehnt es dort ab). REMOTE_WEBRTC=0 schaltet es aus (z. B. für eine
# Installation, die keine fremden STUN-Server will).
WEBRTC=true
[[ "${REMOTE_WEBRTC:-1}" == "0" ]] && WEBRTC=false

jq -n \
  --arg host "$REMOTE_HOST" \
  --arg key "${REMOTE_LOGIN_KEY:-}" \
  --arg title "${BRAND_NAME:-emha.app} Fernsteuerung" \
  --arg brand "${BRAND_NAME:-emha.app}" \
  --arg accent "$ACCENT" \
  --argjson logo "$LOGO_OK" \
  --argjson webrtc "$WEBRTC" \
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
      WebRTC: $webrtc,
      webrtcConfig: { iceServers: [ { urls: "stun:stun.cloudflare.com:3478" }, { urls: "stun:stun.l.google.com:19302" } ] },
      plugins: { enabled: false },
      # MPS (Intel AMT) braucht hier niemand und soll keinen Port öffnen.
      mpsPort: 0
    } + (if ($key | length) == 160 then { loginCookieEncryptionKey: $key } else {} end)),
    domains: {
      "": {
        title: $title,
        # Bootstrap-Oberfläche (MeshCentral 1.2) mit eigenem Theme-Pack; Hell/Dunkel wählt der
        # Techniker selbst (nightMode 0).
        siteStyle: 3,
        nightMode: 0,
        themePack: "emha",
        newAccounts: false,
        # Keine Login-Token in MeshCentral (Review kke-fern, Befund 7): ein Techniker könnte sonst eigene
        # Token ohne Ablauf anlegen. doku meldet über ?login=-Cookies an (remote-routes.js loginToken), die
        # diese Einstellung nicht berührt (meshuser.js createLoginToken/loginTokens, 1.3.1).
        passwordRequirements: { loginTokens: false },
        minify: true,
        certUrl: ("https://" + $host + ":443/"),
        localSessionRecording: true,
        # Nur der Anzeigename: ein eigener Dienstname verlegte auch den Installationsordner, und der
        # EMHA-Agent findet MeshAgent.exe am Standardort (C:\Program Files\Mesh Agent).
        agentCustomization: ({ displayName: $title, description: ("Fernwartung durch " + $brand),
                               foregroundColor: "#FFFFFF", backgroundColor: $accent }
                             + (if $logo then { image: "emha-logo-128.png" } else {} end)),
        # Rückfrage beim Anwender auf Deutsch. Ist niemand angemeldet (Server, gesperrter Rechner
        # ohne Sitzung), gibt es niemanden zu fragen: dann gilt die Verbindung als angenommen,
        # statt nach 30 s abzulaufen (Nutzerwunsch 2026-09-28).
        consentMessages: {
          Title: $title,
          Desktop: "{0} ({1}) möchte Ihren Bildschirm sehen und steuern. Zulassen?",
          Terminal: "{0} ({1}) möchte eine Konsole auf diesem Rechner öffnen. Zulassen?",
          Files: "{0} ({1}) möchte auf Dateien dieses Rechners zugreifen. Zulassen?",
          consentTimeout: 60,
          autoAcceptIfNoUser: true
        }
      } + (if $logo then { titlePicture: "emha-title.png", pwaLogo: "emha-logo-512.png" } else {} end)
    }
  }' > "$CONFIG"

exec /bin/bash /opt/meshcentral/entrypoint.sh
