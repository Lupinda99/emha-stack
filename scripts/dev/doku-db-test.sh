#!/bin/bash
# Führt doku-Datenbanktests (TEST_DB=1, Wegwerf-Datenbank) vom Entwicklungsrechner aus auf dem VPS
# aus — lokal gibt es weder Postgres noch Docker. Spiegelbild von scripts/ci.sh (Abschnitt
# "API-Tests gegen Wegwerf-Datenbank"), nur mit dem aktuellen Arbeitsbaum statt HEAD.
#
# Aufruf:  scripts/dev/doku-db-test.sh <testdatei> [<testdatei> …]
#          scripts/dev/doku-db-test.sh assets-db.test.js rack-db.test.js
#
# Ablauf: alle von git erfassten oder neuen (nicht ignorierten) Dateien unter doku/ werden als
# Tarball nach /opt/work/doku-dev/<branch>/ auf den VPS kopiert, dort wird das Image gebaut
# (Dockerfile — neue Module müssen also in dessen COPY-Liste stehen!) und die genannten
# Testdateien werden wie in ci.sh hineingehängt. Das Postgres-Passwort liest der VPS selbst
# in-process aus /opt/stack/.env; es taucht weder hier noch in argv auf.
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ "$#" -lt 1 ]; then
  echo "Aufruf: $0 <testdatei> [<testdatei> …]" >&2
  exit 2
fi

HOST="${DOKU_DEV_HOST:-root@217.154.168.105}"
KEY="${DOKU_DEV_KEY:-$HOME/.ssh/emha_ed25519}"
BRANCH="$(git branch --show-current | tr '/' '-')"
REMOTE_DIR="/opt/work/doku-dev/${BRANCH:-detached}"

# Tracked + untracked (nicht ignorierte) Dateien unter doku/ — node_modules bleibt draußen.
FILES="$( (git ls-files doku; git ls-files --others --exclude-standard doku) | sort -u )"

echo "== doku-Arbeitsbaum nach $HOST:$REMOTE_DIR kopieren =="
# shellcheck disable=SC2086
tar czf - $FILES | ssh -i "$KEY" -o BatchMode=yes "$HOST" "mkdir -p '$REMOTE_DIR' && cd '$REMOTE_DIR' && rm -rf doku && tar xzf - && find doku -type f -name '*.js' -o -name '*.sql' -o -name '*.sh' | xargs -r sed -i 's/\r\$//'"

MOUNTS=""
for t in "$@"; do
  MOUNTS="$MOUNTS -v $REMOTE_DIR/doku/$t:/app/$t:ro"
done
MOUNTS="$MOUNTS -v $REMOTE_DIR/doku/test-db.js:/app/test-db.js:ro"

echo "== Image bauen und Tests ausführen: $* =="
# Das Passwort wird auf dem VPS aus .env gelesen (set -a; source) und per `-e PGPASSWORD` ohne
# Wert an docker übergeben — identisch zu scripts/ci.sh, auch beim Netz (stack_db, vor der
# Netz-Segmentierung stack_internal; docs/betrieb/netze.md).
ssh -i "$KEY" -o BatchMode=yes "$HOST" "cd '$REMOTE_DIR' && docker build -q -t stack-doku-dev doku >/dev/null && set -a && source /opt/stack/.env && set +a && DB_NETZ=stack_db && { docker network inspect \$DB_NETZ >/dev/null 2>&1 || DB_NETZ=stack_internal; } && PGPASSWORD=\"\$PG_PASS\" docker run --rm --network \$DB_NETZ -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD $MOUNTS -w /app stack-doku-dev node --test $*"
