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

# --- MeshCentral-Kennwort zurücksetzen (Paket H1, Zusatzpunkt 7, 2026-10-02) -----------------------
# MeshCentral 1.2.5 (meshcentral.js, Image ghcr.io/ylianst/meshcentral:1.2.5): `meshcentral
# --resetaccount <konto> --pass <kennwort>` läuft in einem Kindprozess, schreibt dort nach dem
# Speichern „Done.“ und endet mit process.exit(). Der Starter-Prozess davor (ohne --launch) reicht die
# Ausgabe weiter, bleibt danach aber stehen — `docker compose run` kehrte deshalb in Produktion nicht
# zurück (30+ Minuten, remote solange gestoppt). Eine Variante mit sofortigem Beenden hat MeshCentral
# nicht: `--launch` ohne Starter beendet sich bei geschlossener Standardeingabe sofort (Handler auf
# stdin-„end“), womöglich vor dem Speichern. Deshalb läuft der Reset im Einweg-Container im
# Hintergrund; das Skript unten wartet auf „Done.“, auf das Ende von MeshCentral oder auf die Frist,
# gibt die Ausgabe aus und endet — mit dem ersten Prozess des Containers enden auch die
# MeshCentral-Prozesse. Das Kennwort steht nur in der Umgebung (P), nie in einer Befehlszeile.

# Text für `sh -c` im Einweg-Container (POSIX sh/busybox). Umgebung: P (Kennwort), MESH_RESET_WAIT
# (Sekunden, Vorgabe 90), MESH_DIR (Vorgabe /opt/meshcentral). Exitcode: 0 „Done.“ gesehen,
# 1 MeshCentral endete ohne „Done.“, 2 Verzeichnis fehlt, 124 Frist abgelaufen.
mesh_reset_inner_script() {
  cat <<'INNER'
cd "${MESH_DIR:-/opt/meshcentral}" || exit 2
out="${TMPDIR:-/tmp}/mesh-reset.$$"
: > "$out"
node meshcentral/meshcentral --configfile meshcentral-data/config.json --resetaccount emha --pass "$P" > "$out" 2>&1 < /dev/null &
pid=$!
limit="${MESH_RESET_WAIT:-90}"
n=0
rc=124
while [ "$n" -lt "$limit" ]; do
  if grep -q 'Done\.' "$out"; then rc=0; break; fi
  if ! kill -0 "$pid" 2>/dev/null; then
    if grep -q 'Done\.' "$out"; then rc=0; else rc=1; fi
    break
  fi
  sleep 1
  n=$((n + 1))
done
cat "$out"
rm -f "$out"
kill "$pid" 2>/dev/null
exit "$rc"
INNER
}

# Ergebnis aus der Ausgabe von MeshCentral: ok | extern | unbekannt | fehler | leer.
#   extern    die Domäne meldet externe Anmeldung — MeshCentral sagt trotzdem „Done.“, setzt aber KEIN
#             Kennwort („…so the password will not be changed…“),
#   unbekannt Konto unbekannt bzw. ungültig, fehler Datenbank/Hashing/Aufruf, leer keine Bestätigung.
mesh_reset_verdict() {
  local out="$1"
  if grep -q "external authentication methods" <<<"$out"; then echo extern
  elif grep -qE "Unknown userid|Invalid userid" <<<"$out"; then echo unbekannt
  elif grep -qE "Database error|Unable to reset password|Invalid argument|Invalid hashed password|Usage: --resetaccount" <<<"$out"; then echo fehler
  elif grep -qE "(^|[^[:alnum:]])Done\." <<<"$out"; then echo ok
  else echo leer
  fi
}

# Ausgabe zum Anzeigen: jede Fundstelle des Kennworts ersetzt, höchstens die letzten 20 Zeilen.
mesh_masked_output() {
  local out="$1" secret="${2:-}"
  if [ -n "$secret" ]; then out="${out//"$secret"/[Kennwort]}"; fi
  printf '%s\n' "$out" | tail -n 20
}
