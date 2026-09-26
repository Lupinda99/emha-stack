#!/bin/bash
# Off-Site-Kopie der Nachtbackups (Gutachten 2026-09-26, Befund 1). Bis dahin lagen alle Kopien
# auf diesem VPS — Totalverlust oder Übernahme des Servers hätte auch die Backups gekostet.
#
# Abholmodell (Pull): ein Rechner außerhalb (anfangs der Windows-PC des Betreibers, Aufgabe
# "emha Offsite-Backup") holt sich das jüngste Nachtbackup ab. Der VPS kann die abgeholten Kopien
# weder löschen noch verändern — genau die Eigenschaft, die eine zweite Kopie gegen Ransomware
# oder einen Angreifer mit root-Rechten hier braucht.
#
# Verschlüsselt wird HIER mit einem öffentlichen GPG-Schlüssel (RECIPIENT unten). Den privaten
# Schlüssel samt Passphrase hat nur der Betreiber; der VPS kann die Kopie also nicht entschlüsseln,
# und wer den Abholrechner stiehlt, auch nicht. Das Archiv enthält stack-config.tar.gz mit .env
# (DOKU_ENCRYPTION_KEY) — ohne diese Verschlüsselung wäre die Feldverschlüsselung in doku mit
# einer gestohlenen Kopie wertlos.
#
# Aufruf ausschließlich als erzwungener Befehl des Abholschlüssels in /root/.ssh/authorized_keys:
#   restrict,command="/opt/stack/scripts/backup-offsite.sh" ssh-ed25519 AAAA… emha-offsite-pull
# Der Schlüssel kann damit nur diese drei Befehle (SSH_ORIGINAL_COMMAND), keine Shell:
#   prepare            jüngstes Nachtbackup verschlüsseln (falls noch nicht), gibt "<name> <sha256> <bytes>"
#                      bzw. "UPTODATE <name>", wenn es schon abgeholt ist
#   get <name>         die verschlüsselte Datei auf stdout
#   confirm <name> <sha256>
#                      Abholer meldet den Hash seiner Kopie; stimmt er, wird die Abholung als
#                      gelungen vermerkt (MARKER, von backup.sh ausgewertet) und die Zwischendatei gelöscht.
set -euo pipefail
umask 077

BACKUP_ROOT=/opt/backups
WORK="$BACKUP_ROOT/.offsite"
RECIPIENT="$WORK/recipient.asc"
MARKER="$WORK/last-confirmed"

fail() { echo "FEHLER: $*" >&2; exit 1; }
valid_name() { [[ "$1" =~ ^[0-9]{8}-[0-9]{6}$ ]] && [ -d "$BACKUP_ROOT/$1" ]; }

read -r -a ARGS <<< "${SSH_ORIGINAL_COMMAND:-$*}"
CMD="${ARGS[0]:-}"
[ -f "$RECIPIENT" ] || fail "kein Empfängerschlüssel unter $RECIPIENT"

case "$CMD" in
  prepare)
    # Zwei Abholer gleichzeitig (Aufgabe + Handlauf) schrieben sonst in dieselbe .part-Datei.
    exec 9>"$WORK/.lock"
    flock -n 9 || fail "prepare läuft schon"
    # Jüngstes VOLLSTÄNDIGES Nachtbackup: backup.sh legt am Ende .complete ab (ältere Stände
    # erkennt man an der Protokollzeile). Ein Lauf, der gerade schreibt oder abgebrochen ist, zählt nicht.
    NAME=""
    for d in $(find "$BACKUP_ROOT" -maxdepth 1 -mindepth 1 -type d -regextype posix-extended \
        -regex '.*/[0-9]{8}-[0-9]{6}' -printf '%f\n' | sort -r); do
      if [ -e "$BACKUP_ROOT/$d/.complete" ] || grep -qF "backup complete: $BACKUP_ROOT/$d (" /var/log/stack-backup.log 2>/dev/null; then
        NAME="$d"
        break
      fi
    done
    [ -n "$NAME" ] || fail "kein vollständiges Nachtbackup gefunden"
    # Schon abgeholt: nicht neu verschlüsseln (gäbe eine andere Datei, der Abholer lüde doppelt).
    if [ -s "$MARKER" ] && [ "$(cut -d' ' -f2 "$MARKER")" = "$NAME" ]; then
      echo "UPTODATE $NAME"
      exit 0
    fi
    OUT="$WORK/$NAME.tar.gpg"
    if [ ! -s "$OUT" ] || [ ! -s "$OUT.sha256" ]; then
      # Alte Zwischendateien (nie bestätigt) weg — sonst wächst .offsite, solange der Abholer aus ist.
      find "$WORK" -maxdepth 1 -name '*.tar.gpg*' ! -name "$NAME.tar.gpg*" -delete
      GNUPGHOME="$(mktemp -d)"
      export GNUPGHOME
      trap 'rm -rf "$GNUPGHOME"' EXIT
      # Kein zusätzliches Komprimieren: die Teile sind schon .gz.
      tar -C "$BACKUP_ROOT" -cf - "$NAME" \
        | gpg --batch --yes --quiet --trust-model always --compress-algo none \
            --recipient-file "$RECIPIENT" --encrypt --output "$OUT.part"
      sha256sum "$OUT.part" | cut -d' ' -f1 > "$OUT.sha256"
      mv "$OUT.part" "$OUT"
    fi
    echo "$NAME $(cat "$OUT.sha256") $(stat -c %s "$OUT")"
    ;;
  get)
    NAME="${ARGS[1]:-}"
    valid_name "$NAME" || fail "unbekanntes Backup"
    [ -s "$WORK/$NAME.tar.gpg" ] || fail "erst prepare aufrufen"
    cat "$WORK/$NAME.tar.gpg"
    ;;
  confirm)
    NAME="${ARGS[1]:-}"
    SHA="${ARGS[2]:-}"
    valid_name "$NAME" || fail "unbekanntes Backup"
    [[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || fail "Hash fehlt"
    [ -s "$WORK/$NAME.tar.gpg.sha256" ] || fail "nichts zu bestätigen"
    if [ "$(cat "$WORK/$NAME.tar.gpg.sha256")" != "$SHA" ]; then
      # Nicht stehen lassen: der nächste prepare verschlüsselt neu, statt täglich am Hash zu scheitern.
      rm -f "$WORK/$NAME.tar.gpg" "$WORK/$NAME.tar.gpg.sha256"
      fail "Hash stimmt nicht — Kopie unvollständig, wird beim nächsten prepare neu erzeugt"
    fi
    echo "$(date -Iseconds) $NAME $SHA" > "$MARKER"
    rm -f "$WORK/$NAME.tar.gpg" "$WORK/$NAME.tar.gpg.sha256"
    echo "OK $NAME"
    ;;
  *)
    fail "erlaubt: prepare | get <name> | confirm <name> <sha256>"
    ;;
esac
