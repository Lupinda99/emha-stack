#!/bin/bash
# Zweite Off-Site-Kopie: das jüngste vollständige Nachtbackup verschlüsselt in einen Objektspeicher
# außerhalb hochladen (2026-12-16; anfangs ein Bucket bei Oracle Cloud, Frankfurt). Ergänzt das
# Abholmodell aus scripts/backup-offsite.sh — der Abholrechner steht beim Betreiber und schützt
# nicht gegen Brand oder Diebstahl dort.
#
# Hochgeladen wird über eine Upload-Adresse, die NUR schreiben darf (bei Oracle eine
# "Pre-Authenticated Request" mit "Permit object writes"): dieser Server kann die Kopien damit
# weder lesen noch auflisten noch löschen. Gegen Überschreiben schützt die Versionierung des
# Buckets, das Aufräumen alter Stände ist Sache des Speichers (Lebenszyklus-Regel dort), nicht
# dieses Skripts.
#
# Verschlüsselt wird wie beim Abholmodell mit dem öffentlichen GPG-Schlüssel
# /opt/backups/.offsite/recipient.asc; entschlüsseln kann nur der Betreiber.
#
# Einrichtung: die Upload-Adresse (endet auf /o/) als einzige Zeile in
#   /opt/backups/.offsite/push-url   (Rechte 600)
# Ohne diese Datei tut das Skript nichts. backup.sh ruft es am Ende auf; ein Fehlschlag hier lässt
# das Backup nie scheitern, er steht als WARNUNG im Protokoll.
#
# Aufruf: backup-offsite-push.sh [<name>]     (ohne Name: jüngstes vollständiges Nachtbackup)
set -euo pipefail
umask 077

BACKUP_ROOT="${BACKUP_ROOT:-/opt/backups}"
WORK="$BACKUP_ROOT/.offsite"
RECIPIENT="$WORK/recipient.asc"
URL_FILE="$WORK/push-url"
MARKER="$WORK/last-pushed"

fail() { echo "FEHLER: $*" >&2; exit 1; }

[ -s "$URL_FILE" ] || { echo "Off-Site-Upload nicht eingerichtet ($URL_FILE fehlt)"; exit 0; }
[ -f "$RECIPIENT" ] || fail "kein Empfängerschlüssel unter $RECIPIENT"
URL="$(head -n1 "$URL_FILE" | tr -d '\r\n ')"
[[ "$URL" =~ ^https://[^[:space:]]+/$ ]] || fail "Upload-Adresse muss mit https:// beginnen und auf / enden"

NAME="${1:-}"
if [ -z "$NAME" ]; then
  for d in $(find "$BACKUP_ROOT" -maxdepth 1 -mindepth 1 -type d -regextype posix-extended \
      -regex '.*/[0-9]{8}-[0-9]{6}' -printf '%f\n' | sort -r); do
    if [ -e "$BACKUP_ROOT/$d/.complete" ]; then NAME="$d"; break; fi
  done
fi
[[ "$NAME" =~ ^[0-9]{8}-[0-9]{6}$ ]] && [ -d "$BACKUP_ROOT/$NAME" ] || fail "kein vollständiges Nachtbackup gefunden"

if [ -s "$MARKER" ] && [ "$(cut -d' ' -f2 "$MARKER")" = "$NAME" ]; then
  echo "UPTODATE $NAME"
  exit 0
fi

# Eigene Zwischendatei (push-…), damit sich Upload und Abholung nicht in die Quere kommen.
OUT="$WORK/push-$NAME.tar.gpg"
GNUPGHOME="$(mktemp -d)"
export GNUPGHOME
trap 'rm -rf "$GNUPGHOME" "$OUT" "$OUT.sha256"' EXIT
tar -C "$BACKUP_ROOT" -cf - "$NAME" \
  | gpg --batch --yes --quiet --trust-model always --compress-algo none \
      --recipient-file "$RECIPIENT" --encrypt --output "$OUT"
SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
BYTES="$(stat -c %s "$OUT")"

# Die Adresse ist ein Geheimnis: nie ins Protokoll, deshalb -sS ohne -v und Fehlertext ohne URL.
CODE="$(curl -sS -o /dev/null -w '%{http_code}' --retry 3 --retry-delay 20 --max-time 1800 \
  -T "$OUT" "${URL}${NAME}.tar.gpg" 2>/dev/null || true)"
[ "$CODE" = "200" ] || fail "Upload von $NAME fehlgeschlagen (HTTP ${CODE:-keine Antwort})"
# Prüfsumme daneben legen: beim Wiederherstellen lässt sich die Kopie ohne diesen Server prüfen.
# Aus einer Datei, nicht aus einer Pipe — der Speicher verlangt eine Längenangabe.
printf '%s  %s.tar.gpg\n' "$SHA" "$NAME" > "$OUT.sha256"
curl -sS -o /dev/null --max-time 60 -T "$OUT.sha256" "${URL}${NAME}.tar.gpg.sha256" 2>/dev/null || true

echo "$(date -Iseconds) $NAME $SHA $BYTES" > "$MARKER"
echo "OK $NAME ($BYTES Bytes)"
