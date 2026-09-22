#!/bin/bash
# Spielt die Demo-Daten aller Apps ein (Whitelabel-Runde 2026-09-18, Spec §6): drei fiktive Kunden
# (Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei Muster & Partner) quer durch doku, know,
# go, status, share, speak, lookup, labels. Jeder Seed ist idempotent — ein zweiter Lauf legt nichts
# doppelt an. Laeuft im jeweiligen Container, weil nur dort DB-Zugang und Abhaengigkeiten liegen.
#
# Aufruf im Stack-Verzeichnis (/opt/stack oder /opt/stack-staging):
#   scripts/demo/seed-all.sh              alle Apps
#   scripts/demo/seed-all.sh --dry-run    nur zeigen, was angelegt wuerde
#   scripts/demo/seed-all.sh doku know    nur diese Apps
# Staging: COMPOSE="docker compose -f docker-compose.yml -f docker-compose.staging.yml" voranstellen.
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE="${COMPOSE:-docker compose}"

ARGS=()
APPS=()
for a in "$@"; do
  case "$a" in
    --*) ARGS+=("$a") ;;
    *) APPS+=("$a") ;;
  esac
done
[ ${#APPS[@]} -gt 0 ] || APPS=(doku know go status share speak lookup labels customers tickets runbooks emergency settings)

fehler=0
for app in "${APPS[@]}"; do
  if [ ! -f "$app/seed-demo.js" ]; then
    echo "== $app: kein seed-demo.js, uebersprungen"
    continue
  fi
  echo "== $app"
  if ! $COMPOSE exec -T "$app" node seed-demo.js "${ARGS[@]}"; then
    echo "!! $app: Seed fehlgeschlagen" >&2
    fehler=1
  fi
done
[ "$fehler" = 0 ] && echo "Demo-Daten eingespielt." || { echo "Mindestens ein Seed fehlgeschlagen." >&2; exit 1; }
