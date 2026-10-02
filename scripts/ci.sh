#!/bin/bash
# Alles, was vor einem Push grün sein muss (Masterplan Kap. 151: "bestehende Tests grün",
# "Docker Build erfolgreich"). Läuft identisch als pre-push-Hook, in einer späteren CI und vor
# jedem Staging-Deploy — eine Definition, mehrere Aufrufer.
#
# Aufruf: scripts/ci.sh            (prüft gegen HEAD~1: nur geänderte Apps werden neu gebaut)
#         CI_BASE=<ref> scripts/ci.sh   (anderer Vergleichspunkt)
#         CI_BUILD_ALL=1 scripts/ci.sh  (alle Apps bauen)
#         CI_SKIP_APPS=1 scripts/ci.sh  (nur doku/go, ohne die übrigen App-Tests)
set -euo pipefail
cd "$(dirname "$0")/.."

# Welche Apps haben sich geändert? Wird unten sowohl für die Builds als auch dafür gebraucht,
# ob ein Test-Image neu gebaut werden muss.
CHANGED="$(git diff --name-only "${CI_BASE:-HEAD~1}" HEAD 2>/dev/null | cut -d/ -f1 | sort -u || true)"

# Baut das Image einer App, wenn sie sich geändert hat oder noch gar kein Image da ist.
# Sonst wird das vorhandene benutzt — ein Cache-Treffer kostet zwar wenig, aber die 2-GB-Images
# (convert, speak) summieren sich bei jedem Push.
image_bereit() {
  local app="$1"
  if [ -n "${CI_BUILD_ALL:-}" ] || grep -qx "$app" <<<"$CHANGED" || ! docker image inspect "stack-$app" >/dev/null 2>&1; then
    docker build -q -t "stack-$app" "$app" >/dev/null
  fi
}

echo "== Installer: Syntax und Funktionstests =="
# Zuerst, weil es Sekunden dauert und kein Docker braucht: ein Tippfehler in install.sh soll nicht
# erst nach zehn Minuten Image-Bau auffallen. bash -n nimmt nur eine Datei je Aufruf.
for skript in install.sh update.sh scripts/install/lib.sh scripts/promote.sh; do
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
compose_gueltig() { ( set -a; source .env; set +a; ACME_EMAIL="${ACME_EMAIL:-ci@example.invalid}" docker compose "$@" config -q ); }
compose_gueltig -f docker-compose.yml
compose_gueltig -f docker-compose.yml -f docker-compose.staging.yml
docker compose -f docker-compose.yml config --no-interpolate --format json \
  | docker run --rm -i -v "$PWD:/repo:ro" -w /repo node:24-alpine \
      node scripts/netze/pruefen.js --compose-json - docker-compose.yml
docker compose -f docker-compose.yml -f docker-compose.staging.yml config --no-interpolate --format json \
  | docker run --rm -i -v "$PWD:/repo:ro" -w /repo node:24-alpine \
      node scripts/netze/pruefen.js --compose-json - docker-compose.yml docker-compose.staging.yml

echo "== doku: node --test =="
docker run --rm -v "$PWD/doku:/app:ro" -w /app node:24-alpine node --test

echo "== doku: API-Tests gegen Wegwerf-Datenbank (TEST_DB=1) =="
# Braucht den Superuser (legt eine Datenbank an) und das doku-Image (npm ci steckt dort).
# Das Passwort kommt aus .env, wird nur in-process gelesen und nie ausgegeben. Dieser Aufruf ist
# der einzige, der wirklich über das Netz verbindet (eigener Container, PGHOST=postgresql) und
# deshalb ein Passwort braucht. `-e PGPASSWORD` OHNE Wert: docker übernimmt den Wert aus der
# Umgebung des Aufrufers, argv bleibt frei davon (Audit 2026-09-21, N9).
set -a; source .env; set +a
docker build -q -t stack-doku doku >/dev/null
# Netz der Datenbank: stack_db seit der Netz-Segmentierung (docs/betrieb/netze.md), davor
# stack_internal. Die CI läuft vor dem Ausrollen gegen den laufenden Stack — bis der umgestellt
# ist, gibt es nur das alte Netz. Beide sind internal: der Testcontainer erreicht nur Postgres.
DB_NETZ=stack_db
docker network inspect "$DB_NETZ" >/dev/null 2>&1 || DB_NETZ=stack_internal
PGPASSWORD="$PG_PASS" docker run --rm --network "$DB_NETZ" -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD \
  -v "$PWD/doku/agent-api.test.js:/app/agent-api.test.js:ro" \
  -v "$PWD/doku/agent27.test.js:/app/agent27.test.js:ro" \
  -v "$PWD/doku/demo-customers-db.test.js:/app/demo-customers-db.test.js:ro" \
  -v "$PWD/doku/device-page-db.test.js:/app/device-page-db.test.js:ro" \
  -v "$PWD/doku/rmm-admin-db.test.js:/app/rmm-admin-db.test.js:ro" \
  -v "$PWD/doku/user-nav-db.test.js:/app/user-nav-db.test.js:ro" \
  -v "$PWD/doku/user-nav-routes.test.js:/app/user-nav-routes.test.js:ro" \
  -v "$PWD/doku/rmm-overview-routes.test.js:/app/rmm-overview-routes.test.js:ro" \
  -v "$PWD/doku/bulk-import.test.js:/app/bulk-import.test.js:ro" \
  -v "$PWD/doku/documents.test.js:/app/documents.test.js:ro" \
  -v "$PWD/doku/assets-db.test.js:/app/assets-db.test.js:ro" \
  -v "$PWD/doku/central-db.test.js:/app/central-db.test.js:ro" \
  -v "$PWD/doku/rmm-visibility-db.test.js:/app/rmm-visibility-db.test.js:ro" \
  -v "$PWD/doku/data-migrations.test.js:/app/data-migrations.test.js:ro" \
  -v "$PWD/doku/trash-db.test.js:/app/trash-db.test.js:ro" \
  -v "$PWD/doku/rack-db.test.js:/app/rack-db.test.js:ro" \
  -v "$PWD/doku/tools-db.test.js:/app/tools-db.test.js:ro" \
  -v "$PWD/doku/jobs-db.test.js:/app/jobs-db.test.js:ro" \
  -v "$PWD/doku/check-engine-db.test.js:/app/check-engine-db.test.js:ro" \
  -v "$PWD/doku/rmm-worklist-db.test.js:/app/rmm-worklist-db.test.js:ro" \
  -v "$PWD/doku/secret-routes-db.test.js:/app/secret-routes-db.test.js:ro" \
  -v "$PWD/doku/m365-db.test.js:/app/m365-db.test.js:ro" \
  -v "$PWD/doku/rmm-scale-db.test.js:/app/rmm-scale-db.test.js:ro" \
  -v "$PWD/doku/resilienz-db.test.js:/app/resilienz-db.test.js:ro" \
  -v "$PWD/doku/alert-tickets-db.test.js:/app/alert-tickets-db.test.js:ro" \
  -v "$PWD/doku/sms-kundengruppen-db.test.js:/app/sms-kundengruppen-db.test.js:ro" \
  -v "$PWD/doku/customer-groups-db.test.js:/app/customer-groups-db.test.js:ro" \
  -v "$PWD/doku/auto-vorgaenge-db.test.js:/app/auto-vorgaenge-db.test.js:ro" \
  -v "$PWD/doku/deadline-reminder-db.test.js:/app/deadline-reminder-db.test.js:ro" \
  -v "$PWD/doku/rmm-enroll-guard-db.test.js:/app/rmm-enroll-guard-db.test.js:ro" \
  -v "$PWD/doku/incident-db.test.js:/app/incident-db.test.js:ro" \
  -v "$PWD/doku/patch-gate-db.test.js:/app/patch-gate-db.test.js:ro" \
  -v "$PWD/doku/swupdate-db.test.js:/app/swupdate-db.test.js:ro" \
  -v "$PWD/doku/backup-db.test.js:/app/backup-db.test.js:ro"   -v "$PWD/doku/av-db.test.js:/app/av-db.test.js:ro" \
  -v "$PWD/doku/mesh-users-db.test.js:/app/mesh-users-db.test.js:ro" \
  -v "$PWD/doku/offboarding-db.test.js:/app/offboarding-db.test.js:ro" \
  -v "$PWD/doku/job-owner-guard-db.test.js:/app/job-owner-guard-db.test.js:ro" \
  -v "$PWD/doku/rmm-hold-db.test.js:/app/rmm-hold-db.test.js:ro" \
  -v "$PWD/doku/rmm-hold-routes-db.test.js:/app/rmm-hold-routes-db.test.js:ro" \
  -v "$PWD/doku/rmm-overview-db.test.js:/app/rmm-overview-db.test.js:ro" \
  -v "$PWD/doku/scan-seite-db.test.js:/app/scan-seite-db.test.js:ro" \
  -v "$PWD/doku/rmm-reconcile-db.test.js:/app/rmm-reconcile-db.test.js:ro" \
  -v "$PWD/doku/rmm-reconcile-routes.test.js:/app/rmm-reconcile-routes.test.js:ro" \
  -v "$PWD/doku/doku-events-db.test.js:/app/doku-events-db.test.js:ro" \
  -v "$PWD/doku/device-events-db.test.js:/app/device-events-db.test.js:ro" \
  -v "$PWD/doku/lib/health-score-db.test.js:/app/lib/health-score-db.test.js:ro" \
  -v "$PWD/doku/lib/health-score-routes.test.js:/app/lib/health-score-routes.test.js:ro" \
  -v "$PWD/doku/lib/compliance-db.test.js:/app/lib/compliance-db.test.js:ro" \
  -v "$PWD/doku/grundschutz-routes-db.test.js:/app/grundschutz-routes-db.test.js:ro" \
  -v "$PWD/doku/test-db.js:/app/test-db.js:ro" \
  -v "$PWD/doku/customer-report-db.test.js:/app/customer-report-db.test.js:ro" \
  -v "$PWD/doku/warranty-db.test.js:/app/warranty-db.test.js:ro" \
  -v "$PWD/doku/audit-export-db.test.js:/app/audit-export-db.test.js:ro" \
  -v "$PWD/doku/lib/maintenance-series-db.test.js:/app/lib/maintenance-series-db.test.js:ro" \
  -v "$PWD/doku/maintenance-routes-db.test.js:/app/maintenance-routes-db.test.js:ro" \
  -v "$PWD/doku/patch-window-db.test.js:/app/patch-window-db.test.js:ro" \
  -v "$PWD/doku/enrollment-expiry-db.test.js:/app/enrollment-expiry-db.test.js:ro" \
  -v "$PWD/doku/lib/enrollment-routes.test.js:/app/lib/enrollment-routes.test.js:ro" \
  -v "$PWD/doku/rmm-view-standard.test.js:/app/rmm-view-standard.test.js:ro" \
  -v "$PWD/doku/audit-redact-db.test.js:/app/audit-redact-db.test.js:ro" \
  -v "$PWD/doku/mesh-sync-db.test.js:/app/mesh-sync-db.test.js:ro" \
  -v "$PWD/doku/automation-db.test.js:/app/automation-db.test.js:ro" \
  -v "$PWD/doku/rmm-api-db.test.js:/app/rmm-api-db.test.js:ro" \
  -v "$PWD/doku/device-search-db.test.js:/app/device-search-db.test.js:ro" \
  -w /app stack-doku node --test agent-api.test.js agent27.test.js demo-customers-db.test.js device-page-db.test.js rmm-admin-db.test.js user-nav-db.test.js user-nav-routes.test.js rmm-overview-routes.test.js documents.test.js assets-db.test.js central-db.test.js rmm-visibility-db.test.js data-migrations.test.js trash-db.test.js rack-db.test.js tools-db.test.js jobs-db.test.js check-engine-db.test.js rmm-worklist-db.test.js secret-routes-db.test.js m365-db.test.js rmm-scale-db.test.js resilienz-db.test.js alert-tickets-db.test.js deadline-reminder-db.test.js rmm-enroll-guard-db.test.js incident-db.test.js patch-gate-db.test.js swupdate-db.test.js backup-db.test.js av-db.test.js mesh-users-db.test.js offboarding-db.test.js job-owner-guard-db.test.js rmm-hold-db.test.js rmm-hold-routes-db.test.js bulk-import.test.js rmm-overview-db.test.js scan-seite-db.test.js lib/rmm-health-db.test.js lib/rmm-health-routes.test.js rmm-reconcile-db.test.js rmm-reconcile-routes.test.js lib/rmm-reconcile.test.js auto-vorgaenge-db.test.js doku-events-db.test.js device-events-db.test.js customer-report-db.test.js warranty-db.test.js audit-export-db.test.js lib/health-score-db.test.js lib/health-score-routes.test.js lib/compliance-db.test.js grundschutz-routes-db.test.js lib/maintenance-series-db.test.js maintenance-routes-db.test.js patch-window-db.test.js enrollment-expiry-db.test.js lib/enrollment-routes.test.js rmm-view-standard.test.js audit-redact-db.test.js mesh-sync-db.test.js automation-db.test.js rmm-api-db.test.js device-search-db.test.js sms-kundengruppen-db.test.js customer-groups-db.test.js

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
  for eintrag in know:test:test/ lookup:test:test/ speak:test:test/ convert:test:test/ \
                 pass:test:test/ share:test:test/unit/ labels:tests:tests/ status:test:test/ go:test:test/unit/ \
                 sites:test:test/unit/ sites-admin:test:test/unit/ profile:test:test/ \
                 customers:test:test/ tickets:test:test/ runbooks:test:test/ emergency:test:test/ \
                 settings:test:test/ portal:test:test/; do
    app="${eintrag%%:*}"; rest="${eintrag#*:}"; dir="${rest%%:*}"; ziel="${rest#*:}"
    [ -d "$app/$dir" ] || continue
    echo "== $app: node --test $ziel =="
    image_bereit "$app"
    # Seit Node 22 nimmt `node --test` kein Verzeichnis mehr an (sucht dann ein Modul „test") —
    # deshalb ein Glob-Muster, das Node selbst auflöst (in Anführungszeichen, nicht die Shell).
    docker run --rm -v "$PWD/$app/$dir:/app/$dir:ro" -w /app "stack-$app" node --test "${ziel}**/*.test.js"
  done
fi

echo "== Modulübergreifende Tests (ganzes Repo sichtbar) =="
# Diese Tests lesen Dateien ANDERER Module (Blueprint, doku-Routen, Kopien der Sync-Bibliothek).
# Im App-Image oben liegt nur das eigene Modul, dort überspringen sie sich still — so blieb am
# 22.09. ein roter Routen-Test in der CI grün. Hier sehen sie das ganze Repo (nur Node-Bordmittel).
# scripts/test per Muster statt Liste (2026-09-30): neue Repo-Tests liefen sonst nie mit.
docker run --rm -e CI=1 -v "$PWD:/repo:ro" -w /repo node:24-alpine node --test \
  customers/test/console-modules.test.js customers/test/client-copies.test.js \
  customers/test/portal-context-copy.test.js settings/test/client-copies.test.js \
  shared/format.test.js shared/mobile.test.js shared/tag-input.test.js shared/scroll-memory.test.js shared/form-layout.test.js shared/work-shell.test.js shared/handoff.test.js shared/assistant-widget.test.js \
  shared/related-chip.test.js \
  scripts/test/*.test.js

echo "== Docker-Builds =="
# Nur die Apps, die sich seit CI_BASE geändert haben — ein voller Build aller 14 Dienste dauert
# Minuten und sagt bei einer Doku-Änderung nichts aus. CI_BUILD_ALL=1 erzwingt alle.
for app in doku know go profile status labels share speak lookup convert authbrand dashboard pass sites sites-admin customers tickets runbooks emergency settings portal; do
  [ -f "$app/Dockerfile" ] || continue
  if [ -z "${CI_BUILD_ALL:-}" ] && [ -n "$CHANGED" ] && ! grep -qx "$app" <<<"$CHANGED"; then continue; fi
  echo "-- build $app"
  docker build -q "$app" >/dev/null
done

echo "== Caddyfile validieren =="
# {$DOMAIN}/{$ACME_EMAIL} werden beim Parsen aus der Umgebung ersetzt (Whitelabel) — ohne die
# Variablen stuende dort "know. {" und die Validierung schluege zu Recht fehl. .env ist oben schon
# geladen; caddy/extra wird mit validiert, weil die Haupt-Caddyfile es importiert.
docker run --rm -e DOMAIN="${DOMAIN:?DOMAIN fehlt in .env}" -e ACME_EMAIL="${ACME_EMAIL:-ci@example.invalid}" \
  -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/caddy/extra:/etc/caddy/extra:ro" \
  caddy:2 caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1
echo "== Caddyfile.staging erzeugen und validieren =="
scripts/staging/make-caddyfile.sh >/dev/null
docker run --rm -e DOMAIN=staging.example -e ACME_EMAIL=ci@example.invalid \
  -v "$PWD/caddy/Caddyfile.staging:/etc/caddy/Caddyfile:ro" \
  caddy:2 caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1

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

echo "== Backup-Umfang: kein Volume und keine Datenbank ohne Sicherung =="
# Nur die Vollständigkeitsprüfung aus dem Restore-Test (kein echter Restore — der läuft monatlich
# per Cron). Fängt genau den Fall ab, dass eine neue App ein Volume bekommt und niemand
# scripts/backup-scope.sh nachzieht.
scripts/backup-scope-check.sh

echo "CI grün"
