#!/bin/bash
# Versions-Tag vergeben (docs/betrieb/releases.md). Im eigenen Arbeitsklon aufrufen, nie in
# /opt/stack (geteilter Arbeitsbaum):
#
#   scripts/release.sh v2026.09            volle CI, dann Tag anlegen und pushen
#   scripts/release.sh v2026.09.1 --ohne-ci  nur, wenn die CI für genau diesen Commit gerade lief
#
# Prüft vorher: Schema vJJJJ.MM[.N], sauberer Arbeitsbaum, HEAD == origin/main, Tag noch frei,
# Abschnitt „## [<tag>]" im CHANGELOG.md.
set -euo pipefail
cd "$(dirname "$0")/.."

TAG="${1:-}"
OHNE_CI="${2:-}"
fehler() { echo "Abbruch: $*" >&2; exit 1; }

[[ "$TAG" =~ ^v20[0-9]{2}\.(0[1-9]|1[0-2])(\.[1-9][0-9]*)?$ ]] || fehler "Tag muss vJJJJ.MM oder vJJJJ.MM.N sein (war: '${TAG}')."
[ -z "$OHNE_CI" ] || [ "$OHNE_CI" = "--ohne-ci" ] || fehler "Unbekannte Option '$OHNE_CI'."
[ -z "$(git status --porcelain)" ] || fehler "Der Arbeitsbaum hat lokale Änderungen."

git fetch -q origin --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fehler "HEAD ist nicht origin/main — erst pushen bzw. nachziehen."
! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null || fehler "Tag $TAG gibt es schon; veröffentlichte Tags werden nie verschoben."
grep -q "^## \[${TAG}\]" CHANGELOG.md || fehler "CHANGELOG.md hat keinen Abschnitt '## [${TAG}]'."

if [ -z "$OHNE_CI" ]; then
  echo "== Volle CI für $(git log --oneline -1)"
  CI_BUILD_ALL=1 CI_BASE=HEAD scripts/ci.sh
fi

# Die Zusammenfassung des Tags ist die erste Zeile unter der Überschrift im Changelog.
TITEL="$(awk -v t="## [${TAG}]" 'index($0, t) == 1 { f = 1; next } f && NF { print; exit }' CHANGELOG.md)"
git tag -a "$TAG" -m "$TAG" -m "${TITEL:-Siehe CHANGELOG.md}"
git push -q origin "$TAG"
echo "Tag $TAG auf $(git log --oneline -1) angelegt und gepusht."
