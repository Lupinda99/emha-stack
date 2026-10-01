# Gemeinsame Helfer der Skripte unter scripts/secrets (Paket secret-hygiene, 2026-10-01).
# Wird per `source` geladen; setzt nichts außer Funktionen. Gibt nie einen Wert aus .env aus.

# Pfad des Rotationsprotokolls: SECRETS_ROTATION_LOG oder <Verzeichnis der .env>/secrets-rotation/rotation.log
# (produktiv /opt/stack/secrets-rotation/rotation.log; settings liest das Verzeichnis read-only).
secrets_rotation_log() {
  local env_file="$1"
  if [ -n "${SECRETS_ROTATION_LOG:-}" ]; then printf '%s\n' "$SECRETS_ROTATION_LOG"; return; fi
  printf '%s/secrets-rotation/rotation.log\n' "$(cd "$(dirname "$env_file")" && pwd)"
}

# docker compose im Stack-Verzeichnis. Im Staging-Baum (/opt/stack-staging) gehört das Overlay dazu —
# ohne -f docker-compose.staging.yml hieße das Projekt „stack" und träfe die Produktiv-Container.
stack_compose() {
  if [ -z "${COMPOSE_FILE:-}" ] && [ "$(basename "$PWD")" = "stack-staging" ]; then
    COMPOSE_FILE="docker-compose.yml:docker-compose.staging.yml" docker compose "$@"
  else
    docker compose "$@"
  fi
}

# Ist <name> ein Geheimnis laut scripts/secrets/manifest.json? (Geheimnisse sind dort Objekte,
# Konfiguration sind Zeichenketten: "NAME": { … } gegen "NAME": "…".)
secrets_manifest_has() {
  grep -qE "\"$1\": *\{" "$(dirname "${BASH_SOURCE[0]}")/manifest.json"
}
secrets_manifest_names() {
  grep -oE '"[A-Z][A-Z0-9_]*": *\{' "$(dirname "${BASH_SOURCE[0]}")/manifest.json" | sed -E 's/^"([A-Z0-9_]+)".*/\1/'
}
