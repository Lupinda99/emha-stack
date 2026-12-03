#!/bin/bash
# Erstinstallation des Stacks auf einem frischen Ubuntu-24.04-Server (Spec §1:
# docs/superpowers/specs/2026-09-18-installer-design.md). Als root im geklonten Repo aufrufen.
#
#   ./install.sh                  interaktiv (fragt Domain, Marke, ACME-Mail, Admin-E-Mail)
#   ./install.sh --domain kunde.de --acme-email it@kunde.de --brand-name "Kunde Tools" \
#                --brand-wordmark kunde --admin-email admin@kunde.de [--admin-password …] \
#                [--demo] [--yes] [--keep-extra]
#   ./install.sh --check          nur Voraussetzungen prüfen, nichts ändern
#
# Diese Datei ist bewusst nur die Hülle: Argumente, Reihenfolge, Ausgabe. Die Logik steht in
# scripts/install/lib.sh und wird von scripts/install/test.sh geprüft.
#
# Idempotent: ein zweiter Lauf erkennt .env, Rollen und Cron-Einträge und lässt sie in
# Ruhe. Ein vorhandenes Secret wird nie überschrieben.
set -euo pipefail
cd "$(dirname "$0")"
STACK_DIR="$PWD"

# shellcheck source=scripts/install/lib.sh
source "$STACK_DIR/scripts/install/lib.sh"

hilfe() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

if ! args_parsen "$@"; then
  echo "$ARGS_FEHLER" >&2
  echo "" >&2
  hilfe >&2
  exit 2
fi
if [ "$OPT_HILFE" = "1" ]; then hilfe; exit 0; fi

# --- Eingaben --------------------------------------------------------------------------------
# Ohne --yes und ohne vollständige Optionen wird gefragt (frage aus lib.sh). Ohne Terminal geht das
# nicht, dann müssen alle Werte als Optionen kommen; mit --yes gilt die Vorgabe.

# Eine bereits vorhandene .env liefert die Vorgaben für den zweiten Lauf.
ENV_DATEI="$STACK_DIR/.env"
[ -n "$OPT_DOMAIN" ]         || OPT_DOMAIN="$(env_wert "$ENV_DATEI" DOMAIN)"
[ -n "$OPT_ACME_EMAIL" ]     || OPT_ACME_EMAIL="$(env_wert "$ENV_DATEI" ACME_EMAIL)"
[ -n "$OPT_BRAND_NAME" ]     || OPT_BRAND_NAME="$(env_wert "$ENV_DATEI" BRAND_NAME)"
[ -n "$OPT_BRAND_WORDMARK" ] || OPT_BRAND_WORDMARK="$(env_wert "$ENV_DATEI" BRAND_WORDMARK)"
[ -n "$OPT_BRAND_TAGLINE" ]  || OPT_BRAND_TAGLINE="$(env_wert "$ENV_DATEI" BRAND_TAGLINE)"
[ -n "$OPT_ADMIN_EMAIL" ]    || OPT_ADMIN_EMAIL="$(env_wert "$ENV_DATEI" AUTHENTIK_BOOTSTRAP_EMAIL)"

if [ "$OPT_NUR_PRUEFEN" != "1" ]; then
  [ -n "$OPT_DOMAIN" ]      || OPT_DOMAIN="$(frage "Basisdomain (z. B. kunde.de)")"
  domain_pruefen "$OPT_DOMAIN" || abbruch "\"$OPT_DOMAIN\" ist keine Domain." \
      "Erwartet wird nur der Name, ohne https:// und ohne Pfad, z. B. kunde.de"
  [ -n "$OPT_ACME_EMAIL" ]  || OPT_ACME_EMAIL="$(frage "Kontakt für Let's Encrypt" "it@$OPT_DOMAIN")"
  [ -n "$OPT_BRAND_NAME" ]  || OPT_BRAND_NAME="$(frage "Produktname (Titel, Fußzeilen, PDFs)" "$OPT_DOMAIN")"
  [ -n "$OPT_BRAND_WORDMARK" ] || OPT_BRAND_WORDMARK="$(frage "Kurzform in der Kopfzeile" "${OPT_DOMAIN%%.*}")"
  [ -n "$OPT_BRAND_TAGLINE" ]  || OPT_BRAND_TAGLINE="$(frage "Untertitel auf dem Dashboard" "Interne Tools & Dienste")"
  [ -n "$OPT_ADMIN_EMAIL" ] || OPT_ADMIN_EMAIL="$(frage "E-Mail des ersten Administrators" "$OPT_ACME_EMAIL")"
fi

# --- 1. Preflight ----------------------------------------------------------------------------

schritt "Voraussetzungen prüfen"
PREFLIGHT_HART=0
pruefe_root            || PREFLIGHT_HART=1
pruefe_betriebssystem  || PREFLIGHT_HART=1
pruefe_docker          || PREFLIGHT_HART=1
pruefe_werkzeuge       || PREFLIGHT_HART=1
pruefe_ports           || PREFLIGHT_HART=1
PREFLIGHT_WEICH=0
pruefe_speicher        || PREFLIGHT_WEICH=1
if [ -n "$OPT_DOMAIN" ]; then
  pruefe_dns "$OPT_DOMAIN" || PREFLIGHT_WEICH=1
else
  warnung "Ohne --domain wird das DNS nicht geprüft."
fi

if [ "$PREFLIGHT_HART" != "0" ]; then
  abbruch "Die Voraussetzungen sind nicht erfüllt (siehe die Zeilen mit ! oben)." \
          "Nach dem Beheben erneut mit ./install.sh --check prüfen."
fi
if [ "$OPT_NUR_PRUEFEN" = "1" ]; then
  if [ "$PREFLIGHT_WEICH" != "0" ]; then
    schritt "Prüfung beendet — Pflichtteile in Ordnung, Warnungen oben beachten"
  else
    schritt "Prüfung beendet — alles in Ordnung"
  fi
  exit 0
fi
if [ "$PREFLIGHT_WEICH" != "0" ] && [ "$OPT_JA" != "1" ]; then
  abbruch "Warnungen oben (DNS oder Ausstattung) sind offen." \
          "Mit --yes trotzdem fortfahren, wenn das bewusst so ist."
fi

# --- 2. .env ---------------------------------------------------------------------------------

schritt ".env erzeugen"
ADMIN_PASSWORT_NEU=0
if [ -z "$OPT_ADMIN_PASSWORT" ] && [ -z "$(env_wert "$ENV_DATEI" AUTHENTIK_BOOTSTRAP_PASSWORD)" ]; then
  OPT_ADMIN_PASSWORT="$(secret_alnum 24)"
  ADMIN_PASSWORT_NEU=1
fi
env_werte_vorbereiten
env_rendern "$STACK_DIR/.env.example" "$ENV_DATEI"
env_pflicht_pruefen "$ENV_DATEI" || abbruch "In .env sind Pflichtwerte leer geblieben." \
    "Die fehlenden Zeilen von Hand füllen und ./install.sh erneut aufrufen."
# Dienst-zu-Dienst-Tokens: Ed25519-Paare je App (idempotent, gibt nur Namen aus). Scheitert es,
# laufen die Dienste mit den alten Geheimnissen weiter (docs/betrieb/service-auth.md).
"$STACK_DIR/scripts/secrets/add-service-keys.sh" "$ENV_DATEI" >/dev/null \
  || warnung "Dienstschlüssel nicht erzeugt — später scripts/secrets/add-service-keys.sh aufrufen."
# Rotationsprotokoll (docs/betrieb/secrets.md): Grundstand für jedes gesetzte Geheimnis ohne Eintrag.
# Idempotent; ein zweiter Lauf ändert nichts.
"$STACK_DIR/scripts/secrets/rotation-log.sh" --init --env "$ENV_DATEI" >/dev/null \
  || warnung "Rotationsprotokoll nicht angelegt — später scripts/secrets/rotation-log.sh --init aufrufen."
hinweis "$ENV_DATEI (600), vorhandene Werte unverändert"

set -a
# shellcheck disable=SC1090,SC1091
source "$ENV_DATEI"
set +a

# --- 3. emha-Spezifisches entfernen ------------------------------------------------------------

if [ "$OPT_EXTRA_BEHALTEN" = "1" ]; then
  schritt "caddy/extra bleibt unverändert (--keep-extra)"
else
  schritt "Installationsfremde Caddy-Blöcke entfernen"
  extra_caddyfiles_entfernen "$STACK_DIR"
fi

# --- 4. Host vorbereiten -----------------------------------------------------------------------

schritt "Docker-Netze"
# Die Netze des Stacks (edge, db, auth-db, auth, remote — docs/betrieb/netze.md) legt docker compose
# beim ersten `up` selbst an; keines ist mehr extern deklariert. Das frühere externe Netz „web"
# braucht seit der Netz-Segmentierung (2026-10) niemand mehr.
hinweis "legt docker compose beim Start an (edge, db, auth-db, auth, remote)"

schritt "Verzeichnisse auf dem Host"
for eintrag in $HOST_VERZEICHNISSE; do
  IFS=: read -r pfad modus uid <<<"$eintrag"
  verzeichnis_anlegen "$pfad" "$modus" "${uid:-}"
done
# Bind-Mount von doku (agent/dist:/app/agent-dist:ro). Fehlt das Verzeichnis, legt Docker es als
# root an und doku startet zwar, liefert aber keinen Collector aus.
verzeichnis_anlegen "$STACK_DIR/agent/dist" 755

# --- 5. Bauen, Postgres, Datenbanken -----------------------------------------------------------

schritt "Images bauen (dauert beim ersten Mal 10–20 Minuten)"
# BUILD_ID wie in stack_aktualisieren (scripts/install/lib.sh): Cache-Kennung für ?v=__BUILD__.
# Ohne Git-Stand (Tarball-Installation) setzen die Dockerfiles eine Prüfsumme über public/ ein.
compose build --build-arg "BUILD_ID=$(git rev-parse --short=12 HEAD 2>/dev/null || true)" --build-arg "OS_REFRESH=$(date +%G-%V)"

schritt "Postgres starten"
compose up -d postgresql
warte_auf_gesund postgresql 180 || abbruch "Postgres wurde nicht bereit." \
    "docker compose logs --tail 50 postgresql zeigt die Ursache."

schritt "Rollen, Datenbanken und Erweiterungen"
for app in $PG_APPS; do
  variable="$(db_passwort_variable "$app")"
  db_anlegen "$app" "${!variable}"
done

schritt "Alle Dienste starten"
compose up -d --remove-orphans

# --- 6. Authentik und Blueprints ---------------------------------------------------------------

schritt "Auf authentik warten (bis zu 5 Minuten)"
warte_auf_gesund authentik-server 300 || abbruch "authentik-server wurde nicht bereit." \
    "docker compose logs --tail 80 authentik-server zeigt die Ursache."
warte_auf_gesund authentik-worker 300 || abbruch "authentik-worker wurde nicht bereit." \
    "Ohne den Worker lässt sich kein Blueprint anwenden."

schritt "Blueprints anwenden"
blueprints_anwenden "$STACK_DIR/authentik/blueprints" || abbruch \
    "Mindestens ein Blueprint steht nicht auf 'successful'." \
    "Nach dem Beheben genügt: ./install.sh --yes (der Lauf ist idempotent)."

# --- 7. Bootstrap-Administrator ------------------------------------------------------------------
# Angelegt hat ihn authentik selbst beim ersten Start aus AUTHENTIK_BOOTSTRAP_EMAIL/PASSWORD in
# .env (Schritt 2). Die beiden Variablen wirken NUR bei leerer Datenbank — deshalb hier prüfen,
# statt es zu glauben.

schritt "Administrator prüfen"
if [ "$(psql_super -d authentik -Atc "SELECT 1 FROM authentik_core_user WHERE username = 'akadmin' LIMIT 1")" = "1" ]; then
  hinweis "akadmin ist angelegt"
else
  warnung "Der Benutzer akadmin fehlt. AUTHENTIK_BOOTSTRAP_EMAIL/PASSWORD greifen nur beim"
  warnung "allerersten Start mit leerer Datenbank — hier gab es also schon eine authentik-DB."
  warnung "Nachträglich anlegen: docker compose exec -T authentik-server ak create_admin_group"
  warnung "bzw. ak createsuperuser (braucht ein Terminal)."
fi

# --- 8. Backup-Cron ----------------------------------------------------------------------------

schritt "Backup einrichten"
cron_eintragen "15 3 * * *"   "$STACK_DIR/scripts/backup.sh >> /var/log/stack-backup.log 2>&1"
cron_eintragen "30 4 1 * *"   "$STACK_DIR/scripts/backup-restore-test.sh >> /var/log/stack-restore-test.log 2>&1"
cron_eintragen "35 3 * * 0"   "$STACK_DIR/scripts/images-auffrischen.sh >> /var/log/stack-images.log 2>&1"
cron_eintragen "20 4 * * 0"   "$STACK_DIR/scripts/image-scan.sh >> /var/log/stack-image-scan.log 2>&1"
cron_eintragen "0 5 * * 0"    "$STACK_DIR/scripts/docker-aufraeumen.sh >> /var/log/stack-docker-prune.log 2>&1"

# --- 9. Demo-Daten ------------------------------------------------------------------------------

if [ "$OPT_DEMO" = "1" ]; then
  schritt "Demo-Daten einspielen"
  "$STACK_DIR/scripts/demo/seed-all.sh" || warnung "Mindestens ein Seed schlug fehl (der Stack läuft trotzdem)."
fi

# --- 10. Abschluss ------------------------------------------------------------------------------

# shellcheck disable=SC2153  # DOMAIN kommt aus der oben eingelesenen .env.
gesundheit_pruefen "$DOMAIN" || warnung "Die Gesundheitsprüfung war nicht vollständig grün."

schritt "Fertig"
cat <<ZUSAMMENFASSUNG

  Dashboard      https://$DOMAIN
  Anmeldung      https://auth.$DOMAIN
  Verwaltung     https://auth.$DOMAIN/if/admin/
  Profil         https://profile.$DOMAIN
  Designsystem   https://auth.$DOMAIN/shared/design.html

  Administrator  $AUTHENTIK_BOOTSTRAP_EMAIL (Benutzername: akadmin)
ZUSAMMENFASSUNG

if [ "$ADMIN_PASSWORT_NEU" = "1" ]; then
  cat <<PASSWORT
  Passwort       $AUTHENTIK_BOOTSTRAP_PASSWORD

  Dieses Passwort wird hier zum einzigen Mal angezeigt. Es steht außerdem in .env
  (AUTHENTIK_BOOTSTRAP_PASSWORD, chmod 600) und gilt nur für diesen ersten Start.
PASSWORT
else
  echo "  Passwort       steht in .env als AUTHENTIK_BOOTSTRAP_PASSWORD"
fi

cat <<NAECHSTE

  Nächste Schritte
  1. Anmelden und das Administrator-Passwort ändern, TOTP einrichten.
  2. Benutzer anlegen (https://auth.$DOMAIN/if/admin/) und den Gruppen tool-* zuordnen —
     je Werkzeug eine Gruppe, Mitglieder der Gruppe admins kommen überall hinein.
  3. Marke feinjustieren: BRAND_* in .env, Logo und Favicon unter shared/branding/.
  4. Optionale Schlüssel in .env, danach 'docker compose up -d':
     ANTHROPIC_API_KEY    KI-Funktionen in know und doku (ohne den Schlüssel bleiben sie aus)
     ELEVENLABS_API_KEY   natürliche Stimmen in speak (ohne ihn nur die lokale Piper-Stimme)
     AZURE_SPEECH_*       Alternative dazu
     STATUS_SMTP_*        E-Mail-Alarme der Statusseite
     TICKETS_SMTP_*       Bestätigungs-E-Mails des Service Desks an Melder
     TICKETS_IMAP_*       E-Mail-Eingang des Service Desks (Postfach → Tickets)
     SHARE_SMTP_*         Benachrichtigung bei Download/Upload einer Freigabe
     SMS_GATEWAY_*        SMS-Kanal der RMM-Benachrichtigungen (doku)
  5. Backup: läuft täglich um 03:15 nach /opt/backups, 14 Tage Vorhaltung — ausschließlich auf
     diesem Server. Ein Ziel außerhalb dieser Maschine einrichten, sonst ist ein Totalverlust
     des Servers auch ein Totalverlust der Daten.
  6. Aktualisieren später mit ./update.sh

NAECHSTE
