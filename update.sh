#!/bin/bash
# Bringt eine installierte Instanz auf einen neuen Stand (Spec §2:
# docs/superpowers/specs/2026-09-18-installer-design.md). Als root im Stack-Verzeichnis aufrufen.
#
#   ./update.sh            auf origin/main
#   ./update.sh v2026.10   auf einen Tag, Branch oder Commit
#
# Reihenfolge: Backup, holen, fast-forward, nur geänderte Dienste bauen und neu starten, Caddy
# bzw. Blueprints nachziehen, Gesundheitsprüfung. Die eigentliche Umschaltlogik steht als
# stack_aktualisieren in scripts/install/lib.sh — dieselbe Funktion benutzt scripts/promote.sh,
# damit Kunde und emha nicht auseinanderlaufen.
set -euo pipefail
cd "$(dirname "$0")"
STACK_DIR="$PWD"

# shellcheck source=scripts/install/lib.sh
source "$STACK_DIR/scripts/install/lib.sh"

REF="${1:-origin/main}"

[ -f "$STACK_DIR/.env" ] || abbruch "Hier gibt es keine .env — ist das das Stack-Verzeichnis?" \
    "Eine Erstinstallation macht ./install.sh"

# Ein Update, das lokale Änderungen mitreißt oder überschreibt, ist kein Update. Lieber hier
# anhalten und den Menschen entscheiden lassen.
if [ -n "$(git status --porcelain)" ]; then
  git status --short
  abbruch "Der Arbeitsbaum hat lokale Änderungen." \
          "Erst committen oder verwerfen ('git stash'), dann ./update.sh erneut."
fi

set -a
# shellcheck disable=SC1090,SC1091
source "$STACK_DIR/.env"
set +a

schritt "Backup vor dem Update"
"$STACK_DIR/scripts/backup.sh"

schritt "Neuen Stand holen ($REF)"
git fetch -q --all --tags
VORHER="$(git rev-parse HEAD)"
if ! git merge -q --ff-only "$REF"; then
  abbruch "Kein fast-forward auf $REF möglich." \
          "Der lokale Stand ist abgezweigt. 'git log --oneline HEAD..$REF' zeigt die Lage."
fi
NACHHER="$(git rev-parse HEAD)"

if [ "$VORHER" = "$NACHHER" ]; then
  schritt "Bereits auf $(git log --oneline -1) — nichts zu tun"
  exit 0
fi

stack_aktualisieren "$VORHER" "$NACHHER"

sleep 8
# shellcheck disable=SC2153  # DOMAIN kommt aus der oben eingelesenen .env.
gesundheit_pruefen "$DOMAIN" || warnung "Die Gesundheitsprüfung war nicht vollständig grün."

schritt "Aktualisiert auf $(git log --oneline -1)"
