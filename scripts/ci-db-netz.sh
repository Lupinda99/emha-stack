#!/bin/bash
# Netz für die DB-Tests der CI (Paket rp-stack, 2026-10-05). Wird von scripts/ci.sh mit `source`
# eingebunden und setzt keine Shell-Optionen.
#
# ci.sh wählt zunächst nach Existenz: stack_db (seit der Netz-Segmentierung, docs/betrieb/netze.md),
# sonst stack_internal. Nach einem Rückweg, bei dem die neuen Netze nicht entfernt wurden, existiert
# stack_db leer weiter, Postgres hängt aber wieder an stack_internal — die DB-Tests liefen dann ins
# Leere (PGHOST=postgresql ist im gewählten Netz nicht erreichbar). Deshalb prüft diese Funktion, an
# welchem Netz der Postgres-Container wirklich hängt.
#
# db_netz_des_postgres <vorgabe> — gibt den Netznamen aus. Reihenfolge:
#   1. die Vorgabe, wenn Postgres daran hängt; dann stack_db, dann stack_internal,
#   2. sonst das erste interne Netz (internal: true) des Containers — der Testcontainer soll nur
#      Postgres erreichen, nicht Caddy und die Apps,
#   3. sonst das erste Netz des Containers.
# Findet sich der Container nicht oder gibt docker keine Auskunft, bleibt es bei der Vorgabe (die
# bisherige Logik). Scheitert nie, auch nicht unter set -euo pipefail.
db_netz_des_postgres() {
  local vorgabe="$1" cid netze netz
  # `docker compose ps` findet den Container des Projekts im aktuellen Verzeichnis; der feste Name
  # stack-postgresql-1 (so nennt ihn auch scripts/backup.sh) ist der Rückfall.
  cid="$(docker compose ps -q postgresql 2>/dev/null | head -n 1)" || cid=""
  if [ -z "$cid" ]; then
    cid="$(docker inspect -f '{{.Id}}' stack-postgresql-1 2>/dev/null)" || cid=""
  fi
  if [ -z "$cid" ]; then printf '%s\n' "$vorgabe"; return 0; fi
  netze="$(docker inspect -f '{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}' "$cid" 2>/dev/null)" || netze=""
  netze="$(printf '%s' "$netze" | tr -s '[:space:]' ' ')"
  if [ -z "${netze// /}" ]; then printf '%s\n' "$vorgabe"; return 0; fi
  for netz in "$vorgabe" stack_db stack_internal; do
    case " $netze " in
      *" $netz "*) printf '%s\n' "$netz"; return 0 ;;
    esac
  done
  for netz in $netze; do
    if [ "$(docker network inspect -f '{{.Internal}}' "$netz" 2>/dev/null)" = "true" ]; then
      printf '%s\n' "$netz"
      return 0
    fi
  done
  for netz in $netze; do
    printf '%s\n' "$netz"
    return 0
  done
  printf '%s\n' "$vorgabe"
}
