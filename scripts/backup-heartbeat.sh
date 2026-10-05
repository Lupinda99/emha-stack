#!/bin/bash
# Meldet den Ausgang des Nachtbackups an den gesperrten Heartbeat-Monitor „Tägliches Backup“ in
# status (Paket rp-stack, 2026-10-05). Wird von scripts/backup.sh mit `source` eingebunden.
#
# Kein Token, kein Geheimnis im Skript: die Meldung geht per `docker compose exec` in den
# status-Container und läuft dort über `node bin/heartbeat.js`, also über denselben Codepfad wie
# der öffentliche Empfänger `/h/<token>` (status/lib/heartbeat.js recordBeat). Ohne Signal wird der
# Monitor nach 24 h + 4 h Frist „überfällig“; ein gemeldeter Fehlschlag macht ihn sofort rot.
#
# Best effort: ist status nicht erreichbar, läuft der Container nicht oder fehlt docker, steht eine
# WARNUNG im Protokoll — das Backup selbst scheitert daran nie (Rückgabe immer 0).
#
# Erwartet STACK_DIR (Verzeichnis mit docker-compose.yml). Siehe docs/betrieb/backup.md.

BACKUP_HEARTBEAT_MONITOR="${BACKUP_HEARTBEAT_MONITOR:-Tägliches Backup}"
BACKUP_HEARTBEAT_TIMEOUT="${BACKUP_HEARTBEAT_TIMEOUT:-30}"

# status_heartbeat ok|fail <Meldung>
status_heartbeat() {
  local mode="${1:-ok}" msg="${2:-}" out
  local -a args=(node bin/heartbeat.js --monitor "$BACKUP_HEARTBEAT_MONITOR")
  [ -n "$msg" ] && args+=(--message "$msg")
  [ "$mode" = fail ] && args+=(--fail)
  if out="$(cd "$STACK_DIR" 2>/dev/null && timeout "$BACKUP_HEARTBEAT_TIMEOUT" docker compose exec -T status "${args[@]}" 2>&1)"; then
    echo "$(date -Iseconds) status-heartbeat ($mode): $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-160)"
  else
    echo "$(date -Iseconds) WARNUNG: Heartbeat ($mode) nicht an status gemeldet: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-160)"
  fi
  return 0
}

# EXIT-Falle: steht BACKUP_FINISHED noch nicht auf 1, ist das Skript vorzeitig beendet worden
# (set -e, Fehler in einer Pipe, Signal) und meldet das als Fehlschlag. Den ursprünglichen
# Exit-Code behält sie bei.
BACKUP_FINISHED=0
backup_exit_trap() {
  local rc=$?
  trap - EXIT
  if [ "$BACKUP_FINISHED" != 1 ]; then
    status_heartbeat fail "backup.sh abgebrochen (Exit $rc)" || true
  fi
  exit "$rc"
}
