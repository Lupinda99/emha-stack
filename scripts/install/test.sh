#!/bin/bash
# shellcheck disable=SC2016  # Die Shim-Rümpfe unten sind absichtlich einfach gequotet.
# Testlauf für die Funktionen aus scripts/install/lib.sh (Spec §6). Reine Bash-Tests: kein Docker,
# kein Netz, kein Server. Alles, was der Installer an fremden Befehlen aufruft (docker, ss, ip,
# getent, curl, crontab, id), wird als Skript-Shim in einem Temp-Verzeichnis vorgespannt und über
# PATH gefunden.
#
# Läuft unter Git Bash auf Windows und unter Linux — deshalb keine GNU-only-Schalter, nur
# mktemp/openssl/awk/grep in POSIX-Form.
#
# Aufruf: scripts/install/test.sh     (auch aus scripts/ci.sh)
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
REPO="$PWD"

# shellcheck source=scripts/install/lib.sh
source "$REPO/scripts/install/lib.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
export PATH="$TMP/bin:$PATH"

ANZAHL=0
FEHLER=0
ok()  { ANZAHL=$((ANZAHL + 1)); echo "  ok      $1"; }
nok() { ANZAHL=$((ANZAHL + 1)); FEHLER=$((FEHLER + 1)); echo "  FEHLER  $1"; }

# pruefe <beschreibung> <erwartet> <bekommen>
pruefe() {
  if [ "$2" = "$3" ]; then ok "$1"; else nok "$1 — erwartet <$2>, bekommen <$3>"; fi
}
# pruefe_wahr <beschreibung> <befehl…>
pruefe_wahr()  { if "${@:2}" >/dev/null 2>&1; then ok "$1"; else nok "$1 (Rückgabe ${?})"; fi; }
pruefe_falsch(){ if "${@:2}" >/dev/null 2>&1; then nok "$1 (hätte fehlschlagen müssen)"; else ok "$1"; fi; }

shim() { # shim <name> <inhalt>
  printf '%s\n' "$2" > "$TMP/bin/$1"
  chmod +x "$TMP/bin/$1"
}

# --- Shims ------------------------------------------------------------------------------------

shim crontab '#!/bin/sh
case "$1" in
  -l) [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB" || exit 1 ;;
  -)  cat > "$FAKE_CRONTAB" ;;
esac
exit 0'

shim docker '#!/bin/sh
[ -n "${DOCKER_LOG:-}" ] && echo "$*" >> "$DOCKER_LOG"
case "$*" in
  "version --format "*)   echo "${FAKE_DOCKER_VERSION:-27.1.1}" ;;
  "compose version --short") echo "${FAKE_COMPOSE_VERSION:-2.29.0}" ;;
  "compose ps"*)          [ -n "${FAKE_COMPOSE_PS:-}" ] && echo "$FAKE_COMPOSE_PS" ;;
  # psql_super aus lib.sh: Existenzabfragen antworten aus FAKE_PG_ROLLE/FAKE_PG_DB; ein Aufruf
  # ohne -c (rolle_anlegen) bekommt sein SQL über stdin, das landet in FAKE_PSQL_STDIN.
  "compose exec -T postgresql psql"*)
    case "$*" in
      *pg_roles*)    echo "${FAKE_PG_ROLLE:-}" ;;
      *pg_database*) echo "${FAKE_PG_DB:-}" ;;
      *" -q")        [ -n "${FAKE_PSQL_STDIN:-}" ] && cat >> "$FAKE_PSQL_STDIN" ;;
    esac ;;
esac
exit 0'

shim ss '#!/bin/sh
# Gibt eine Zeile aus, wenn der abgefragte Port in FAKE_PORTS_BELEGT steht.
for p in ${FAKE_PORTS_BELEGT:-}; do
  case "$*" in *":$p"*) echo "LISTEN 0 511 *:$p *:*"; esac
done
exit 0'

shim ip '#!/bin/sh
echo "1: lo    inet 127.0.0.1/8 scope host lo"
echo "2: eth0  inet ${FAKE_LOKALE_IP:-10.0.0.5}/24 scope global eth0"
exit 0'

shim getent '#!/bin/sh
[ -n "${FAKE_DNS_IP:-}" ] || exit 2
echo "$FAKE_DNS_IP STREAM $2"
exit 0'

shim curl '#!/bin/sh
echo "${FAKE_PUBLIC_IP:-}"
exit 0'

# --- 1. Secrets ---------------------------------------------------------------------------------

echo "== Secrets"
HEX="$(secret_hex 32)"
pruefe "secret_hex 32 hat 64 Zeichen" 64 "${#HEX}"
case "$HEX" in
  *[!0-9a-f]*) nok "secret_hex liefert nur Hex-Zeichen" ;;
  *)           ok  "secret_hex liefert nur Hex-Zeichen" ;;
esac

ALNUM="$(secret_alnum 32)"
pruefe "secret_alnum 32 hat 32 Zeichen" 32 "${#ALNUM}"
case "$ALNUM" in
  *[!A-Za-z0-9]*) nok "secret_alnum liefert nur [A-Za-z0-9]" ;;
  *)              ok  "secret_alnum liefert nur [A-Za-z0-9]" ;;
esac
LANG24="$(secret_alnum 24)"
pruefe "secret_alnum 24 hat 24 Zeichen" 24 "${#LANG24}"
if [ "$(secret_hex 16)" = "$(secret_hex 16)" ]; then
  nok "zwei Aufrufe von secret_hex sind verschieden"
else
  ok "zwei Aufrufe von secret_hex sind verschieden"
fi

# --- 2. Versionsvergleich -------------------------------------------------------------------------

echo "== docker_version_ok"
pruefe_wahr   "27.1.1 reicht"          docker_version_ok "27.1.1"
pruefe_wahr   "24.0.0 reicht"          docker_version_ok "24.0.0"
pruefe_falsch "23.0.1 reicht nicht"    docker_version_ok "23.0.1"
pruefe_falsch "leer reicht nicht"      docker_version_ok ""
pruefe_falsch "Unsinn reicht nicht"    docker_version_ok "kaputt"

# --- 3. Quoting und env_wert ----------------------------------------------------------------------

echo "== .env-Quoting"
pruefe "einfacher Wert bleibt roh"        "kunde.de"                 "$(env_quote 'kunde.de')"
pruefe "Wert mit Leerzeichen wird gequotet" '"Kunde Tools"'          "$(env_quote 'Kunde Tools')"
pruefe "kaufmännisches Und wird gequotet" '"Interne Tools & Dienste"' "$(env_quote 'Interne Tools & Dienste')"
pruefe "Dollar wird escaped"              '"a\$b"'                   "$(env_quote 'a$b')"
pruefe "leerer Wert bleibt leer"          ""                         "$(env_quote '')"
for WERT in 'Interne Tools & Dienste' 'a$b`c"d' "O'Brien GmbH" 'kunde.de'; do
  pruefe "Rundlauf: $WERT" "$WERT" "$(env_unquote "$(env_quote "$WERT")")"
done

printf 'A=eins\nB="zwei drei"\n# C=kommentar\n' > "$TMP/probe.env"
pruefe "env_wert liest A"            "eins"      "$(env_wert "$TMP/probe.env" A)"
pruefe "env_wert entquotet B"        "zwei drei" "$(env_wert "$TMP/probe.env" B)"
pruefe "env_wert ignoriert Kommentar" ""         "$(env_wert "$TMP/probe.env" C)"
pruefe "env_wert ohne Datei"          ""         "$(env_wert "$TMP/gibtsnicht" A)"

# --- 4. .env-Rendering --------------------------------------------------------------------------

echo "== .env rendern"
OPT_DOMAIN="kunde.de"; OPT_ACME_EMAIL="it@kunde.de"
OPT_BRAND_NAME="Kunde Tools"; OPT_BRAND_WORDMARK="kunde"
OPT_BRAND_TAGLINE="Interne Tools & Dienste"
OPT_ADMIN_EMAIL="admin@kunde.de"; OPT_ADMIN_PASSWORT="GeheimGeheim12345678"
env_werte_vorbereiten
ZIEL="$TMP/.env"
env_rendern "$REPO/.env.example" "$ZIEL"

LEER=""
for SCHLUESSEL in $ENV_PFLICHT; do
  [ -n "$(env_wert "$ZIEL" "$SCHLUESSEL")" ] || LEER="$LEER $SCHLUESSEL"
done
pruefe "alle Pflichtschlüssel gefüllt" "" "$LEER"

FEHLT=""
for SCHLUESSEL in $ENV_OPTIONAL; do
  grep -q "^${SCHLUESSEL}=" "$ZIEL" || FEHLT="$FEHLT $SCHLUESSEL"
done
pruefe "alle optionalen Schlüssel vorhanden" "" "$FEHLT"
pruefe "optionale Schlüssel sind leer" "" "$(env_wert "$ZIEL" ANTHROPIC_API_KEY)"

pruefe "DOMAIN übernommen"        "kunde.de"                  "$(env_wert "$ZIEL" DOMAIN)"
pruefe "BRAND_TAGLINE übernommen" "Interne Tools & Dienste"   "$(env_wert "$ZIEL" BRAND_TAGLINE)"
pruefe "Admin-E-Mail übernommen"  "admin@kunde.de"            "$(env_wert "$ZIEL" AUTHENTIK_BOOTSTRAP_EMAIL)"

KEY="$(env_wert "$ZIEL" DOKU_ENCRYPTION_KEY)"
pruefe "DOKU_ENCRYPTION_KEY hat 64 Zeichen" 64 "${#KEY}"
case "$KEY" in
  *[!0-9a-f]*) nok "DOKU_ENCRYPTION_KEY ist reines Hex" ;;
  *)           ok  "DOKU_ENCRYPTION_KEY ist reines Hex" ;;
esac
PGP="$(env_wert "$ZIEL" PG_PASS)"
pruefe "PG_PASS hat 32 Zeichen" 32 "${#PGP}"
case "$PGP" in
  *[!A-Za-z0-9]*) nok "PG_PASS ohne Sonderzeichen" ;;
  *)              ok  "PG_PASS ohne Sonderzeichen" ;;
esac
pruefe_wahr "env_pflicht_pruefen ist zufrieden" env_pflicht_pruefen "$ZIEL"

# Die erzeugte Datei muss sich von bash einlesen lassen — scripts/ci.sh, scripts/backup.sh und
# update.sh tun genau das. Ohne Quoting scheitert das an BRAND_TAGLINE.
pruefe_wahr "erzeugte .env ist von bash lesbar" bash -c "set -a; . '$ZIEL'; set +a"
GELESEN="$(bash -c "set -a; . '$ZIEL'; set +a; printf '%s' \"\$BRAND_TAGLINE\"")"
pruefe "bash liest BRAND_TAGLINE vollständig" "Interne Tools & Dienste" "$GELESEN"

# --- 5. Idempotenz des Renderings ------------------------------------------------------------------

echo "== .env idempotent"
VORHER_PG="$PGP"
VORHER_KEY="$KEY"
VORHER_ZEILEN="$(wc -l < "$ZIEL" | tr -d '[:space:]')"
OPT_DOMAIN="anders.de"; OPT_ADMIN_PASSWORT="NeuesPasswort999"
env_werte_vorbereiten
env_rendern "$REPO/.env.example" "$ZIEL"
pruefe "PG_PASS unverändert"            "$VORHER_PG"  "$(env_wert "$ZIEL" PG_PASS)"
pruefe "DOKU_ENCRYPTION_KEY unverändert" "$VORHER_KEY" "$(env_wert "$ZIEL" DOKU_ENCRYPTION_KEY)"
pruefe "DOMAIN unverändert"             "kunde.de"    "$(env_wert "$ZIEL" DOMAIN)"
pruefe "Admin-Passwort unverändert"     "GeheimGeheim12345678" "$(env_wert "$ZIEL" AUTHENTIK_BOOTSTRAP_PASSWORD)"
pruefe "Zeilenzahl unverändert"         "$VORHER_ZEILEN" "$(wc -l < "$ZIEL" | tr -d '[:space:]')"

# Fehlende Schlüssel werden ergänzt, vorhandene bleiben stehen.
grep -v '^STATUS_SMTP_HOST=' "$ZIEL" > "$TMP/.env.kurz" && mv "$TMP/.env.kurz" "$ZIEL"
env_rendern "$REPO/.env.example" "$ZIEL"
pruefe_wahr "fehlender Schlüssel wird ergänzt" grep -q '^STATUS_SMTP_HOST=' "$ZIEL"

# --- 6. Argumente ------------------------------------------------------------------------------------

echo "== Argumente"
args_parsen --domain kunde.de --acme-email it@kunde.de --brand-name "Kunde Tools" \
            --brand-wordmark kunde --admin-email admin@kunde.de --demo --yes --keep-extra
pruefe "--domain"         "kunde.de"    "$OPT_DOMAIN"
pruefe "--brand-name"     "Kunde Tools" "$OPT_BRAND_NAME"
pruefe "--admin-email"    "admin@kunde.de" "$OPT_ADMIN_EMAIL"
pruefe "--demo"           "1" "$OPT_DEMO"
pruefe "--yes"            "1" "$OPT_JA"
pruefe "--keep-extra"     "1" "$OPT_EXTRA_BEHALTEN"
pruefe "--check nicht gesetzt" "0" "$OPT_NUR_PRUEFEN"

args_parsen --domain=mit-gleich.de --brand-tagline="Tools & mehr"
pruefe "--domain=wert"        "mit-gleich.de" "$OPT_DOMAIN"
pruefe "--brand-tagline=wert" "Tools & mehr"  "$OPT_BRAND_TAGLINE"

args_parsen --check
pruefe "--check" "1" "$OPT_NUR_PRUEFEN"

pruefe_falsch "unbekannte Option meldet Fehler" args_parsen --gibtsnicht
args_parsen --gibtsnicht 2>/dev/null
pruefe "Fehlertext genannt" "Unbekannte Option: --gibtsnicht" "$ARGS_FEHLER"
pruefe_falsch "Option ohne Wert meldet Fehler" args_parsen --domain

echo "== Domainprüfung"
pruefe_wahr   "kunde.de"            domain_pruefen "kunde.de"
pruefe_wahr   "tools.kunde.co.uk"   domain_pruefen "tools.kunde.co.uk"
pruefe_falsch "https://kunde.de"    domain_pruefen "https://kunde.de"
pruefe_falsch "kunde.de/pfad"       domain_pruefen "kunde.de/pfad"
pruefe_falsch "ohne Punkt"          domain_pruefen "localhost"
pruefe_falsch "leer"                domain_pruefen ""

# --- 7. Preflight mit Stubs ---------------------------------------------------------------------------

echo "== Preflight (gestubbt)"
export FAKE_PORTS_BELEGT=""
pruefe_wahr "Port 80 frei"  port_frei 80
export FAKE_PORTS_BELEGT="80 443"
pruefe_falsch "Port 80 belegt" port_frei 80
export FAKE_COMPOSE_PS=""
pruefe_falsch "pruefe_ports meldet Konflikt" pruefe_ports
export FAKE_COMPOSE_PS="caddy running"
pruefe_wahr "eigener laufender caddy ist kein Konflikt" pruefe_ports
export FAKE_PORTS_BELEGT="" FAKE_COMPOSE_PS=""

export FAKE_DOCKER_VERSION="27.1.1"
pruefe_wahr "pruefe_docker mit 27.1.1" pruefe_docker
export FAKE_DOCKER_VERSION="23.0.9"
pruefe_falsch "pruefe_docker mit 23.0.9" pruefe_docker
export FAKE_DOCKER_VERSION="27.1.1"

export FAKE_LOKALE_IP="10.0.0.5" FAKE_PUBLIC_IP="203.0.113.7"
export FAKE_DNS_IP="203.0.113.7"
pruefe_wahr "DNS zeigt auf die öffentliche Adresse" pruefe_dns "kunde.de"
export FAKE_DNS_IP="10.0.0.5"
pruefe_wahr "DNS zeigt auf eine lokale Adresse" pruefe_dns "kunde.de"
export FAKE_DNS_IP="198.51.100.9"
pruefe_falsch "DNS zeigt woandershin" pruefe_dns "kunde.de"
export FAKE_DNS_IP=""
pruefe_falsch "DNS löst gar nicht auf" pruefe_dns "kunde.de"

# Netz-Segmentierung (docs/betrieb/netze.md): alle Stack-Netze legt compose an, keines ist extern —
# install.sh legt kein Netz mehr an (früher das externe „web"; netz_anlegen ist deshalb entfallen).
export DOCKER_LOG="$TMP/docker.log"
pruefe "install.sh legt kein Docker-Netz an" "0" "$(grep -cE 'network create|netz_anlegen' "$REPO/install.sh")"
pruefe "docker-compose.yml deklariert kein externes Netz" "0" \
       "$(sed -n '/^networks:/,/^[a-z]/p' "$REPO/docker-compose.yml" | grep -c 'external:')"

# --- 8. Cron ---------------------------------------------------------------------------------------

echo "== Cron"
export FAKE_CRONTAB="$TMP/crontab"
rm -f "$FAKE_CRONTAB"
cron_eintragen "15 3 * * *" "/opt/stack/scripts/backup.sh" >/dev/null
pruefe "erster Eintrag" "1" "$(grep -c 'backup.sh' "$FAKE_CRONTAB")"
cron_eintragen "15 3 * * *" "/opt/stack/scripts/backup.sh" >/dev/null
pruefe "zweiter Lauf legt nichts doppelt an" "1" "$(grep -c 'backup.sh' "$FAKE_CRONTAB")"
cron_eintragen "30 4 1 * *" "/opt/stack/scripts/backup-restore-test.sh" >/dev/null
pruefe "zweiter, anderer Eintrag" "2" "$(grep -c 'scripts/' "$FAKE_CRONTAB")"
pruefe "keine Leerzeile in der crontab" "0" "$(grep -c '^$' "$FAKE_CRONTAB")"

# --- 9. Blueprints ------------------------------------------------------------------------------------

echo "== Blueprint-Reihenfolge"
mkdir -p "$TMP/bp"
for DATEI in access-control.yaml dashboard-forward-auth.yaml zusatz.yaml; do : > "$TMP/bp/$DATEI"; done
pruefe "feste Reihenfolge, fehlende übersprungen, Zusatz hinten" \
       "dashboard-forward-auth.yaml access-control.yaml zusatz.yaml" \
       "$(blueprint_dateien "$TMP/bp" | tr '\n' ' ' | sed 's/ $//')"
mkdir -p "$TMP/bp-leer"
pruefe "leeres Verzeichnis ergibt nichts" "" "$(blueprint_dateien "$TMP/bp-leer")"
# Die Reihenfolge der Spec muss zu den Dateien im Repo passen (bis auf auth-hardening.yaml,
# das parallel entsteht).
for DATEI in dashboard-forward-auth.yaml access-control.yaml emha-branding.yaml; do
  pruefe_wahr "$DATEI liegt im Repo" test -f "$REPO/authentik/blueprints/$DATEI"
done

# --- 10. Dienstauswahl beim Update -----------------------------------------------------------------------

echo "== Dienste aus geänderten Verzeichnissen"
pruefe "sites wird zu sites-gateway" "sites-gateway" "$(dienst_fuer_verzeichnis sites)"
pruefe "doku bleibt doku"            "doku"          "$(dienst_fuer_verzeichnis doku)"
pruefe "Auswahl aus einer Änderungsliste" "doku sites-gateway" \
       "$(printf 'caddy\ndocs\ndoku\nsites\n' | dienste_aus_bereichen)"
pruefe "Verzeichnisse ohne Dockerfile fallen raus" "" \
       "$(printf 'docs\nscripts\n' | dienste_aus_bereichen)"

echo "== Postgres-Erweiterungen"
pruefe "know braucht pg_trgm" "pg_trgm" "$(erweiterungen_fuer know)"
pruefe "doku braucht keine"   ""        "$(erweiterungen_fuer doku)"
pruefe "Variablenname doku"   "DOKU_PG_PASS" "$(db_passwort_variable doku)"
pruefe "Variablenname profile" "PROFILE_PG_PASS" "$(db_passwort_variable profile)"

# --- 10b. Rolle und Datenbank anlegen (Audit 2026-09-21, M2/N9) --------------------------------------------
# Das Rollenpasswort darf weder im argv eines docker-Aufrufs stehen (DOCKER_LOG) noch darf ein
# PGPASSWORD mitgegeben werden; das CREATE ROLE muss über stdin kommen und die Sitzung das
# Statement-Logging abschalten.

echo "== Rolle und Datenbank anlegen"
export FAKE_PSQL_STDIN="$TMP/psql-stdin.sql" FAKE_PG_ROLLE="" FAKE_PG_DB="1"
: > "$DOCKER_LOG"; : > "$FAKE_PSQL_STDIN"
AUSGABE="$(db_anlegen doku 'Geheim0815xyz')"
pruefe_wahr   "CREATE ROLE kommt über stdin"         grep -q "^CREATE ROLE \"doku\" LOGIN PASSWORD 'Geheim0815xyz';\$" "$FAKE_PSQL_STDIN"
pruefe_wahr   "Fehler-Statements werden nicht geloggt" grep -q "^SET log_min_error_statement = 'panic';\$" "$FAKE_PSQL_STDIN"
pruefe_wahr   "Statement-Logging aus"                grep -q "^SET log_statement = 'none';\$" "$FAKE_PSQL_STDIN"
pruefe_wahr   "psql zeigt keine Statement-Zeile an"  grep -q '^\\set VERBOSITY terse$' "$FAKE_PSQL_STDIN"
pruefe_falsch "Passwort steht in keinem docker-argv" grep -q "Geheim0815xyz" "$DOCKER_LOG"
pruefe_falsch "kein PGPASSWORD im docker-argv"       grep -q "PGPASSWORD" "$DOCKER_LOG"
pruefe_wahr   "psql läuft im Container ohne TTY"     grep -q "^compose exec -T postgresql psql -U authentik" "$DOCKER_LOG"
pruefe_wahr   "Meldung: Rolle angelegt"              grep -q "doku: Rolle angelegt" <<<"$AUSGABE"
pruefe_wahr   "Meldung: Datenbank vorhanden"         grep -q "doku: Datenbank vorhanden" <<<"$AUSGABE"

export FAKE_PG_ROLLE="1"
: > "$DOCKER_LOG"; : > "$FAKE_PSQL_STDIN"
AUSGABE="$(db_anlegen doku 'Geheim0815xyz')"
pruefe "vorhandene Rolle: kein CREATE ROLE"          "" "$(cat "$FAKE_PSQL_STDIN")"
pruefe_wahr "Meldung: Rolle vorhanden"               grep -q "doku: Rolle vorhanden" <<<"$AUSGABE"

export FAKE_PG_ROLLE="" FAKE_PG_DB=""
: > "$DOCKER_LOG"; : > "$FAKE_PSQL_STDIN"
db_anlegen know "O'Brien" >/dev/null
pruefe_wahr "Anführungszeichen im Passwort verdoppelt" grep -q "PASSWORD 'O''Brien';\$" "$FAKE_PSQL_STDIN"
pruefe_wahr "Datenbank wird angelegt"                  grep -q "CREATE DATABASE know OWNER know" "$DOCKER_LOG"
pruefe_wahr "know bekommt pg_trgm"                     grep -q 'CREATE EXTENSION IF NOT EXISTS "pg_trgm"' "$DOCKER_LOG"
export FAKE_PSQL_STDIN="" FAKE_PG_ROLLE="" FAKE_PG_DB=""

# --- 11. caddy/extra ------------------------------------------------------------------------------------

echo "== caddy/extra leeren"
mkdir -p "$TMP/stack/caddy/extra"
: > "$TMP/stack/caddy/extra/alte-kante.Caddyfile"
: > "$TMP/stack/caddy/extra/README.md"
extra_caddyfiles_entfernen "$TMP/stack" >/dev/null
pruefe_falsch "Caddyfile ist weg"  test -f "$TMP/stack/caddy/extra/alte-kante.Caddyfile"
pruefe_wahr   "README bleibt"      test -f "$TMP/stack/caddy/extra/README.md"
pruefe_wahr   "zweiter Lauf ist harmlos" extra_caddyfiles_entfernen "$TMP/stack"
pruefe_wahr   "fehlendes Verzeichnis ist harmlos" extra_caddyfiles_entfernen "$TMP/gibtsnicht"

# --- 12. frage mit --yes ------------------------------------------------------------------------------

echo "== frage mit --yes"
OPT_JA=1
pruefe "--yes nimmt die Vorgabe ohne Terminal" "Interne Tools & Dienste" "$(frage "Untertitel" "Interne Tools & Dienste" </dev/null)"
pruefe_falsch "--yes ohne Vorgabe bricht ohne Terminal ab" bash -c 'source "$REPO/scripts/install/lib.sh"; OPT_JA=1; frage "Domain" </dev/null'
OPT_JA=0
pruefe_falsch "ohne --yes und ohne Terminal: Abbruch" bash -c 'source "$REPO/scripts/install/lib.sh"; OPT_JA=0; frage "Untertitel" "x" </dev/null'

# --- Ergebnis ---------------------------------------------------------------------------------------------

echo ""
if [ "$FEHLER" -eq 0 ]; then
  echo "Installer-Tests: $ANZAHL Prüfungen, alle grün."
  exit 0
fi
echo "Installer-Tests: $ANZAHL Prüfungen, $FEHLER fehlgeschlagen." >&2
exit 1
