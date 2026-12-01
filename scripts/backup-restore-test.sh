#!/bin/bash
# Dokumentierter Restore-Test (Masterplan Kap. 159). Ein Backup, das nie zurückgespielt wurde,
# ist kein Backup — dieses Skript spielt jeden Dump des jüngsten Nachtbackups in eine
# Wegwerf-Datenbank ein, zählt Zeilen und wirft sie danach wieder weg. Zusätzlich läuft die
# Umfangsprüfung aus scripts/backup-scope-check.sh mit, damit nicht irgendwann etwas Neues
# still am Backup vorbeiläuft.
#
# Die Produktivdaten werden nicht angefasst: eigene Datenbanknamen mit Präfix restoretest_,
# die am Ende (auch bei Abbruch, per trap) wieder verschwinden.
#
# Aufruf: scripts/backup-restore-test.sh [Backup-Verzeichnis]
# Ohne Argument wird das jüngste vollständige Nachtbackup genommen.
# Cron: 0 4 1 * * root /opt/stack/scripts/backup-restore-test.sh >> /var/log/stack-restore-test.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_ROOT=/opt/backups
PREFIX=restoretest_
FEHLER=0

# shellcheck disable=SC1091
source scripts/backup-scope.sh
# .env wird hier seit 2026-09-21 nicht mehr geladen: das einzige, was daraus gebraucht wurde, war
# PG_PASS für `docker exec -e PGPASSWORD=…` — siehe psql_exec unten.

# Nur die von backup.sh erzeugten Zeitstempel-Verzeichnisse kommen in Frage. Ein schlichtes
# "ls | tail -1" würde die von Hand angelegten Ordner (pre-migration-…, authentik-pre-…) erwischen,
# die absichtlich nur Teilstände enthalten — der Test hätte dann etwas geprüft, das im Ernstfall
# gar nicht benutzt wird.
EIGENES_ZIEL=0
if [ $# -ge 1 ]; then
  EIGENES_ZIEL=1
  LATEST="${1%/}"
else
  LATEST="$(find "$BACKUP_ROOT" -maxdepth 1 -mindepth 1 -type d -regextype posix-extended \
    -regex '.*/[0-9]{8}-[0-9]{6}' | sort | tail -1)"
fi
[ -n "$LATEST" ] && [ -d "$LATEST" ] || { echo "FEHLER: kein Nachtbackup unter $BACKUP_ROOT gefunden"; exit 1; }

ALTER_STUNDEN=$(( ( $(date +%s) - $(stat -c %Y "$LATEST") ) / 3600 ))
echo "Backup:  $LATEST  (${ALTER_STUNDEN} h alt, $(du -sh "$LATEST" | cut -f1))"
if [ "$ALTER_STUNDEN" -gt 48 ]; then
  echo "FEHLER: jüngstes Backup ist älter als 48 h — läuft der Cron-Job noch?"
  FEHLER=1
fi
echo

# Kein zusätzliches -c hier: sobald psql ein -c bekommt, liest es stdin nicht mehr — und genau
# über stdin läuft weiter unten das Einspielen der Dumps.
# Kein PGPASSWORD: psql läuft im Container über den Unix-Socket (pg_hba "trust" im offiziellen
# Image). `-e PGPASSWORD=<wert>` stand bis 2026-09-21 host-weit lesbar im argv (Audit N9).
psql_exec() { docker exec -i stack-postgresql-1 psql -U authentik -v ON_ERROR_STOP=1 "$@"; }

# Exakte Summe aller Zeilen einer Datenbank. Bewusst nicht über pg_stat_user_tables.n_live_tup:
# das ist nur eine Schätzung aus der letzten ANALYSE und lag hier für profile bei 1, obwohl die
# Tabelle tatsächlich leer ist — der Restore-Test hätte deshalb dauerhaft Fehlalarm geschlagen.
# query_to_xml führt pro Tabelle ein echtes count(*) aus, ohne dass man dynamisches SQL braucht.
zeilen_gesamt() {
  psql_exec -d "$1" -Atc "SELECT coalesce(sum(cnt),0)::bigint FROM (
      SELECT (xpath('/row/c/text()', query_to_xml(
                format('SELECT count(*) AS c FROM %I.%I', schemaname, relname), false, true, '')))[1]::text::bigint AS cnt
      FROM pg_stat_user_tables) t"
}

aufraeumen() {
  for db in $BACKUP_DATABASES; do
    psql_exec -d postgres -qc "DROP DATABASE IF EXISTS ${PREFIX}${db}" >/dev/null 2>&1 || true
  done
}
trap aufraeumen EXIT

# ------------------------------------------------------------------ 1. Umfang
echo "== Umfang: nichts Neues am Backup vorbei =="
scripts/backup-scope-check.sh || FEHLER=1
echo

# ------------------------------------------------------------------ 2. Dateien im Backup
echo "== Dateien im Backup =="
for db in $BACKUP_DATABASES; do
  f="$LATEST/${db}.sql.gz"
  if gzip -t "$f" 2>/dev/null; then echo "   ok      ${db}.sql.gz ($(du -h "$f" | cut -f1))"
  else echo "   FEHLER  ${db}.sql.gz fehlt oder ist beschädigt"; FEHLER=1; fi
done
for vol in $BACKUP_VOLUMES; do
  f="$LATEST/${vol}.tar.gz"
  if tar tzf "$f" >/dev/null 2>&1; then echo "   ok      ${vol}.tar.gz ($(du -h "$f" | cut -f1))"
  else echo "   FEHLER  ${vol}.tar.gz fehlt oder ist beschädigt"; FEHLER=1; fi
done
# Ohne die Rollen aus globals.sql.gz lässt sich auf einem frischen Cluster kein einziger Dump
# einspielen (jeder enthält "OWNER TO <rolle>", aber keine Rollendefinition).
if gzip -t "$LATEST/globals.sql.gz" 2>/dev/null; then
  FEHLENDE_ROLLEN=""
  LIVE_ROLLEN="$(psql_exec -d postgres -Atc "SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT LIKE 'pg\\_%' ORDER BY 1")"
  for rolle in $LIVE_ROLLEN; do
    gunzip -c "$LATEST/globals.sql.gz" | grep -qE "^CREATE ROLE $rolle;" || FEHLENDE_ROLLEN="$FEHLENDE_ROLLEN $rolle"
  done
  if [ -n "$FEHLENDE_ROLLEN" ]; then
    echo "   FEHLER  globals.sql.gz fehlen Rollen:$FEHLENDE_ROLLEN"
    FEHLER=1
  else
    echo "   ok      globals.sql.gz enthält alle Login-Rollen ($(tr '\n' ' ' <<<"$LIVE_ROLLEN"))"
  fi
else
  echo "   FEHLER  globals.sql.gz fehlt — ohne die Rollen lässt sich kein Dump einspielen"
  FEHLER=1
fi
if tar tzf "$LATEST/stack-config.tar.gz" "$(basename "$PWD")/.env" >/dev/null 2>&1; then
  echo "   ok      stack-config.tar.gz enthält .env (ohne DOKU_ENCRYPTION_KEY wäre jedes"
  echo "           verschlüsselte Kundenpasswort dauerhaft unlesbar)"
else
  echo "   FEHLER  stack-config.tar.gz fehlt oder enthält kein .env"
  FEHLER=1
fi
echo

# ------------------------------------------------------------------ 3. Echter Restore
echo "== Restore in Wegwerf-Datenbanken =="
for db in $BACKUP_DATABASES; do
  ziel="${PREFIX}${db}"
  psql_exec -d postgres -qc "DROP DATABASE IF EXISTS $ziel" -c "CREATE DATABASE $ziel" >/dev/null 2>&1
  if ! gunzip -c "$LATEST/${db}.sql.gz" | psql_exec -d "$ziel" -q >/dev/null 2>&1; then
    echo "   FEHLER  $db ließ sich nicht einspielen"
    FEHLER=1
    continue
  fi
  psql_exec -d "$ziel" -qc "ANALYZE" >/dev/null
  tabellen="$(psql_exec -d "$ziel" -Atc "SELECT count(*) FROM pg_stat_user_tables")"
  zeilen="$(zeilen_gesamt "$ziel")"
  gross="$(psql_exec -d "$ziel" -Atc "SELECT coalesce(string_agg(relname||'='||n_live_tup, ', '),'') FROM (SELECT relname, n_live_tup FROM pg_stat_user_tables ORDER BY n_live_tup DESC LIMIT 4) t")"
  # Maßstab ist der laufende Betrieb, nicht eine feste Zahl: profile ist heute legitim leer
  # (noch hat niemand ein Profil ausgefüllt) — das darf keinen Fehlalarm auslösen. Ein Backup
  # ist dann verdächtig, wenn im Betrieb Daten liegen und im Restore keine ankommen.
  live="$(zeilen_gesamt "$db")"
  if [ "$tabellen" -eq 0 ]; then
    echo "   FEHLER  $db: keine einzige Tabelle wiederhergestellt"
    FEHLER=1
  elif [ "$live" -gt 0 ] && [ "$zeilen" -eq 0 ]; then
    echo "   FEHLER  $db: $tabellen Tabellen, aber 0 Zeilen — im Betrieb liegen $live"
    FEHLER=1
  elif [ "$live" -gt 0 ] && [ "$zeilen" -lt $(( live / 2 )) ]; then
    echo "   FEHLER  $db: nur $zeilen von $live Zeilen — das Backup hinkt dem Betrieb deutlich hinterher"
    FEHLER=1
  elif [ "$live" -eq 0 ]; then
    echo "   ok      $db: $tabellen Tabellen, im Betrieb ebenfalls leer"
  else
    echo "   ok      $db: $tabellen Tabellen, $zeilen Zeilen  [$gross]"
  fi
done
echo

# ------------------------------------------------------------------ 4. Fachliche Stichproben doku
echo "== Stichproben doku (die eigentlichen Kundendaten) =="
for tabelle in customers general_devices schema_migrations; do
  n="$(psql_exec -d "${PREFIX}doku" -Atc "SELECT count(*) FROM $tabelle" 2>/dev/null || echo FEHLER)"
  # Maßstab ist wie oben der laufende Betrieb: ohne erfasste Geräte ist general_devices legitim
  # leer (Fehlalarm am 2026-12-01). Lässt sich der Betrieb nicht lesen, gilt leer als Fehler.
  live="$(psql_exec -d doku -Atc "SELECT count(*) FROM $tabelle" 2>/dev/null || echo FEHLER)"
  if [ "$n" = "FEHLER" ]; then
    echo "   FEHLER  $tabelle fehlt nach dem Restore oder ist nicht lesbar"
    FEHLER=1
  elif [ "$n" -eq 0 ] && [ "$live" != "0" ]; then
    echo "   FEHLER  $tabelle ist nach dem Restore leer — im Betrieb liegen $live Zeilen"
    FEHLER=1
  elif [ "$n" -eq 0 ]; then
    echo "   ok      $tabelle: im Betrieb ebenfalls leer"
  else
    echo "   ok      $tabelle = $n"
  fi
done

# Die Feldverschlüsselung muss den Restore überleben: ein Passwortfeld muss weiterhin als
# "<keyId>:<base64>" dastehen (siehe doku/crypto-fields.js). Stünde dort Klartext, enthielte
# jedes Backup die Kundenpasswörter offen — genau das, was die Feldverschlüsselung verhindern soll.
CHIFFRAT=""
for tabelle in it_users general_devices access_credentials; do
  CHIFFRAT="$(psql_exec -d "${PREFIX}doku" -Atc \
    "SELECT passwort FROM $tabelle WHERE passwort IS NOT NULL AND passwort <> '' LIMIT 1" 2>/dev/null || true)"
  [ -n "$CHIFFRAT" ] && break
done
if [ -z "$CHIFFRAT" ]; then
  echo "   hinweis keine gespeicherten Zugangsdaten im Bestand — Verschlüsselungsprüfung übersprungen"
elif grep -qE '^v[0-9]+:[A-Za-z0-9+/=]+$' <<<"$CHIFFRAT"; then
  echo "   ok      Zugangsdaten liegen im Backup verschlüsselt vor (Format v<n>:<base64>)"
else
  echo "   FEHLER  ein Passwortfeld im Backup sieht nicht nach Chiffrat aus"
  FEHLER=1
fi
echo

aufraeumen
trap - EXIT
echo "Wegwerf-Datenbanken entfernt."

if [ "$FEHLER" -ne 0 ]; then
  echo "$(date -Iseconds) RESTORE-TEST FEHLGESCHLAGEN"
  # Ein Fehlschlag stand bisher nur im Protokoll und fiel niemandem auf. Der Regellauf (ohne
  # Argument, also gegen das jüngste Nachtbackup) meldet ihn deshalb an den Heartbeat-Monitor
  # „Tägliches Backup“ — der wird rot und alarmiert, das nächste gelungene Nachtbackup setzt ihn
  # zurück. Best effort wie in backup.sh; ein Lauf gegen ein benanntes Verzeichnis meldet nichts.
  if [ "$EIGENES_ZIEL" -eq 0 ]; then
    STACK_DIR="$PWD"
    # shellcheck disable=SC1091
    source scripts/backup-heartbeat.sh
    status_heartbeat fail "Restore-Test fehlgeschlagen, siehe /var/log/stack-restore-test.log"
  fi
  exit 1
fi
echo "$(date -Iseconds) Restore-Test erfolgreich"
