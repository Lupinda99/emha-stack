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
# (es liefert nur node_modules) und die genannten Testdateien laufen wie in ci.sh aus dem
# schreibgeschützt eingehängten Arbeitsbaum (/src, NODE_PATH=/app/node_modules).
# Das Postgres-Passwort liest der VPS selbst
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
FILES="$( (git ls-files doku packages; git ls-files --others --exclude-standard doku packages) | sort -u )"

echo "== doku-Arbeitsbaum nach $HOST:$REMOTE_DIR kopieren =="
# shellcheck disable=SC2086
tar czf - $FILES | ssh -i "$KEY" -o BatchMode=yes "$HOST" "mkdir -p '$REMOTE_DIR' && cd '$REMOTE_DIR' && rm -rf doku packages && tar xzf - && find doku packages -type f -name '*.js' -o -name '*.sql' -o -name '*.sh' | xargs -r sed -i 's/\r\$//'"

MOUNTS="-v $REMOTE_DIR/doku:/src:ro -v $REMOTE_DIR/packages/stack-core:/opt/core/@emha/stack-core:ro -e NODE_PATH=/opt/core:/app/node_modules"

echo "== Image bauen und Tests ausführen: $* =="
# Das Passwort wird auf dem VPS aus .env gelesen (set -a; source) und per `-e PGPASSWORD` ohne
# Wert an docker übergeben — identisch zu scripts/ci.sh, auch beim Netz (stack_db, vor der
# Netz-Segmentierung stack_internal; docs/betrieb/netze.md).
ssh -i "$KEY" -o BatchMode=yes "$HOST" "cd '$REMOTE_DIR' && docker build -q -t stack-doku-dev --build-context core=packages/stack-core doku >/dev/null && set -a && source /opt/stack/.env && set +a && DB_NETZ=stack_db && { docker network inspect \$DB_NETZ >/dev/null 2>&1 || DB_NETZ=stack_internal; } && PGPASSWORD=\"\$PG_PASS\" docker run --rm --network \$DB_NETZ -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD $MOUNTS -w /src stack-doku-dev node --test $*"
