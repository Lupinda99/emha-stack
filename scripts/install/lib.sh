#!/bin/bash
# shellcheck disable=SC2034  # Konstanten und OPT_*/ARGS_FEHLER werden erst im aufrufenden Skript gelesen.
# Gemeinsame Funktionen für install.sh (Erstinstallation beim Kunden), update.sh (Aktualisierung
# beim Kunden) und scripts/promote.sh (Aktualisierung bei emha). Spec:
# docs/superpowers/specs/2026-09-18-installer-design.md, Abschnitte 1, 2 und 6.
#
# Diese Datei wird nur eingebunden (source), nie direkt ausgeführt, und setzt bewusst KEINE
# Shell-Optionen — das macht der Aufrufer. Alle Funktionen sind so geschnitten, dass
# scripts/install/test.sh sie einzeln mit gestubbten Befehlen (PATH-Shims) prüfen kann.
#
# Deutsche Funktions- und Variablennamen wie im restlichen Repo; Docker-Aufrufe immer ohne -it.

# --- Ausgabe ---------------------------------------------------------------------------------
# Jeder Schritt genau eine Zeile "== …", Details eingerückt, Fehler mit Ursache UND Hinweis.

schritt()  { echo "== $*"; }
hinweis()  { echo "   $*"; }
warnung()  { echo "   ! $*" >&2; }

# abbruch <ursache> [hinweis]
abbruch() {
  echo "" >&2
  echo "FEHLER: $1" >&2
  if [ $# -gt 1 ]; then echo "        $2" >&2; fi
  exit 1
}

# frage <text> [vorgabe] -> Antwort auf stdout, Eingabeaufforderung auf stderr.
# Mit --yes gilt die Vorgabe ohne Rückfrage (Probelauf 2026-10-02: --yes blieb ohne --brand-tagline
# an der Frage nach dem Untertitel hängen und brach ohne Terminal ab). Ohne Vorgabe und ohne
# Terminal bleibt nur der Abbruch mit Hinweis auf die Optionen.
frage() {
  local text="$1" vorgabe="${2:-}" antwort
  if [ "${OPT_JA:-0}" = "1" ] && [ -n "$vorgabe" ]; then printf '%s\n' "$vorgabe"; return 0; fi
  if [ ! -t 0 ]; then
    abbruch "Kein Terminal für die Rückfrage \"$text\"." \
            "Alle Werte als Optionen übergeben, siehe ./install.sh --help"
  fi
  if [ -n "$vorgabe" ]; then printf '%s [%s]: ' "$text" "$vorgabe" >&2; else printf '%s: ' "$text" >&2; fi
  read -r antwort
  printf '%s\n' "${antwort:-$vorgabe}"
}

# --- Konstanten ------------------------------------------------------------------------------

# Pflichtschlüssel in .env (Spec §1). Ohne einen davon startet mindestens ein Dienst nicht.
ENV_PFLICHT="DOMAIN ACME_EMAIL BRAND_NAME BRAND_WORDMARK BRAND_TAGLINE
PG_PASS AUTHENTIK_SECRET_KEY AUTHENTIK_BOOTSTRAP_EMAIL AUTHENTIK_BOOTSTRAP_PASSWORD
KNOW_PG_PASS DOKU_PG_PASS GO_PG_PASS PROFILE_PG_PASS DOKU_ENCRYPTION_KEY
INTERNAL_SECRET KNOW_INTERNAL_SECRET DOKU_INTERNAL_SECRET CONVERT_INTERNAL_SECRET
LOOKUP_INTERNAL_SECRET SPEAK_INTERNAL_SECRET SHARE_INTERNAL_SECRET GO_INTERNAL_SECRET
PROFILE_INTERNAL_SECRET STATUS_INTERNAL_SECRET LABELS_INTERNAL_SECRET PASS_INTERNAL_SECRET
SITES_ADMIN_INTERNAL_SECRET CUSTOMERS_INTERNAL_SECRET TICKETS_INTERNAL_SECRET RUNBOOKS_INTERNAL_SECRET
EMERGENCY_INTERNAL_SECRET CONSOLE_PROXY_SECRET SETTINGS_INTERNAL_SECRET SETTINGS_PROXY_SECRET TICKETS_INBOUND_SECRET SETTINGS_ENCRYPTION_KEY AUTHENTIK_SETTINGS_TOKEN
PORTAL_INTERNAL_SECRET PORTAL_API_SECRET PORTAL_CONTEXT_SECRET PORTAL_ADMIN_SECRET PORTAL_NOTIFY_SECRET PORTAL_INVITE_SECRET PORTAL_AUDIT_SECRET
M365_SYNC_SECRET TICKETS_ALERTS_SECRET PERMS_READ_SECRET BILLING_PUSH_SECRET CONTACT_SCRUB_SECRET TICKETS_RUNBOOKS_SECRET EMERGENCY_INCIDENT_SECRET
CUSTOMERS_UI_SECRET CUSTOMERS_SECRET_DOKU CUSTOMERS_SECRET_EMERGENCY CUSTOMERS_SECRET_GO CUSTOMERS_SECRET_KNOW CUSTOMERS_SECRET_LABELS CUSTOMERS_SECRET_LOOKUP CUSTOMERS_SECRET_PASS
CUSTOMERS_SECRET_RUNBOOKS CUSTOMERS_SECRET_SETTINGS CUSTOMERS_SECRET_SHARE CUSTOMERS_SECRET_SPEAK CUSTOMERS_SECRET_STATUS CUSTOMERS_SECRET_TICKETS"

# Optional: bleiben leer, der Stack läuft ohne sie. In der Zusammenfassung erklärt.
ENV_OPTIONAL="ANTHROPIC_API_KEY ELEVENLABS_API_KEY AZURE_SPEECH_KEY AZURE_SPEECH_REGION
STATUS_SMTP_HOST STATUS_SMTP_PORT STATUS_SMTP_USER STATUS_SMTP_PASS STATUS_SMTP_FROM STATUS_SMTP_ALLOW_PLAIN
TICKETS_SMTP_HOST TICKETS_SMTP_PORT TICKETS_SMTP_USER TICKETS_SMTP_PASS TICKETS_SMTP_FROM
TICKETS_IMAP_HOST TICKETS_IMAP_PORT TICKETS_IMAP_USER TICKETS_IMAP_PASS TICKETS_IMAP_SECURE TICKETS_IMAP_FOLDER
SHARE_SMTP_HOST SHARE_SMTP_PORT SHARE_SMTP_SECURE SHARE_SMTP_USER SHARE_SMTP_PASS SHARE_SMTP_FROM
M365_DEMO SECURITY_CONTACT
SMS_GATEWAY_URL SMS_GATEWAY_TOKEN SMS_GATEWAY_FROM SMS_GATEWAY_FORMAT
SERVICE_KEY_CUSTOMERS SERVICE_KEY_DOKU SERVICE_KEY_EMERGENCY SERVICE_KEY_GO SERVICE_KEY_KNOW SERVICE_KEY_LABELS
SERVICE_KEY_LOOKUP SERVICE_KEY_PASS SERVICE_KEY_PORTAL SERVICE_KEY_PROFILE SERVICE_KEY_RUNBOOKS SERVICE_KEY_SETTINGS
SERVICE_KEY_SHARE SERVICE_KEY_SITES SERVICE_KEY_SPEAK SERVICE_KEY_STATUS SERVICE_KEY_TICKETS SERVICE_PUBKEYS"
# Die Dienstschlüssel (SERVICE_KEY_*, SERVICE_PUBKEYS) sind Ed25519-Paare, kein Hex — install.sh
# füllt sie nach dem Rendern mit scripts/secrets/add-service-keys.sh (leer = Übergangsbetrieb).

# 64 Hex-Zeichen (openssl rand -hex 32). DOKU_ENCRYPTION_KEY MUSS genau so aussehen.
ENV_SECRET_HEX="AUTHENTIK_SECRET_KEY DOKU_ENCRYPTION_KEY
INTERNAL_SECRET KNOW_INTERNAL_SECRET DOKU_INTERNAL_SECRET CONVERT_INTERNAL_SECRET
LOOKUP_INTERNAL_SECRET SPEAK_INTERNAL_SECRET SHARE_INTERNAL_SECRET GO_INTERNAL_SECRET
PROFILE_INTERNAL_SECRET STATUS_INTERNAL_SECRET LABELS_INTERNAL_SECRET PASS_INTERNAL_SECRET
SITES_ADMIN_INTERNAL_SECRET CUSTOMERS_INTERNAL_SECRET TICKETS_INTERNAL_SECRET RUNBOOKS_INTERNAL_SECRET
EMERGENCY_INTERNAL_SECRET CONSOLE_PROXY_SECRET SETTINGS_INTERNAL_SECRET SETTINGS_PROXY_SECRET TICKETS_INBOUND_SECRET SETTINGS_ENCRYPTION_KEY AUTHENTIK_SETTINGS_TOKEN
PORTAL_INTERNAL_SECRET PORTAL_API_SECRET PORTAL_CONTEXT_SECRET PORTAL_ADMIN_SECRET PORTAL_NOTIFY_SECRET PORTAL_INVITE_SECRET PORTAL_AUDIT_SECRET
M365_SYNC_SECRET TICKETS_ALERTS_SECRET PERMS_READ_SECRET BILLING_PUSH_SECRET CONTACT_SCRUB_SECRET TICKETS_RUNBOOKS_SECRET EMERGENCY_INCIDENT_SECRET
CUSTOMERS_UI_SECRET CUSTOMERS_SECRET_DOKU CUSTOMERS_SECRET_EMERGENCY CUSTOMERS_SECRET_GO CUSTOMERS_SECRET_KNOW CUSTOMERS_SECRET_LABELS CUSTOMERS_SECRET_LOOKUP CUSTOMERS_SECRET_PASS
CUSTOMERS_SECRET_RUNBOOKS CUSTOMERS_SECRET_SETTINGS CUSTOMERS_SECRET_SHARE CUSTOMERS_SECRET_SPEAK CUSTOMERS_SECRET_STATUS CUSTOMERS_SECRET_TICKETS"

# Postgres-Passwörter: nur [A-Za-z0-9]. Sonderzeichen brechen sonst entweder die .env-Zeile
# (docker compose liest sie ohne Shell-Quoting) oder die psql-URL.
ENV_SECRET_ALNUM="PG_PASS KNOW_PG_PASS DOKU_PG_PASS GO_PG_PASS PROFILE_PG_PASS"

# Apps mit eigener Rolle und Datenbank (docker-compose.yml: PGUSER/PGDATABASE).
PG_APPS="doku know go profile"

# Reihenfolge der Blueprints (Spec §1 Schritt 6). Fehlende Dateien werden übersprungen,
# zusätzliche danach alphabetisch angewendet.
BLUEPRINT_REIHENFOLGE="dashboard-forward-auth.yaml access-control.yaml emha-branding.yaml auth-hardening.yaml"

# Host-Verzeichnisse, die docker-compose.yml als Bind-Mount erwartet. Fehlen sie, legt Docker sie
# als root-Verzeichnis an — was bei /opt/backups die falschen Rechte bedeutet, deshalb hier
# ausdrücklich mit Modus.
# /opt/client-sites gehoert dem Container-Benutzer node (uid 1000): sites-admin schreibt dort neue
# Kundensites an (Audit 2026-09-21, I3 — als root:755 angelegt scheiterte das Anlegen mit EACCES).
# .inbox: Kontaktformular-Postfach, der einzige beschreibbare Mount des sites-gateway (Re-Audit S4).
HOST_VERZEICHNISSE="/opt/client-sites:755:1000 /opt/client-sites/.inbox:750:1000 /opt/status-disk-marker:755 /opt/backups:700"

# --- Secrets ---------------------------------------------------------------------------------

# secret_hex [bytes] — 2*bytes Hex-Zeichen, Standard 32 Bytes = 64 Zeichen.
secret_hex() {
  openssl rand -hex "${1:-32}"
}

# secret_alnum [laenge] — genau <laenge> Zeichen aus [A-Za-z0-9].
# Bewusst über openssl statt /dev/urandom|head: head schließt die Pipe früh, das liefert unter
# `set -o pipefail` einen Fehlercode (SIGPIPE) für einen völlig gesunden Aufruf.
secret_alnum() {
  local laenge="${1:-32}" wert=""
  while [ "${#wert}" -lt "$laenge" ]; do
    wert="$wert$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9')"
  done
  printf '%s\n' "${wert:0:laenge}"
}

# --- .env ------------------------------------------------------------------------------------

# env_quote <wert> — Wert so ausgeben, dass ihn BEIDE Leser gleich verstehen: der dotenv-Parser
# von docker compose und `source .env` in bash (scripts/ci.sh, scripts/backup.sh, update.sh tun
# genau das). Ohne Anführungszeichen zerlegt bash einen Wert wie "Interne Tools & Dienste" in
# einen Hintergrundprozess — deshalb wird alles außerhalb von [A-Za-z0-9_.@:/+-] gequotet.
env_quote() {
  local wert="$1"
  if [ -z "$wert" ]; then printf '\n'; return 0; fi
  case "$wert" in
    *[!A-Za-z0-9_.@:/+-]*) ;;
    *) printf '%s\n' "$wert"; return 0 ;;
  esac
  wert="${wert//\\/\\\\}"
  wert="${wert//\"/\\\"}"
  wert="${wert//\$/\\\$}"
  wert="${wert//\`/\\\`}"
  printf '"%s"\n' "$wert"
}

# env_unquote <rohwert> — Gegenstück zu env_quote für das Zurücklesen.
env_unquote() {
  local wert="$1"
  case "$wert" in
    '"'*'"')
      wert="${wert:1:${#wert}-2}"
      wert="${wert//\\\"/\"}"
      wert="${wert//\\\$/\$}"
      wert="${wert//\\\`/\`}"
      wert="${wert//\\\\/\\}"
      ;;
    "'"*"'") wert="${wert:1:${#wert}-2}" ;;
  esac
  printf '%s\n' "$wert"
}

# env_wert <datei> <schluessel> — Wert aus einer .env, leer wenn Datei oder Schlüssel fehlt.
env_wert() {
  local datei="$1" schluessel="$2" roh
  [ -f "$datei" ] || return 0
  roh="$(awk -v k="$schluessel" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "$datei")"
  env_unquote "$roh"
}

# env_werte_vorbereiten — füllt ENV_WERTE aus den OPT_*-Variablen und erzeugt alle Secrets.
# Erzeugte Werte werden nur hier gewürfelt; env_rendern übernimmt sie ausschließlich dort, wo in
# der Zieldatei noch nichts steht (Idempotenz: ein zweiter Lauf überschreibt kein Secret).
env_werte_vorbereiten() {
  local schluessel
  declare -gA ENV_WERTE=()

  ENV_WERTE[DOMAIN]="${OPT_DOMAIN:-}"
  ENV_WERTE[ACME_EMAIL]="${OPT_ACME_EMAIL:-}"
  ENV_WERTE[BRAND_NAME]="${OPT_BRAND_NAME:-}"
  ENV_WERTE[BRAND_WORDMARK]="${OPT_BRAND_WORDMARK:-}"
  ENV_WERTE[BRAND_TAGLINE]="${OPT_BRAND_TAGLINE:-}"
  ENV_WERTE[AUTHENTIK_BOOTSTRAP_EMAIL]="${OPT_ADMIN_EMAIL:-}"
  ENV_WERTE[AUTHENTIK_BOOTSTRAP_PASSWORD]="${OPT_ADMIN_PASSWORT:-}"

  for schluessel in $ENV_SECRET_HEX;   do ENV_WERTE[$schluessel]="$(secret_hex 32)"; done
  for schluessel in $ENV_SECRET_ALNUM; do ENV_WERTE[$schluessel]="$(secret_alnum 32)"; done
  for schluessel in $ENV_OPTIONAL;     do ENV_WERTE[$schluessel]=""; done
}

# env_rendern <vorlage> <ziel> — schreibt <ziel> aus <vorlage> (.env.example): Kommentare bleiben
# stehen, jede KEY=-Zeile bekommt den vorhandenen Wert aus <ziel> (falls nicht leer), sonst den
# Wert aus ENV_WERTE, sonst den Wert der Vorlage. Schlüssel, die die Vorlage nicht kennt, kommen
# in fester Reihenfolge hinten dran. chmod 600.
env_rendern() {
  local vorlage="$1" ziel="$2" zeile schluessel alt neu tmp
  tmp="$(mktemp "${ziel}.neu.XXXXXX")" || return 1
  while IFS= read -r zeile || [ -n "$zeile" ]; do
    if [[ "$zeile" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      schluessel="${BASH_REMATCH[1]}"
      alt="$(env_wert "$ziel" "$schluessel")"
      if [ -n "$alt" ]; then
        neu="$alt"
      else
        neu="${ENV_WERTE[$schluessel]-${BASH_REMATCH[2]}}"
      fi
      printf '%s=%s\n' "$schluessel" "$(env_quote "$neu")" >> "$tmp"
    else
      printf '%s\n' "$zeile" >> "$tmp"
    fi
  done < "$vorlage"

  for schluessel in $ENV_PFLICHT $ENV_OPTIONAL; do
    if ! grep -q "^${schluessel}=" "$tmp"; then
      alt="$(env_wert "$ziel" "$schluessel")"
      printf '%s=%s\n' "$schluessel" "$(env_quote "${alt:-${ENV_WERTE[$schluessel]-}}")" >> "$tmp"
    fi
  done

  mv "$tmp" "$ziel"
  chmod 600 "$ziel"
}

# env_pflicht_pruefen <datei> — meldet jeden Pflichtschlüssel, der leer geblieben ist.
env_pflicht_pruefen() {
  local datei="$1" schluessel fehlend=""
  for schluessel in $ENV_PFLICHT; do
    if [ -z "$(env_wert "$datei" "$schluessel")" ]; then fehlend="$fehlend $schluessel"; fi
  done
  if [ -n "$fehlend" ]; then
    warnung "In $datei fehlen Werte:$fehlend"
    return 1
  fi
  return 0
}

# --- Argumente -------------------------------------------------------------------------------

# args_parsen "$@" — setzt OPT_*. Rückgabe 1 bei Fehler, Ursache in ARGS_FEHLER.
args_parsen() {
  OPT_DOMAIN=""; OPT_ACME_EMAIL=""; OPT_BRAND_NAME=""; OPT_BRAND_WORDMARK=""
  OPT_BRAND_TAGLINE=""; OPT_ADMIN_EMAIL=""; OPT_ADMIN_PASSWORT=""
  OPT_DEMO=0; OPT_JA=0; OPT_EXTRA_BEHALTEN=0; OPT_NUR_PRUEFEN=0; OPT_HILFE=0
  ARGS_FEHLER=""

  local arg wert
  while [ $# -gt 0 ]; do
    arg="$1"
    # --schluessel=wert auf --schluessel wert zurückführen, damit unten nur eine Form steht.
    if [[ "$arg" == --*=* ]]; then
      wert="${arg#*=}"; arg="${arg%%=*}"
      set -- "$arg" "$wert" "${@:2}"
    fi
    case "$arg" in
      --domain|--acme-email|--brand-name|--brand-wordmark|--brand-tagline|--admin-email|--admin-password)
        if [ $# -lt 2 ]; then ARGS_FEHLER="Option $arg erwartet einen Wert"; return 1; fi
        case "$arg" in
          --domain)         OPT_DOMAIN="$2" ;;
          --acme-email)     OPT_ACME_EMAIL="$2" ;;
          --brand-name)     OPT_BRAND_NAME="$2" ;;
          --brand-wordmark) OPT_BRAND_WORDMARK="$2" ;;
          --brand-tagline)  OPT_BRAND_TAGLINE="$2" ;;
          --admin-email)    OPT_ADMIN_EMAIL="$2" ;;
          --admin-password) OPT_ADMIN_PASSWORT="$2" ;;
        esac
        shift 2 ;;
      --demo)        OPT_DEMO=1; shift ;;
      --yes|-y)      OPT_JA=1; shift ;;
      --keep-extra)  OPT_EXTRA_BEHALTEN=1; shift ;;
      --check)       OPT_NUR_PRUEFEN=1; shift ;;
      --help|-h)     OPT_HILFE=1; shift ;;
      *)             ARGS_FEHLER="Unbekannte Option: $arg"; return 1 ;;
    esac
  done
  return 0
}

# domain_pruefen <domain> — grobe Form: mindestens zwei Labels, keine Schrägstriche, kein Schema.
domain_pruefen() {
  local domain="$1"
  case "$domain" in
    ""|*/*|*:*|*" "*) return 1 ;;
  esac
  [[ "$domain" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$ ]]
}

# --- Preflight -------------------------------------------------------------------------------

pruefe_root() {
  if [ "$(id -u)" = "0" ]; then return 0; fi
  warnung "Der Installer muss als root laufen (Docker-Netze, /opt/*, crontab)."
  return 1
}

pruefe_betriebssystem() {
  if [ ! -r /etc/os-release ]; then
    warnung "/etc/os-release fehlt — das ist kein Ubuntu/Debian-Server."
    return 1
  fi
  # shellcheck disable=SC1091
  local id id_like
  id="$(awk -F= '$1=="ID"{gsub(/"/,"",$2); print $2}' /etc/os-release)"
  id_like="$(awk -F= '$1=="ID_LIKE"{gsub(/"/,"",$2); print $2}' /etc/os-release)"
  case "$id $id_like" in
    *ubuntu*|*debian*) return 0 ;;
  esac
  warnung "Getestet ist Ubuntu 24.04/Debian; gefunden: ${id:-unbekannt}."
  return 1
}

# docker_version_ok <version> — reine Funktion, Mindestversion 24.
docker_version_ok() {
  local haupt="${1%%.*}"
  case "$haupt" in ''|*[!0-9]*) return 1 ;; esac
  [ "$haupt" -ge 24 ]
}

# compose_version_ok <version> — mindestens 2.17: ab da kennt compose build.additional_contexts,
# über das jede App die gemeinsamen Bibliotheken (packages/stack-core) ins Image bekommt.
compose_version_ok() {
  local v="${1#v}" haupt neben
  haupt="${v%%.*}"; neben="${v#*.}"; neben="${neben%%.*}"
  case "$haupt$neben" in ""|*[!0-9]*) return 1 ;; esac
  [ "$haupt" -gt 2 ] || { [ "$haupt" -eq 2 ] && [ "$neben" -ge 17 ]; }
}

pruefe_docker() {
  local version
  if ! command -v docker >/dev/null 2>&1; then
    warnung "docker fehlt. Installation: https://docs.docker.com/engine/install/ubuntu/"
    return 1
  fi
  version="$(docker version --format '{{.Server.Version}}' 2>/dev/null)"
  if [ -z "$version" ]; then
    warnung "Der Docker-Daemon antwortet nicht (läuft er? 'systemctl start docker')."
    return 1
  fi
  if ! docker_version_ok "$version"; then
    warnung "Docker $version ist zu alt, mindestens 24 wird gebraucht."
    return 1
  fi
  if ! docker compose version --short >/dev/null 2>&1; then
    warnung "'docker compose' (v2) fehlt — das Paket docker-compose-plugin installieren."
    return 1
  fi
  if ! compose_version_ok "$(docker compose version --short 2>/dev/null)"; then
    warnung "docker compose ist zu alt, mindestens 2.17 wird gebraucht (build.additional_contexts für packages/stack-core)."
    return 1
  fi
  hinweis "Docker $version mit compose $(docker compose version --short 2>/dev/null)"
  return 0
}

pruefe_werkzeuge() {
  local werkzeug fehlend=""
  for werkzeug in git openssl curl; do
    command -v "$werkzeug" >/dev/null 2>&1 || fehlend="$fehlend $werkzeug"
  done
  if [ -n "$fehlend" ]; then
    warnung "Fehlende Programme:$fehlend — 'apt-get install -y${fehlend}'"
    return 1
  fi
  return 0
}

# port_frei <port> — frei, wenn nichts darauf lauscht.
port_frei() {
  local port="$1" zeilen
  zeilen="$(ss -ltnH "sport = :$port" 2>/dev/null | wc -l | tr -d '[:space:]')"
  [ "${zeilen:-0}" -eq 0 ]
}

# pruefe_ports — 80 und 443. Ein bereits laufender eigener Caddy zählt nicht als Konflikt.
pruefe_ports() {
  local port belegt=""
  for port in 80 443; do
    if ! port_frei "$port"; then belegt="$belegt $port"; fi
  done
  if [ -z "$belegt" ]; then return 0; fi
  if compose ps --format '{{.Service}} {{.State}}' 2>/dev/null | grep -q '^caddy running'; then
    hinweis "Ports$belegt gehören dem bereits laufenden caddy dieses Stacks"
    return 0
  fi
  warnung "Ports$belegt sind belegt. Caddy braucht 80 und 443 exklusiv (Verursacher: 'ss -ltnp')."
  return 1
}

# pruefe_speicher — nur Warnung, kein Abbruch (Spec §1 Schritt 1).
pruefe_speicher() {
  local ram_kb platte_kb ok=0
  ram_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null)"
  if [ -n "$ram_kb" ] && [ "$ram_kb" -lt 6000000 ]; then
    warnung "Nur $((ram_kb / 1024)) MB RAM; empfohlen sind 6 GB (authentik + Postgres + 14 Dienste)."
    ok=1
  fi
  platte_kb="$(df -Pk / 2>/dev/null | awk 'NR==2 {print $4}')"
  if [ -n "$platte_kb" ] && [ "$platte_kb" -lt 40000000 ]; then
    warnung "Nur $((platte_kb / 1024 / 1024)) GB frei auf /; empfohlen sind 40 GB (Images + Backups)."
    ok=1
  fi
  return $ok
}

# eigene_adressen — IPv4-Adressen dieser Maschine, dazu die öffentliche Adresse (best effort).
eigene_adressen() {
  ip -4 -o addr show 2>/dev/null | awk '{split($4, a, "/"); print a[1]}'
  curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null || true
  echo
}

# dns_a_record <name> — erste IPv4-Adresse oder leer.
dns_a_record() {
  getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'
}

# --- Erreichbarkeitsprobe ------------------------------------------------------------------------
# Hinter NAT/Portfreigabe, bei Dyn-DNS oder wenn api.ipify.org nicht antwortet, zeigt der A-Record
# nicht auf eine Adresse dieser Maschine, obwohl alles richtig eingerichtet ist. Dann ist die Probe
# der bessere Beweis: ein kurzer Listener auf Port 80 liefert einen Zufallstoken aus, der über den
# öffentlichen Namen abgerufen wird — ein Treffer belegt DNS und Portfreigabe zugleich. Ein Fehlschlag
# beweist nichts (manche Router können von innen kein NAT-Loopback), bleibt also eine weiche Warnung.
# Der Listener ist python3 -m http.server (auf Ubuntu Server vorhanden); ohne python3 oder bei
# belegtem Port 80 (läuft schon Caddy) wird die Probe mit Hinweis übersprungen.

PROBE_PFAD="/.well-known/emha-probe"

# probe_abrufen <name> <token> — wahr, wenn http://<name>/.well-known/emha-probe/<token> genau den
# Token liefert (eine fremde Seite, z. B. die Router-Oberfläche, zählt nicht).
probe_abrufen() {
  local antwort
  antwort="$(curl -4 -fsS --connect-timeout 4 --max-time 8 "http://$1$PROBE_PFAD/$2" 2>/dev/null)" || return 1
  [ "$antwort" = "$2" ]
}

# erreichbarkeit_probe <name>... — Namen, die über Port 80 diese Maschine erreichen, einer je Zeile
# auf stdout. Rückgabe 0: Probe lief (auch ohne Treffer); 1: übersprungen (Grund auf stderr).
# Der Listener läuft in einer Unter-Shell mit EXIT-/INT-/TERM-Falle und wird in jedem Fall beendet;
# die Traps des Aufrufers bleiben unberührt.
erreichbarkeit_probe() {
  local py="${PROBE_PYTHON:-python3}"
  if ! port_frei 80; then
    hinweis "Erreichbarkeitsprobe übersprungen: Port 80 ist belegt (läuft schon Caddy?)." >&2
    return 1
  fi
  if ! command -v "$py" >/dev/null 2>&1; then
    hinweis "Erreichbarkeitsprobe übersprungen: python3 fehlt ('apt-get install -y python3')." >&2
    return 1
  fi
  (
    local verzeichnis token name pid="" versuch=0 bereit=0
    verzeichnis="$(mktemp -d)" || exit 1
    # shellcheck disable=SC2317  # wird über die trap aufgerufen
    probe_aufraeumen() {
      if [ -n "$pid" ]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
      fi
      rm -rf "$verzeichnis"
    }
    trap probe_aufraeumen EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    token="$(secret_hex 16)"
    mkdir -p "$verzeichnis$PROBE_PFAD"
    printf '%s' "$token" > "$verzeichnis$PROBE_PFAD/$token"
    "$py" -m http.server 80 --bind 0.0.0.0 --directory "$verzeichnis" >/dev/null 2>&1 &
    pid=$!
    while [ "$versuch" -lt "${PROBE_WARTE_VERSUCHE:-10}" ]; do
      if probe_abrufen 127.0.0.1 "$token"; then bereit=1; break; fi
      versuch=$((versuch + 1))
      sleep 0.3
    done
    if [ "$bereit" != 1 ]; then
      hinweis "Erreichbarkeitsprobe übersprungen: der Test-Listener auf Port 80 kam nicht hoch (python3-Paket unvollständig?)." >&2
      exit 1
    fi
    for name in "$@"; do
      if probe_abrufen "$name" "$token"; then echo "$name"; fi
    done
    exit 0
  )
}

# pruefe_dns <domain> — $DOMAIN, auth.$DOMAIN und ein Wildcard-Test müssen hierher zeigen. Zeigt ein
# Name auf eine fremde Adresse, entscheidet die Erreichbarkeitsprobe (siehe oben).
pruefe_dns() {
  local domain="$1" eigene name ip fehler=0 treffer="" probe_lief=0 i
  local -a abw_namen=() abw_ips=()
  eigene="$(eigene_adressen)"
  for name in "$domain" "auth.$domain" "_probe.$domain"; do
    ip="$(dns_a_record "$name")"
    if [ -z "$ip" ]; then
      warnung "$name löst nicht auf."
      fehler=1
    elif printf '%s
' "$eigene" | grep -qx "$ip"; then
      hinweis "$name -> $ip"
    else
      abw_namen+=("$name")
      abw_ips+=("$ip")
    fi
  done
  if [ "${#abw_namen[@]}" -gt 0 ]; then
    hinweis "Erreichbarkeitsprobe: Adresse von ${abw_namen[*]} gehört nicht zu dieser Maschine (NAT, Dyn-DNS?); prüfe über Port 80 ..."
    if treffer="$(erreichbarkeit_probe "${abw_namen[@]}")"; then probe_lief=1; fi
    local verfehlt=0
    for i in "${!abw_namen[@]}"; do
      name="${abw_namen[$i]}"
      ip="${abw_ips[$i]}"
      if [ "$probe_lief" = 1 ] && printf '%s
' "$treffer" | grep -qx "$name"; then
        hinweis "$name -> $ip (nicht diese Maschine selbst, aber über Port 80 erreichbar: DNS und Portfreigabe stimmen)"
      else
        warnung "$name zeigt auf $ip, nicht auf diese Maschine."
        fehler=1
        verfehlt=1
      fi
    done
    if [ "$probe_lief" = 1 ] && [ "$verfehlt" = 1 ]; then
      warnung "Die Probe über Port 80 hat diese Maschine nicht erreicht: Portfreigabe 80/443 auf diese"
      warnung "Maschine prüfen. Ein Router ohne NAT-Loopback scheitert auch bei richtiger Freigabe, wenn"
      warnung "der Test von innen läuft — dann von außen prüfen."
    fi
  fi
  if [ "$fehler" -ne 0 ]; then
    warnung "Nötig sind A-Records für $domain, auth.$domain und ein Wildcard *.$domain auf diese"
    warnung "Maschine. Ohne sie kann Let's Encrypt keine Zertifikate ausstellen und kein Dienst"
    warnung "ist erreichbar. Der Wildcard-Test fragt _probe.$domain ab."
  fi
  return $fehler
}

# --- Host vorbereiten ------------------------------------------------------------------------
# Docker-Netze legt docker compose selbst an — keines ist extern deklariert (docs/betrieb/netze.md).

verzeichnis_anlegen() { # verzeichnis_anlegen <pfad> [modus] [uid] — uid: Besitzer (z. B. 1000 = node)
  local pfad="$1" modus="${2:-755}" uid="${3:-}"
  [ -d "$pfad" ] || mkdir -p "$pfad"
  chmod "$modus" "$pfad"
  if [ -n "$uid" ]; then chown "$uid:$uid" "$pfad"; hinweis "$pfad ($modus, uid $uid)"; else hinweis "$pfad ($modus)"; fi
}

# extra_caddyfiles_entfernen <stack-verzeichnis> — caddy/extra/*.Caddyfile sind installations-
# spezifische Zusatzblöcke (nicht versioniert). Reste aus einer anderen Installation ließen Caddy
# Zertifikate für fremde Hosts anfordern und scheitern; deshalb weg, sofern nicht --keep-extra.
extra_caddyfiles_entfernen() {
  local verzeichnis="$1/caddy/extra" datei anzahl=0
  [ -d "$verzeichnis" ] || return 0
  for datei in "$verzeichnis"/*.Caddyfile; do
    [ -f "$datei" ] || continue
    rm -f "$datei"
    hinweis "entfernt: caddy/extra/$(basename "$datei")"
    anzahl=$((anzahl + 1))
  done
  [ "$anzahl" -gt 0 ] || hinweis "caddy/extra ist bereits leer"
  return 0
}

# --- Docker/Compose --------------------------------------------------------------------------

# Immer ohne -it: der Installer läuft auch aus einem Skript oder über SSH ohne TTY.
compose() {
  docker compose "$@"
}

# warte_auf_gesund <dienst> [sekunden]
warte_auf_gesund() {
  local dienst="$1" grenze="${2:-300}" verstrichen=0 status
  while [ "$verstrichen" -lt "$grenze" ]; do
    status="$(compose ps --format '{{.Service}} {{.Status}}' 2>/dev/null | awk -v d="$dienst" '$1 == d { $1 = ""; print; exit }')"
    case "$status" in
      *"(healthy)"*) return 0 ;;
    esac
    sleep 5
    verstrichen=$((verstrichen + 5))
  done
  warnung "$dienst wurde in ${grenze}s nicht healthy. Protokoll: docker compose logs --tail 50 $dienst"
  return 1
}

# --- Postgres --------------------------------------------------------------------------------

# psql_super <psql-argumente…> — als Cluster-Superuser (Rolle authentik) im postgresql-Container.
# Bewusst OHNE Passwort: psql läuft im Container und verbindet über den Unix-Socket, für den die
# pg_hba.conf des offiziellen Images "trust" vorsieht. Ein `-e PGPASSWORD=…` stünde nur sinnlos im
# argv von `docker compose exec` (Audit 2026-09-21, N9). Wer psql_super von außerhalb des
# Containers über das Netz aufrufen will, muss das Passwort als exportierte Umgebungsvariable und
# `-e PGPASSWORD` ohne Wert mitgeben — nie als `-e PGPASSWORD=<wert>`.
psql_super() {
  compose exec -T postgresql psql -U authentik -v ON_ERROR_STOP=1 "$@"
}

# erweiterungen_fuer <app> — Erweiterungen, die nur der Superuser anlegen kann. Die Apps selbst
# führen KEIN "CREATE EXTENSION" aus (geprüft in know/doku/go/profile), sie setzen sie voraus:
# know/schema.sql legt einen GIN-Index mit gin_trgm_ops an und scheitert ohne pg_trgm.
# gen_random_uuid() in doku/migrations/009 braucht seit Postgres 13 kein pgcrypto mehr.
erweiterungen_fuer() {
  case "$1" in
    know) echo "pg_trgm" ;;
    *)    : ;;
  esac
}

# rolle_anlegen <app> <passwort> — CREATE ROLE, ohne dass das Passwort irgendwo lesbar liegen
# bleibt (Audit 2026-09-21, M2). Vorher stand es als `psql -c "CREATE ROLE … PASSWORD '…'"` im
# argv (host-weit per `ps` lesbar) und bei einem Fehler mit dem kompletten Statement im
# Postgres-Log (log_min_error_statement=error). Deshalb:
#   * Das SQL geht über stdin — stdin ist weder in `ps` noch in /proc/*/cmdline sichtbar. Das ist
#     einfacher und robuster als eine Umgebungsvariable plus `\getenv`: es hängt nicht davon ab,
#     wie `docker compose exec -e` einen Namen ohne Wert auflöst, und ein psql-Argument
#     (`-v pw=…`) wäre im Container wieder argv.
#   * `SET log_min_error_statement = 'panic'` und `SET log_statement = 'none'` in derselben
#     Sitzung: schlägt CREATE ROLE fehl, landet nur die Fehlermeldung im Log, nicht das Statement.
#     Beides ist SUSET, die Rolle authentik ist Cluster-Superuser.
#   * `\set VERBOSITY terse`: sonst druckt psql bei einem Syntaxfehler die Zeile "LINE 1: CREATE
#     ROLE … PASSWORD '…'" auf stderr — und damit ins Installer-Protokoll.
#   * Die Passwörter sind laut ENV_SECRET_ALNUM alphanumerisch; ein einfaches Anführungszeichen
#     wird trotzdem verdoppelt, falls jemand die .env von Hand geändert hat.
rolle_anlegen() {
  local app="$1" pass="${2//\'/\'\'}"
  psql_super -d postgres -q >/dev/null <<SQL
\\set VERBOSITY terse
SET log_min_error_statement = 'panic';
SET log_statement = 'none';
CREATE ROLE "$app" LOGIN PASSWORD '$pass';
SQL
}

# db_anlegen <app> <passwort> — Rolle, Datenbank und Erweiterungen, idempotent.
db_anlegen() {
  local app="$1" pass="$2" ext
  if [ -z "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_roles WHERE rolname = '$app'")" ]; then
    rolle_anlegen "$app" "$pass"
    hinweis "$app: Rolle angelegt"
  else
    hinweis "$app: Rolle vorhanden"
  fi
  if [ -z "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$app'")" ]; then
    psql_super -d postgres -c "CREATE DATABASE $app OWNER $app" >/dev/null
    hinweis "$app: Datenbank angelegt"
  else
    hinweis "$app: Datenbank vorhanden"
  fi
  for ext in $(erweiterungen_fuer "$app"); do
    psql_super -d "$app" -c "CREATE EXTENSION IF NOT EXISTS \"$ext\"" >/dev/null
    hinweis "$app: Erweiterung $ext"
  done
}

# db_passwort_variable <app> — Name der .env-Variablen mit dem Rollenpasswort.
db_passwort_variable() {
  printf '%s_PG_PASS\n' "$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"
}

# --- Blueprints ------------------------------------------------------------------------------

# blueprint_dateien <verzeichnis> — Dateinamen in der Reihenfolge der Spec, fehlende übersprungen,
# unbekannte danach alphabetisch.
blueprint_dateien() {
  local verzeichnis="$1" datei pfad name
  for datei in $BLUEPRINT_REIHENFOLGE; do
    if [ -f "$verzeichnis/$datei" ]; then printf '%s\n' "$datei"; fi
  done
  for pfad in "$verzeichnis"/*.yaml; do
    [ -f "$pfad" ] || continue
    name="$(basename "$pfad")"
    case " $BLUEPRINT_REIHENFOLGE " in
      *" $name "*) continue ;;
    esac
    printf '%s\n' "$name"
  done
}

# blueprint_status <datei> — Status aus der authentik-Datenbank. Der Pfad im Datensatz ist
# "custom/<datei>" (geprüft gegen die Produktions-DB am 2026-09-18).
blueprint_status() {
  psql_super -d authentik -Atc \
    "SELECT status FROM authentik_blueprints_blueprintinstance WHERE path = 'custom/$1' LIMIT 1" 2>/dev/null
}

# blueprint_fehlerprotokoll — die letzten Fehler-/Warnzeilen der Blueprint-Aufgaben.
blueprint_fehlerprotokoll() {
  psql_super -d authentik -Atc \
    "SELECT l.log_level || ': ' || l.event
       FROM authentik_tasks_tasklog l
       JOIN authentik_tasks_task t ON t.message_id = l.task_id
      WHERE t.actor_name ILIKE '%blueprint%' AND l.log_level IN ('error', 'warning')
      ORDER BY l.timestamp DESC LIMIT 10" 2>/dev/null
}

# blueprints_anwenden <verzeichnis> — jede Datei anwenden und den Status prüfen.
# authentik entdeckt die Dateien zwar von allein; der ausdrückliche Aufruf macht den Lauf
# deterministisch (wir warten auf "successful", statt zu hoffen). Ein Aufruf kann Minuten dauern,
# deshalb timeout; danach zählt ohnehin nur der Status in der Datenbank.
blueprint_einmal_anwenden() { # blueprint_einmal_anwenden <datei> -> 0 bei Erfolg, Status auf stdout
  local datei="$1" status cli_ok=1
  if ! timeout "${BLUEPRINT_TIMEOUT:-600}" docker compose exec -T authentik-worker \
       ak apply_blueprint "/blueprints/custom/$datei" >/dev/null 2>&1; then
    cli_ok=0
  fi
  # Der Status in der Datenbank wird nur vom Worker-Task gesetzt, nicht vom CLI-Aufruf. Eine
  # frisch entdeckte Datei steht deshalb nach erfolgreichem CLI-Lauf noch auf "unknown" (live
  # gesehen 2026-09-18 auf emha.app). Erfolg = CLI ohne Fehler UND kein "error" in der DB.
  status="$(blueprint_status "$datei")"
  printf '%s\n' "$status"
  [ "$cli_ok" = "1" ] && [ "$status" != "error" ]
}

blueprints_anwenden() {
  local verzeichnis="$1" datei status fehler=0
  while IFS= read -r datei; do
    [ -n "$datei" ] || continue
    if status="$(blueprint_einmal_anwenden "$datei")"; then
      hinweis "$datei: angewendet (Status '${status:-noch nicht entdeckt}')"
      continue
    fi
    # Beim ersten Anwenden nach dem Start wendet der Worker dieselbe Datei gleichzeitig von selbst
    # an (Datei-Watcher) — zwei Importer auf denselben Zeilen enden in einem Postgres-Deadlock, der
    # Status steht dann auf "error" (Probelauf 2026-10-02). Ein zweiter Versuch nach kurzer Pause
    # läuft allein und geht durch; erst wenn auch er scheitert, ist es ein echter Fehler.
    warnung "$datei: Status '${status:-nicht in der Datenbank}' — zweiter Versuch in ${BLUEPRINT_PAUSE:-15}s"
    sleep "${BLUEPRINT_PAUSE:-15}"
    if status="$(blueprint_einmal_anwenden "$datei")"; then
      hinweis "$datei: im zweiten Versuch angewendet (Status '${status:-noch nicht entdeckt}')"
    else
      warnung "$datei: Status '${status:-nicht in der Datenbank}'"
      fehler=1
    fi
  done < <(blueprint_dateien "$verzeichnis")

  if [ "$fehler" -ne 0 ]; then
    warnung "Fehlerprotokoll von authentik:"
    blueprint_fehlerprotokoll | while IFS= read -r zeile; do warnung "  $zeile"; done
    warnung "Häufigste Ursache: ein !Find verweist auf einen Flow, den es in dieser Installation"
    warnung "noch nicht gibt — authentik-worker war beim Anwenden noch nicht fertig hochgefahren."
  fi
  return $fehler
}

# --- Aktualisierung (gemeinsam für update.sh und scripts/promote.sh) --------------------------

# geaenderte_bereiche <vorher> <nachher> — oberste Pfadebene aller geänderten Dateien.
geaenderte_bereiche() {
  git diff --name-only "$1" "$2" | cut -d/ -f1 | sort -u
}

# dienst_fuer_verzeichnis <verzeichnis> — Compose-Dienstname. Nur sites/ heißt anders als sein
# Dienst (build: ./sites -> sites-gateway); alles andere ist namensgleich.
dienst_fuer_verzeichnis() {
  case "$1" in
    sites) echo "sites-gateway" ;;
    *)     echo "$1" ;;
  esac
}

# dienste_aus_bereichen — liest Bereiche von stdin, gibt die zu bauenden Compose-Dienste aus.
dienste_aus_bereichen() {
  local bereich dienste=""
  while IFS= read -r bereich; do
    [ -n "$bereich" ] || continue
    if [ -f "$bereich/Dockerfile" ]; then
      dienste="$dienste $(dienst_fuer_verzeichnis "$bereich")"
    elif [ "$bereich" = "packages" ]; then
      # Gemeinsame Bibliotheken (packages/stack-core): jede App, deren Dockerfile sie kopiert.
      dienste="$dienste $(kern_dienste)"
    fi
  done
  # Doppelte entfernen (eine App kann über ihr Verzeichnis und über packages/ dazukommen),
  # Reihenfolge der ersten Nennung bleibt.
  # shellcheck disable=SC2086
  printf '%s\n' "$(printf '%s\n' $dienste | awk 'NF && !seen[$0]++' | tr '\n' ' ' | sed 's/ $//')"
}

# kern_dienste — Compose-Dienste aller Apps, die @emha/stack-core ins Image kopieren
# (COPY --from=core im Dockerfile, Compose additional_contexts core: ./packages/stack-core).
kern_dienste() {
  local datei liste=""
  for datei in */Dockerfile; do
    grep -q -- '--from=core' "$datei" || continue
    liste="$liste $(dienst_fuer_verzeichnis "${datei%/Dockerfile}")"
  done
  printf '%s\n' "${liste# }"
}

# stack_aktualisieren <vorher> <nachher> — baut und startet neu, was sich geändert hat.
# Eine Definition für update.sh (Kunde) und scripts/promote.sh (emha), damit beide nicht
# auseinanderlaufen.
stack_aktualisieren() {
  local vorher="$1" nachher="$2" bereiche dienste
  bereiche="$(geaenderte_bereiche "$vorher" "$nachher")"
  schritt "Geändert: $(printf '%s' "$bereiche" | tr '\n' ' ')"

  dienste="$(printf '%s\n' "$bereiche" | dienste_aus_bereichen)"
  if [ -n "$dienste" ]; then
    schritt "Dienste neu bauen und starten:$dienste"
    # BUILD_ID: die Git-Kennung des neuen Stands. Die Dockerfiles setzen sie für jedes ?v=__BUILD__
    # unter public/ ein (Cache-Busting ohne Handpflege, Architektur-Review S4). Dienste ohne
    # ARG BUILD_ID (remote) ignorieren das Argument mit einer Warnung.
    # shellcheck disable=SC2086
    compose build -q --build-arg "BUILD_ID=$(git rev-parse --short=12 "$nachher")" $dienste
    # shellcheck disable=SC2086
    compose up -d $dienste
  fi

  if printf '%s\n' "$bereiche" | grep -qx 'docker-compose.yml'; then
    schritt "Compose-Datei geändert: alle Dienste abgleichen"
    compose up -d --remove-orphans
  fi

  # Bauregel 9: caddy/Caddyfile ist ein Bind-Mount einer Einzeldatei — ein reload im laufenden
  # Container sieht die neue Datei nicht zuverlässig, deshalb restart.
  if printf '%s\n' "$bereiche" | grep -qx 'caddy'; then
    schritt "Caddy neu starten"
    compose restart caddy
  fi

  if printf '%s\n' "$bereiche" | grep -qx 'authentik'; then
    schritt "Blueprints erneut anwenden"
    blueprints_anwenden "authentik/blueprints" || warnung "Blueprints nicht alle successful — siehe oben"
  fi
  return 0
}

# --- Cron ------------------------------------------------------------------------------------

# cron_eintragen <zeitplan> <befehl> — idempotent: ein Eintrag mit demselben Befehl bleibt stehen.
cron_eintragen() {
  local zeitplan="$1" befehl="$2" vorhanden
  vorhanden="$(crontab -l 2>/dev/null || true)"
  if printf '%s\n' "$vorhanden" | grep -Fq "$befehl"; then
    hinweis "Cron vorhanden: $befehl"
    return 0
  fi
  printf '%s\n%s %s\n' "$vorhanden" "$zeitplan" "$befehl" | grep -v '^[[:space:]]*$' | crontab -
  hinweis "Cron eingetragen: $zeitplan $befehl"
}

# --- Abschluss -------------------------------------------------------------------------------

# gesundheit_pruefen <domain> — Container, Startseite, Marken-Skript.
gesundheit_pruefen() {
  local domain="$1" code fehler=0
  schritt "Gesundheitsprüfung"
  compose ps --format '{{.Name}} {{.Status}}' | grep -v healthy || hinweis "alle Dienste gesund"

  # curl schreibt bei Verbindungsfehlern selbst "000" und beendet sich mit Fehler — ein zusätzliches
  # "|| echo 000" ergab "000000" (Probelauf 2026-10-02).
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "https://$domain/" 2>/dev/null)" || true
  [ -n "$code" ] || code=000
  case "$code" in
    200|301|302) hinweis "https://$domain antwortet mit HTTP $code" ;;
    *)           warnung "https://$domain antwortet mit HTTP $code (erwartet 302 zur Anmeldung)"; fehler=1 ;;
  esac

  if curl -fsS --max-time 20 "https://auth.$domain/shared/brand.js" 2>/dev/null | grep -Fq "$domain"; then
    hinweis "auth.$domain/shared/brand.js trägt die Domain"
  else
    warnung "auth.$domain/shared/brand.js enthält $domain nicht — DOMAIN in .env prüfen und 'docker compose up -d shared'"
    fehler=1
  fi
  return $fehler
}
