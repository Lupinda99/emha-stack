#!/bin/bash
# Alles, was vor einem Push grün sein muss (Masterplan Kap. 151: "bestehende Tests grün",
# "Docker Build erfolgreich"). Läuft identisch als pre-push-Hook (Dev-Server emha01, siehe
# docs/betrieb/staging.md) und von Hand — eine Definition, mehrere Aufrufer.
#
# Aufruf: scripts/ci.sh            (prüft gegen HEAD~1: nur geänderte Apps werden neu gebaut)
#         CI_BASE=<ref> scripts/ci.sh   (anderer Vergleichspunkt)
#         CI_BUILD_ALL=1 scripts/ci.sh  (alle Apps bauen)
#         CI_SKIP_APPS=1 scripts/ci.sh  (nur doku/go, ohne die übrigen App-Tests)
#         CI_FAST=1 scripts/ci.sh       (Schnellspur für reine Oberflächen-Änderungen, siehe unten; beim Push:
#                                        CI_FAST=1 git push …, der pre-push-Hook reicht die Variable durch)
set -euo pipefail
cd "$(dirname "$0")/.."

# Welche Apps haben sich geändert? Wird unten sowohl für die Builds als auch dafür gebraucht,
# ob ein Test-Image neu gebaut werden muss.
CHANGED="$(git diff --name-only "${CI_BASE:-HEAD~1}" HEAD 2>/dev/null | cut -d/ -f1 | sort -u || true)"

# Gemeinsame Server-Bibliotheken (packages/stack-core, Paket @emha/stack-core, Architektur-Review M1):
# die Dockerfiles holen sie mit COPY --from=core. Compose übergibt den Kontext selbst
# (additional_contexts), ein nacktes docker build braucht ihn als --build-context.
CORE_CONTEXT=(--build-context core=packages/stack-core)
# Eine Änderung am Paket trifft jede App, die es lädt — dann alle Apps neu bauen und testen.
CORE_CHANGED=""
if grep -qx "packages" <<<"$CHANGED"; then CORE_CHANGED=1; fi
# Tests mit Repo-Mount (ohne die node_modules des Images) finden das Paket über NODE_PATH: der
# Arbeitsbaum-Stand von packages/stack-core, eingehängt als /opt/core/@emha/stack-core.
CORE_MOUNT=(-v "$PWD/packages/stack-core:/opt/core/@emha/stack-core:ro")

# Baut das Image einer App, wenn sie sich geändert hat oder noch gar kein Image da ist.
# Sonst wird das vorhandene benutzt — ein Cache-Treffer kostet zwar wenig, aber die 2-GB-Images
# (convert, speak) summieren sich bei jedem Push.
image_bereit() {
  local app="$1"
  if [ -n "${CI_BUILD_ALL:-}${CORE_CHANGED}" ] || grep -qx "$app" <<<"$CHANGED" || ! docker image inspect "stack-$app" >/dev/null 2>&1; then
    docker build -q -t "stack-$app" "${CORE_CONTEXT[@]}" "$app" >/dev/null
  fi
}

# Unit-Tests der Apps außer doku. Eintragsformat: <App>:<Testverzeichnis im Container>:<Pfad für node --test>
APP_TESTS="know:test:test/ lookup:test:test/ speak:test:test/ convert:test:test/ \
  pass:test:test/ share:test:test/unit/ labels:tests:tests/ status:test:test/ go:test:test/unit/ \
  sites:test:test/unit/ sites-admin:test:test/unit/ profile:test:test/ \
  customers:test:test/ tickets:test:test/ runbooks:test:test/ emergency:test:test/ \
  settings:test:test/ portal:test:test/"
app_tests() {
  local eintrag="$1" app rest dir ziel
  app="${eintrag%%:*}"; rest="${eintrag#*:}"; dir="${rest%%:*}"; ziel="${rest#*:}"
  [ -d "$app/$dir" ] || return 0
  echo "== $app: node --test $ziel =="
  image_bereit "$app"
  # Seit Node 22 nimmt `node --test` kein Verzeichnis mehr an (sucht dann ein Modul „test") —
  # deshalb ein Glob-Muster, das Node selbst auflöst (in Anführungszeichen, nicht die Shell).
  docker run --rm -v "$PWD/$app/$dir:/app/$dir:ro" -w /app "stack-$app" node --test "${ziel}**/*.test.js"
}

# doku: alle Tests mit node_modules und Wegwerf-Datenbank (Begründung beim Aufruf unten).
doku_tests() {
  set -a; source .env; set +a
  docker build -q -t stack-doku "${CORE_CONTEXT[@]}" doku >/dev/null
  # Die vier Zeilen stehen bewusst am Zeilenanfang: scripts/test/ci-db-netz.test.js prüft sie so.
source scripts/ci-db-netz.sh
DB_NETZ=stack_db
docker network inspect "$DB_NETZ" >/dev/null 2>&1 || DB_NETZ=stack_internal
DB_NETZ="$(db_netz_des_postgres "$DB_NETZ")"
  PGPASSWORD="$PG_PASS" docker run --rm --network "$DB_NETZ" -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD \
    -e NODE_PATH=/opt/core:/app/node_modules "${CORE_MOUNT[@]}" -v "$PWD/doku:/src:ro" -w /src stack-doku node --test
}

lint_pruefung() {
  if [ -n "${CI_BUILD_ALL:-}" ] || grep -qx "scripts" <<<"$CHANGED" || ! docker image inspect stack-lint >/dev/null 2>&1; then
    docker build -q -t stack-lint scripts/lint >/dev/null
  fi
  docker run --rm -v "$PWD:/repo:ro" -w /repo stack-lint node scripts/lint/run.cjs
}

browser_smoke() {
  if ! scripts/smoke/run.sh; then
    [ -n "${SMOKE_STRICT:-}" ] && exit 1
    echo "Browser-Smoke ROT — nicht blockierend (SMOKE_STRICT=1 macht ihn blockierend)"
  fi
}

# --- Schnellspur (CI_FAST=1, seit 2026-12-23) -----------------------------------------------------
# Für reine Oberflächen-Änderungen: NUR Dateien unter <app>/public/ und Testdateien der App. Dann laufen
# die statischen Prüfungen, die Tests der geänderten Apps (doku mit Datenbank), die Oberflächen-Regeln,
# der Bau der geänderten Images und der Browser-Smoke — nicht die Tests und Builds aller anderen Apps,
# nicht Installer, Compose, Caddy, Migrationen und Backup-Umfang (die kann eine solche Änderung nicht
# treffen). Berührt der Push irgendetwas anderes (Servercode, shared/, scripts/, Migrationen …),
# gilt die Schnellspur nicht und es läuft unverändert die volle CI.
if [ -n "${CI_FAST:-}" ]; then
  FAST_FILES="$(git diff --name-only "${CI_BASE:-HEAD~1}" HEAD 2>/dev/null || true)"
  FAST_FREMD="$(grep -Ev '^[a-z-]+/public/|^[a-z-]+/[^/]+\.test\.js$|^[a-z-]+/tests?/' <<<"$FAST_FILES" | grep -v '^$' || true)"
  FAST_APPS=""
  for app in $CHANGED; do
    if [ -f "$app/Dockerfile" ]; then FAST_APPS="$FAST_APPS $app"; else FAST_FREMD="$FAST_FREMD $app/"; fi
  done
  if [ -z "$FAST_FILES" ] || [ -n "${FAST_FREMD// /}" ]; then
    echo "== Schnellspur nicht möglich (nicht nur <app>/public/ und App-Tests geändert) — volle CI =="
    [ -z "$FAST_FREMD" ] || head -5 <<<"$FAST_FREMD"
  else
    echo "== Schnellspur:$FAST_APPS =="
    echo "== Statische Prüfungen: ESLint =="
    lint_pruefung
    for app in $FAST_APPS; do
      if [ "$app" = "doku" ]; then
        echo "== doku: node --test (alle Tests, mit Wegwerf-Datenbank) =="
        doku_tests
      else
        for eintrag in $APP_TESTS; do
          [ "${eintrag%%:*}" = "$app" ] && app_tests "$eintrag"
        done
        echo "-- build $app"
        docker build -q -t "stack-$app" "${CORE_CONTEXT[@]}" "$app" >/dev/null
      fi
    done
    echo "== Oberflächen-Regeln und gemeinsame Bausteine =="
    docker run --rm -e CI=1 -e NODE_PATH=/opt/core "${CORE_MOUNT[@]}" -v "$PWD:/repo:ro" -w /repo node:24-alpine node --test \
      shared/*.test.js scripts/test/ui-conventions.test.js scripts/test/ui-ratchet.test.js scripts/test/dockerfiles.test.js
    echo "== Browser-Smoke =="
    browser_smoke
    echo "CI grün (Schnellspur)"
    exit 0
  fi
fi

echo "== Installer: Syntax und Funktionstests =="
# Zuerst, weil es Sekunden dauert und kein Docker braucht: ein Tippfehler in install.sh soll nicht
# erst nach zehn Minuten Image-Bau auffallen. bash -n nimmt nur eine Datei je Aufruf.
for skript in install.sh update.sh scripts/install/lib.sh scripts/promote.sh scripts/ci-db-netz.sh; do
  bash -n "$skript"
done
scripts/install/test.sh

echo "== Compose: Syntax und Netz-Segmentierung (docs/betrieb/netze.md) =="
# Ebenfalls vorn, weil schnell. Erst mit Interpolation wie beim echten `up` (compose liest .env
# selbst; ACME_EMAIL bekommt wie bei der Caddyfile-Prüfung unten einen Platzhalter, falls eine ältere
# .env ihn nicht hat) nur validieren — ohne Ausgabe, sonst stünden Werte aus .env im Protokoll. Dann
# ohne Interpolation als JSON (nur die ${…}-Verweise, keine Werte) an den Netz-Wächter: er prüft das
# Modell von docker compose gegen scripts/netze/netzplan.json und vergleicht es mit seinem eigenen
# YAML-Leser, den scripts/test/compose-networks.test.js unten ohne Docker benutzt.
( set -a; source .env; set +a; ACME_EMAIL="${ACME_EMAIL:-ci@example.invalid}" docker compose -f docker-compose.yml config -q )
docker compose -f docker-compose.yml config --no-interpolate --format json \
  | docker run --rm -i -e NODE_PATH=/opt/core "${CORE_MOUNT[@]}" -v "$PWD:/repo:ro" -w /repo node:24-alpine \
      node scripts/netze/pruefen.js --compose-json - docker-compose.yml

echo "== Statische Prüfungen: ESLint (Fehler blockieren) und tsc --noEmit (nur gezählt) =="
# Architektur-Review M5, scripts/lint/run.cjs. Blockiert: no-undef im Node-Code, require()-Pfade ins
# Leere, Syntaxfehler. Nur gezählt: no-unused-vars, no-undef im Browser (geteilte Globale über
# Skriptgrenzen) und die tsc-Befunde für shared/ und */lib/. Werkzeuge im Image stack-lint, gebaut
# nur, wenn scripts/lint sich ändert oder es fehlt (wie image_bereit für die Apps).
lint_pruefung

echo "== doku: node --test (alle Tests, mit node_modules und Wegwerf-Datenbank TEST_DB=1) =="
# Seit 2026-11-18 (Architektur-Review S2) ein Lauf über ALLE doku-Testdateien statt einer Liste:
# früher lief `node --test` im nackten node:24-alpine (ohne node_modules, ohne Datenbank) und ein
# zweiter Lauf mit einer handgepflegten Liste von ~70 Dateien im doku-Image. Wer eine Datei dort
# vergaß, dessen DB-Test lief nie (demo-customers-db, device-page-db …). Jetzt entscheidet jede
# Datei selbst: freshDb()/`enabled` aus test-db.js laufen hier mit Datenbank, alles andere sowieso.
# Neue Testdatei = keine Änderung an dieser Datei.
#
# Der Quelltext kommt schreibgeschützt aus dem Arbeitsbaum (/src), die Abhängigkeiten aus dem
# gerade gebauten Image (NODE_PATH=/app/node_modules; das Image selbst enthält keine Tests mehr,
# siehe doku/.dockerignore).
#
# Braucht den Superuser (legt eine Datenbank an). Das Passwort kommt aus .env, wird nur
# in-process gelesen und nie ausgegeben. Dieser Aufruf ist der einzige, der wirklich über das Netz
# verbindet (eigener Container, PGHOST=postgresql) und deshalb ein Passwort braucht.
# `-e PGPASSWORD` OHNE Wert: docker übernimmt den Wert aus der Umgebung des Aufrufers, argv bleibt
# frei davon (Audit 2026-09-21, N9).
doku_tests
echo "== stack-core: Migrationsrunner gegen Postgres =="
PGPASSWORD="$PG_PASS" docker run --rm --network "$DB_NETZ" -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD \
  -e NODE_PATH=/opt/core:/app/node_modules "${CORE_MOUNT[@]}" -w /opt/core/@emha/stack-core stack-doku node --test test/migrate-pg.test.js

# Unit-Tests aller übrigen Apps. Die Abhängigkeiten liegen jeweils nur im Image (npm ci im
# Dockerfile), nicht auf dem Host — deshalb läuft jede Testsuite in ihrem eigenen Image, und nur
# das Testverzeichnis wird aus dem Arbeitsbaum darübergehängt (schreibgeschützt: kein Test darf
# ins Repo zurückschreiben).
#
# Die Tests laufen bei JEDEM Push, nicht nur bei geänderten Apps — eine Änderung an shared/ oder
# am Caddyfile trifft alle Apps, und genau so ist in der Parallelrunde am 16.09. der Portwechsel
# in pass unbemerkt an status vorbeigelaufen. Reine Node-Tests, zusammen wenige Sekunden.
# Eintragsformat: <App>:<Testverzeichnis im Container>:<Pfad für node --test>
if [ -z "${CI_SKIP_APPS:-}" ]; then
  for eintrag in $APP_TESTS; do app_tests "$eintrag"; done
fi

echo "== Modulübergreifende Tests (ganzes Repo sichtbar) =="
# Diese Tests lesen Dateien ANDERER Module (Blueprint, doku-Routen, Kopien der Sync-Bibliothek).
# Im App-Image oben liegt nur das eigene Modul, dort überspringen sie sich still — so blieb am
# 22.09. ein roter Routen-Test in der CI grün. Hier sehen sie das ganze Repo (nur Node-Bordmittel).
# scripts/test per Muster statt Liste (2026-09-30): neue Repo-Tests liefen sonst nie mit.
# packages/stack-core/test prüft das Paket selbst und dass keine App mehr eine Kopie hält.
# shared/*.test.js ebenfalls per Muster (Schlussreview Design-Welle 2): icons, copy, tablist, theme,
# app-shell-views, combobox, bell und die erweiterten dialog-Tests standen nicht in der Liste und
# liefen nie. Sie brauchen nur Node-Bordmittel und die Datei daneben.
docker run --rm -e CI=1 -e NODE_PATH=/opt/core "${CORE_MOUNT[@]}" -v "$PWD:/repo:ro" -w /repo node:24-alpine node --test \
  customers/test/console-modules.test.js packages/stack-core/test/*.test.js \
  shared/*.test.js \
  scripts/test/*.test.js

echo "== Docker-Builds =="
# Nur die Apps, die sich seit CI_BASE geändert haben — ein voller Build aller 14 Dienste dauert
# Minuten und sagt bei einer Doku-Änderung nichts aus. CI_BUILD_ALL=1 erzwingt alle.
for app in doku know go profile status labels share speak lookup convert authbrand dashboard pass sites sites-admin customers tickets runbooks emergency settings portal; do
  [ -f "$app/Dockerfile" ] || continue
  if [ -z "${CI_BUILD_ALL:-}${CORE_CHANGED}" ] && [ -n "$CHANGED" ] && ! grep -qx "$app" <<<"$CHANGED"; then continue; fi
  echo "-- build $app"
  docker build -q "${CORE_CONTEXT[@]}" "$app" >/dev/null
done

echo "== Caddyfile validieren =="
# {$DOMAIN}/{$ACME_EMAIL} werden beim Parsen aus der Umgebung ersetzt (Whitelabel) — ohne die
# Variablen stuende dort "know. {" und die Validierung schluege zu Recht fehl. .env ist oben schon
# geladen; caddy/extra wird mit validiert, weil die Haupt-Caddyfile es importiert.
docker run --rm -e DOMAIN="${DOMAIN:?DOMAIN fehlt in .env}" -e ACME_EMAIL="${ACME_EMAIL:-ci@example.invalid}" \
  -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/caddy/extra:/etc/caddy/extra:ro" \
  caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1
echo "== Migrationen: keine angewendete Datei geändert (Kap. 150) =="
# Derselbe Check wie runMigrations() in doku/server.js, nur vor dem Push statt beim Containerstart.
# psql über den Unix-Socket im Container (trust), deshalb kein Passwort nötig.
docker compose exec -T postgresql psql -U authentik -d doku -Atc "SELECT version, checksum FROM schema_migrations ORDER BY version" \
 | while IFS='|' read -r v c; do
     [ -n "$v" ] || continue
     # Seit Runde 3 führt data-migrations.js seine JS-Datenschritte in DERSELBEN Tabelle Buch
     # ("021_providers_data.js", "021_notes_data.js"). Zu denen gehört keine Datei unter
     # doku/migrations/ — und ihre Prüfsumme ist die des Schritt-Quelltexts, nicht die einer Datei.
     # Ohne dieses Überspringen schlüge die Prüfung ab dem ersten Start mit 021 bei JEDEM Push fehl.
     # Die Unveränderlichkeitsregel (Kap. 150) gilt weiterhin für die .sql-Dateien; für die
     # JS-Schritte ist die Version das Unveränderliche (siehe Kopf von doku/data-migrations.js).
     case "$v" in *.js) continue ;; esac
     [ -f "doku/migrations/$v" ] || { echo "FEHLT im Repo: $v"; exit 1; }
     actual="$(sha256sum "doku/migrations/$v" | cut -d' ' -f1)"
     [ "$actual" = "$c" ] || { echo "GEÄNDERT nach Anwendung: $v (Kap. 150 verletzt)"; exit 1; }
   done

# Gemeinsamer Runner (Architektur-Review M3, docs/betrieb/migrationen.md): Tabelle stack_migrations
# in jeder Postgres-App, sobald sie einmal mit dem Runner gestartet ist. Prüfsumme wie checksumOf()
# in packages/stack-core/migrate.js: sha256 mit CRLF → LF.
for mig_db in doku go know profile; do
  vorhanden="$(docker compose exec -T postgresql psql -U authentik -d "$mig_db" -Atc "SELECT to_regclass('public.stack_migrations') IS NOT NULL")"
  [ "$vorhanden" = "t" ] || continue
  docker compose exec -T postgresql psql -U authentik -d "$mig_db" -Atc "SELECT name, checksum FROM stack_migrations ORDER BY name" \
   | while IFS='|' read -r n c; do
       [ -n "$n" ] || continue
       [ -f "$mig_db/migrations/$n" ] || { echo "FEHLT im Repo: $mig_db/migrations/$n"; exit 1; }
       actual="$(sed 's/\r$//' "$mig_db/migrations/$n" | sha256sum | cut -d' ' -f1)"
       [ "$actual" = "$c" ] || { echo "GEÄNDERT nach Anwendung: $mig_db/migrations/$n"; exit 1; }
     done
done

echo "== Migrationen: ausgerollte Dateien unveränderlich (git gegen ${MIG_BASE:-origin/main}) =="
# Gilt für alle Apps, auch die SQLite-Apps, deren Datenbank hier nicht erreichbar ist: eine Datei unter
# */migrations/, die schon im ausgerollten Stand liegt, darf weder geändert noch gelöscht noch umbenannt
# werden (--no-renames: eine Umbenennung erscheint als Löschung). Format, Eindeutigkeit und die
# eingefrorenen Altmechanismen prüft scripts/test/migrations.test.js oben. Verglichen wird ab der
# Abzweigung (A...B): was main inzwischen neu hat, zählt nicht als Löschung.
MIG_BASE="${MIG_BASE:-origin/main}"
if git rev-parse -q --verify "${MIG_BASE}^{commit}" >/dev/null; then
  mig_geaendert="$(git diff --name-status --no-renames --diff-filter=MD "$MIG_BASE...HEAD" -- '*/migrations/*')"
  if [ -n "$mig_geaendert" ]; then
    echo "$mig_geaendert"
    echo "Migration geändert oder gelöscht, die schon in $MIG_BASE steht — Änderung gehört in eine neue Datei."
    exit 1
  fi
else
  echo "$MIG_BASE nicht vorhanden — übersprungen (MIG_BASE=<ref> setzt einen anderen Vergleichspunkt)"
fi

echo "== Backup-Umfang: kein Volume und keine Datenbank ohne Sicherung =="
# Nur die Vollständigkeitsprüfung aus dem Restore-Test (kein echter Restore — der läuft monatlich
# per Cron). Fängt genau den Fall ab, dass eine neue App ein Volume bekommt und niemand
# scripts/backup-scope.sh nachzieht.
scripts/backup-scope-check.sh

echo "== Browser-Smoke: jede App-Startseite hell und dunkel (scripts/smoke, Architektur-Review M6) =="
# Nur lesende Seitenaufrufe mit einem Testkonto gegen SMOKE_DOMAIN (auf dem Dev-Server der laufende
# Klon, nie Produktiv; Zugangsdaten in ~/.config/stack-smoke.env, siehe scripts/smoke/run.sh).
# Ohne SMOKE_DOMAIN/SMOKE_USER/SMOKE_PASSWORD überspringt er sich.
# Prüft den laufenden Stand, nicht den gerade gepushten — deshalb vorerst nicht blockierend;
# SMOKE_STRICT=1 macht ihn blockierend (z. B. direkt nach update.sh auf dem Dev-Server).
browser_smoke

echo "CI grün"
