# Masterplan-Rundumschlag — Implementierungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alle offenen Masterplan-Punkte von emha.app bis einschließlich der Phase-2-Grundlagen abarbeiten — Fundament (Remote, CI, Lockfiles, Off-Site-Backup), Sync Suggestions, Agent 1b (Dienst, Heartbeat, Command-Queue), Security-Querschnitt (Audit, RBAC, Feature Flags), Betrieb (Observability, Staging, Retention) und Checks/Alerts.

**Architecture:** Alles bleibt im bestehenden `/opt/stack`-Monorepo und im bestehenden doku-Prozess; die Agent-API bleibt das eigene Modul `doku/agent-api.js` mit eigener Sicherheitsgrenze. Neue Tabellen kommen ausschließlich per nummerierter Migration in `doku/migrations/`. Der Collector wird zum Dienst („EMHA Agent"), behält aber jede bestehende Betriebsart. Alles, was ein Agent einreicht, bleibt Vorschlag — nie stille Überschreibung (Kap. 54).

**Tech Stack:** Node 20 / Express 4 / pg 8 / `node:test` (doku) · C# .NET 8 self-contained win-x64, wixl-MSI (Agent) · Caddy · Docker Compose · Postgres 16 · bash/cron (Betrieb)

**Spec:** `EMHA_MASTERPLAN.md` (168 Kapitel, Nutzerkopie) + `/opt/stack/docs/current-state.md` (Ist-Stand 2026-09-16) + `/opt/stack/docs/agent-api.md` + `/opt/stack/docs/phase-1a-collector.md`

**Repo:** `/opt/stack` auf dem VPS (`ssh -i ~/.ssh/emha_ed25519 root@217.154.168.105`). Alle Pfade unten relativ dazu. Alle Kommandos laufen **auf dem VPS**.

## Global Constraints

- Kap. 147 Prioritätsregel: Invarianten (147 ff.) > Zielstand (45–146) > Historie (1–44) > Quellcode. Widerspruch → markieren, rückwärtskompatible Variante wählen, nie still entscheiden.
- Kap. 148: vor jeder größeren Änderung im Commit-Text nennen: betroffene Dateien / bestehendes Verhalten / geplante Änderung / Migrationsauswirkung / Security-Auswirkung / Tests / Rollback.
- Kap. 150: Migrationen sind nummeriert und unveränderlich; `runMigrations()` in `doku/server.js:242` bricht bei geänderter Prüfsumme hart ab. Nächste freie Nummer: **006**. Nie eine angewendete Migration editieren.
- Kap. 155 (alle 15 Invarianten), insbesondere: 155.3 Kunde/Standort nur aus authentifizierter Identität; 155.9/10 Command hat Ziel-Agent + eindeutige ID + Ablauf, wird nie zweimal ausgeführt; 155.11 keine Secrets in Logs; 155.14 Mandantentrennung serverseitig getestet.
- Vereinbarte Masterplan-Abweichungen (2026-09-16, vom Nutzer freigegeben): `locations` statt `sites`; Phase 1 geteilt in 1a Collector / 1b Agent; Tests klein mit `node:test` statt vierstufig; Verzeichnisstruktur aus Kap. 149 **nicht** umgesetzt (Task A6 unten macht nur den dokumentierten Verzicht).
- Standing rules (Memory): Superuser-Bypass in jeder Policy; UTF-8-Header; INTERNAL_SECRET pro Dienst; Caddy-`handle`-Blöcke; keine Inline-Scripts; `package-lock.json` + `npm ci`; Caddyfile ist Bind-Mount → `docker compose restart caddy`, nicht `up -d`.
- Tests laufen so: `cd /opt/stack && docker run --rm -v /opt/stack/doku:/app:ro -w /app node:20-alpine node --test` — muss vor **jedem** Commit grün sein (aktuell 31/31).
- **Seit E5 (2026-09-16 abends): Änderungen zuerst mit `/opt/stack-staging/scripts/staging/deploy.sh` auf Staging, dort prüfen, dann `/opt/stack/scripts/promote.sh` (Kap. 157).**
- Deploy doku: `cd /opt/stack && docker compose build doku && docker compose up -d doku && docker compose logs --tail 20 doku`
- Deploy Agent: `cd /opt/stack/agent && ./build.sh` → `agent/dist/EmhaCollector.{exe,msi}` (Bind-Mount in doku, kein doku-Neustart nötig).
- Commit-Sprache Deutsch, Stil wie die Historie (`git log --oneline`): ein Satz, der sagt, was sich für den Nutzer ändert. Trailer: `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` + `Claude-Session: https://claude.ai/code/session_01TknNjLeizyQSrfB6AGvi4Q`.
- **Stopp-Regeln für den autonomen Lauf** (vom Nutzer 2026-09-16 vorgegeben): anhalten nur bei (a) Entscheidung, die nur der Nutzer treffen kann → in Abschnitt „Offen für dich" eintragen und mit dem nächsten unabhängigen Task weitermachen; (b) Änderung an echten Kundendaten in doku (`general_devices`, `it_users`, `network_overview`, Passwörter) außerhalb des vorgesehenen Review-Pfads; (c) Task-Test nach zwei Versuchen weiter rot.

---

## Blockübersicht und Reihenfolge

| Block | Inhalt | Tasks | Abhängigkeit |
|---|---|---|---|
| A | Fundament: Remote, Lockfiles, CI, Off-Site-Backup, Restore-Test, Repo-Doku | A1–A6 | — (A1/A4 brauchen Entscheidung) |
| B | Sync Suggestions + RMM-Ist-Ebene am Gerät (Kap. 54–56, 122) | B1–B5 | — |
| C | Agent 1b: Dienst, Heartbeat, Command-Queue, erste sichere Commands (Kap. 9, 18–19, 101–105, 127–130, 152–153) | C1–C9 | B (für RUN_INVENTORY-Anzeige), D1 (request_id) |
| D | Security-Querschnitt: Audit v2, RBAC-Matrix `rmm.*`, Feature Flags, Rate-Limits, Mandanten-Negativtests (Kap. 28, 78, 109–116, 123–124, 154, 155, 162) | D1–D6 | — (D2 vor C7) |
| E | Betrieb: readiness/liveness, request_id-Logs, Retention-Job, Pagination Geräteliste, Staging-Stack (Kap. 131, 157–161) | E1–E5 | A (Staging braucht Remote nicht, aber E5 braucht Entscheidung) |
| F | Phase-2-Grundlagen: Checks, Failure Thresholds, Alert-Zustandsmaschine, dynamische Gruppen als gespeicherte Regeln (Kap. 63–69) | F1–F5 | C (Heartbeat/Metrics), D2 (Rechte) |
| G | Abschluss: Doku, current-state.md aktualisieren, Masterplan-Änderungslog, Memory | G1–G2 | alle |

Empfohlene Ausführungsreihenfolge: **A2 → A3 → D1 → B1…B5 → D2 → C1…C9 → D3…D6 → E1…E4 → F1…F5 → A1/A4/A5/E5 (sobald Entscheidungen da) → A6 → G1 → G2**.

---

## Stand nach dem ersten Lauf (2026-09-16 abends)

**Erledigt und committed (Ende-zu-Ende verifiziert):** A2, A3, B1–B5, C1–C4, C6, C7, C8, D1, D2, D4, D5, D6, E1–E4, F1–F5, A5, C9 (Melde-Stufe).
**C5 verifiziert:** Agent 2.0.2 läuft als Dienst auf dem Test-PC (Heartbeat, Befehl ausgeführt). Entscheidungen 1 (GitHub `Lupinda99/emha-stack`, gepusht), 3 (Staging auf demselben VPS, DNS liegt an) und 4 (Zertifikat wird bestellt) sind gefallen; 2 (Off-Site) zurückgestellt; 6 (MFA) bleibt bei Anmeldung.
**Wartet auf Entscheidungen:** A1 (Remote), A4 (Off-Site-Backup; Restore-Test-Skript kann unabhängig davon nachgeholt werden), E5 (Staging), C9-Installation (Zertifikat), D3 (siehe unten).
**Bewusst nicht:** A6 ist durch `docs/masterplan-aenderungen.md` erledigt.
**Migrationsnummern haben sich verschoben** (008 wurde ein Hotfix): 008 audit_setnull_grant, 009 agent_commands, 010 feature_flags, 011 checks_alerts, 012 soft_delete.

## Offen für dich (wird während des Laufs gepflegt)

| # | Frage | Blockiert | Empfehlung |
|---|---|---|---|
| 1 | Git-Remote: selbst gehostet (bare-Repo auf zweitem Host / Hetzner Storage Box via SSH) oder privates GitHub/GitLab? | A1 | **Privates GitHub-Repo** `emha-app/stack` — kostenlos, gibt Actions-CI gratis dazu (A3 nutzt das), Historie enthält keine Secrets (`.env` ist ignoriert, verifiziert). Wenn der Code das Haus nicht verlassen soll: Gitea auf demselben VPS (Task A1 Variante B). |
| 2 | Off-Site-Backup-Ziel: Hetzner Storage Box (ab 3,81 €/Monat, SFTP+rsync, Snapshots = ransomware-geschützt), IONOS-Objektspeicher (S3), oder vorhandener FTPS-Server? | A4 | **Hetzner Storage Box BX11** — rsync über SSH ohne Zusatztool (rsync ist auf dem VPS da, rclone/restic nicht), Snapshots kosten nichts extra und erfüllen Kap. 159 „gegen Löschung geschützte Kopie". |
| 3 | Staging: zweiter Compose-Stack auf demselben VPS (7,7 GB RAM, 3,6 belegt, 188 GB frei → passt) oder eigener VPS? | E5 | **Zweiter Stack auf demselben Host** (`/opt/stack-staging`, eigene DB, eigener Caddy-Host `*.staging.emha.app`, eigene Enrollment-Tokens). Eigener VPS erst, wenn RMM produktiv steuert. |
| 4 | Code-Signing-Zertifikat beschaffen? (EV/OV, Hardware-Token oder Cloud-HSM, Vorlauf Wochen) | C9 Auto-Update, nicht der Rest | **Ja, jetzt anstoßen** — ohne Signatur ist Agent-Auto-Update per Kap. 155.6 verboten und SmartScreen blockt jede neue MSI beim Kunden. `agent/build.sh` hat den Signierhaken bereits. |
| 5 | `sites` vs. `locations` | nichts mehr | erledigt: `locations` bleibt, Masterplan-Änderungslog in G1 |
| 6 | MFA-Step-Up je Aktion (Kap. 111): MFA bei der Anmeldung ist bereits aktiv (Authentik-Stage `default-authentication-mfa-validation`, 2 TOTP-Geräte). Ein Step-Up **je kritischer Aktion** ist mit Proxy-Provider-Headern nicht abbildbar. Reicht MFA bei der Anmeldung, oder soll die Sitzungsdauer für `rmm-admin` verkürzt werden (z. B. 8 h, Authentik-Policy)? | D3 | **MFA-bei-Anmeldung reicht** für die Testphase; Sitzungsdauer 8 h für `rmm-admin` als nächster Schritt, wenn mehr als eine Person RMM-Admin ist. |

---

# Block A — Fundament

### Task A1: Git-Remote anlegen und pushen

**Wartet auf:** Entscheidung 1. Bis dahin überspringen.

**Files:**
- Modify: `/root/.ssh/config` (nur bei Variante B)
- Create: `docs/betrieb/git-remote.md`

**Interfaces:**
- Produces: `origin` als Remote; A3 (CI) baut darauf auf.

- [ ] **Step 1 (Variante A, GitHub privat):** Deploy-Key erzeugen, ohne Passphrase, nur Push-Recht auf dieses eine Repo

```bash
ssh-keygen -t ed25519 -f /root/.ssh/emha_stack_deploy -N "" -C "vps-stack-deploy"
cat /root/.ssh/emha_stack_deploy.pub   # → Nutzer legt Repo an und trägt den Key als Deploy Key MIT Schreibrecht ein
```

- [ ] **Step 2:** SSH-Config-Eintrag, damit `git push` den Key nimmt

```
Host github-emha
  HostName github.com
  User git
  IdentityFile /root/.ssh/emha_stack_deploy
  IdentitiesOnly yes
```

- [ ] **Step 3:** Remote setzen, Branch benennen, pushen

```bash
cd /opt/stack
git branch -M main
git remote add origin git@github-emha:<owner>/emha-stack.git
git push -u origin main
git log origin/main --oneline | head -3   # Erwartet: dieselben drei Commits wie lokal
```

- [ ] **Step 4 (Variante B, Gitea auf dem VPS):** statt Step 1–3 einen Gitea-Container in `docker-compose.yml` (Image `gitea/gitea:1.22`, Volume `gitea_data`, Caddy-Host `git.emha.app` hinter forward_auth, Port 22 nicht exponiert — Push per HTTPS mit Token). Danach Step 3 mit `https://git.emha.app/emha/stack.git`.

- [ ] **Step 5:** Nach dem Push prüfen, dass nichts Geheimes drin ist

```bash
cd /opt/stack && git ls-files | grep -E "\.env$|\.env\.|credential|\.pfx$" ; echo "exit $?"
# Erwartet: nur .env.example, exit 0 mit genau dieser Zeile
git log -p --all -S "DOKU_ENCRYPTION_KEY=" -- . ':!.env.example' | head -5
# Erwartet: leer
```

- [ ] **Step 6:** `docs/betrieb/git-remote.md` schreiben: welcher Remote, welcher Key, wie ein neuer Host klont, wie man den Deploy-Key rotiert. Commit:

```bash
git add docs/betrieb/git-remote.md && git commit -m "Betrieb: Git-Remote dokumentiert" && git push
```

### Task A2: Lockfiles für profile, status, labels + npm ci

**Files:**
- Create: `profile/package-lock.json`, `status/package-lock.json`, `labels/package-lock.json`
- Modify: `profile/Dockerfile`, `status/Dockerfile`, `labels/Dockerfile` (COPY + `npm ci`)

- [ ] **Step 1:** Lockfiles im Container erzeugen (kein npm auf dem Host)

```bash
cd /opt/stack
for a in profile status labels; do
  docker run --rm -v "/opt/stack/$a:/app" -w /app node:20-alpine sh -c "npm install --package-lock-only --ignore-scripts && chown $(id -u):$(id -g) package-lock.json"
  test -s "$a/package-lock.json" && echo "$a ok"
done
```

- [ ] **Step 2:** In jedem der drei Dockerfiles die Zeile `COPY package.json ./` → `COPY package.json package-lock.json ./` und `RUN npm install --omit=dev` (oder `npm install`) → `RUN npm ci --omit=dev`. Vorher anschauen: `grep -n "COPY package\|RUN npm" profile/Dockerfile status/Dockerfile labels/Dockerfile`.

- [ ] **Step 3:** Bauen und starten, Health prüfen

```bash
docker compose build profile status labels && docker compose up -d profile status labels
sleep 8; for a in profile status labels; do docker compose ps $a --format '{{.Name}} {{.Status}}'; done
# Erwartet: alle drei "Up ... (healthy)"
```

- [ ] **Step 4:** Commit

```bash
git add profile/package-lock.json status/package-lock.json labels/package-lock.json profile/Dockerfile status/Dockerfile labels/Dockerfile
git commit -m "Lockfiles fuer profile, status und labels — jeder Build ist jetzt reproduzierbar"
```

### Task A3: CI — Tests und Docker-Builds bei jedem Push

Ohne Remote läuft CI lokal als Git-Hook (Step 1–2, sofort wirksam). Mit GitHub-Remote zusätzlich Step 3.

**Files:**
- Create: `scripts/ci.sh`
- Create: `.git/hooks/pre-push` (nicht versioniert) → Inhalt als `scripts/hooks/pre-push` versionieren und verlinken
- Create: `.github/workflows/ci.yml` (nur mit GitHub)

**Interfaces:**
- Produces: `scripts/ci.sh` mit Exit 0/1 — wird von Hook, GitHub Actions und Task E5 (Staging-Deploy) benutzt.

- [ ] **Step 1:** `scripts/ci.sh`

```bash
#!/bin/bash
# Alles, was vor einem Push grün sein muss (Masterplan Kap. 151: "bestehende Tests grün",
# "Docker Build erfolgreich"). Läuft identisch als pre-push-Hook, in GitHub Actions und vor
# jedem Staging-Deploy — eine Definition, drei Aufrufer.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== doku: node --test =="
docker run --rm -v "$PWD/doku:/app:ro" -w /app node:20-alpine node --test

echo "== Docker-Builds (nur Apps mit Dockerfile-Änderungen im Diff, sonst alle) =="
CHANGED="$(git diff --name-only "${CI_BASE:-HEAD~1}" HEAD 2>/dev/null | cut -d/ -f1 | sort -u || true)"
for app in doku know go profile status labels share speak lookup convert authbrand dashboard; do
  [ -f "$app/Dockerfile" ] || continue
  if [ -n "$CHANGED" ] && ! grep -qx "$app" <<<"$CHANGED"; then continue; fi
  echo "-- build $app"
  docker build -q "$app" >/dev/null
done

echo "== Caddyfile validieren =="
docker run --rm -v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile

echo "== Migrationen: keine angewendete Datei geändert =="
# Prüfsummen der angewendeten Migrationen gegen die Dateien im Repo — derselbe Check wie
# runMigrations(), nur vor dem Push statt beim Containerstart.
docker compose exec -T postgresql psql -U doku -d doku -Atc "SELECT version, checksum FROM schema_migrations" \
 | while IFS='|' read -r v c; do
     [ -f "doku/migrations/$v" ] || { echo "FEHLT: $v"; exit 1; }
     actual="$(sha256sum "doku/migrations/$v" | cut -d' ' -f1)"
     [ "$actual" = "$c" ] || { echo "GEÄNDERT: $v (Kap. 150 verletzt)"; exit 1; }
   done
echo "CI grün"
```

- [ ] **Step 2:** Hook versionieren und aktivieren

```bash
mkdir -p scripts/hooks
printf '#!/bin/bash\nexec /opt/stack/scripts/ci.sh\n' > scripts/hooks/pre-push
chmod +x scripts/ci.sh scripts/hooks/pre-push
ln -sf ../../scripts/hooks/pre-push .git/hooks/pre-push
./scripts/ci.sh   # Erwartet: "CI grün", Exit 0
```

- [ ] **Step 3 (nur GitHub):** `.github/workflows/ci.yml`

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: cd doku && node --test
      - run: docker build -q doku && docker build -q know && docker build -q go
```

(Der Migrations-Check aus Step 1 braucht die Produktiv-DB und läuft nur im Hook.)

- [ ] **Step 4:** Commit

```bash
git add scripts/ci.sh scripts/hooks/pre-push .github 2>/dev/null
git commit -m "CI: Tests, Builds, Caddyfile und Migrationsprüfsummen laufen vor jedem Push"
```

### Task A4: Off-Site-Backup mit Ransomware-Schutz

**Wartet auf:** Entscheidung 2. Plan unten für Hetzner Storage Box (rsync über SSH); für S3 statt rsync `rclone` installieren (`apt-get install rclone`) und `rclone sync` verwenden, Rest identisch.

**Files:**
- Modify: `scripts/backup.sh` (Off-Site-Schritt anhängen)
- Create: `scripts/backup-restore-test.sh`
- Create: `docs/betrieb/backup.md`

- [ ] **Step 1:** Storage-Box-Key ohne Passphrase, `authorized_keys` auf der Box eintragen (Nutzer bekommt Zugangsdaten; Key-Upload per `ssh -p23 uXXXX@uXXXX.your-storagebox.de install-ssh-key < /root/.ssh/emha_backup.pub`)

```bash
ssh-keygen -t ed25519 -f /root/.ssh/emha_backup -N "" -C "vps-backup"
```

- [ ] **Step 2:** An `scripts/backup.sh` vor der `find … -mtime` Zeile anhängen:

```bash
# --- Off-Site (Masterplan Kap. 159) ----------------------------------------------------------
# rsync über SSH auf die Storage Box. --delete NICHT gesetzt: die Box behält alles, bis ihre eigene
# Snapshot-/Aufbewahrungsregel greift — eine kompromittierte VPS-Shell kann damit nichts auf der
# Gegenseite löschen. Das ist die "gegen normale Löschung geschützte Kopie" aus Kap. 159.
OFFSITE="${BACKUP_OFFSITE:-}"           # z.B. uXXXX@uXXXX.your-storagebox.de:backups/emha
if [ -n "$OFFSITE" ]; then
  rsync -a --timeout=600 -e "ssh -p 23 -i /root/.ssh/emha_backup -o BatchMode=yes -o StrictHostKeyChecking=accept-new" \
    "$DEST" "$OFFSITE/" \
    && echo "$(date -Iseconds) off-site ok: $OFFSITE" \
    || { echo "$(date -Iseconds) OFF-SITE FEHLGESCHLAGEN" >&2; exit 2; }
fi
```

`BACKUP_OFFSITE` in `/etc/cron.d/stack-backup` statt `crontab -l` setzen (neue Datei, ersetzt den root-crontab-Eintrag):

```
BACKUP_OFFSITE=uXXXX@uXXXX.your-storagebox.de:backups/emha
15 3 * * * root /opt/stack/scripts/backup.sh >> /var/log/stack-backup.log 2>&1
```

- [ ] **Step 3:** Snapshots auf der Box aktivieren (Hetzner Robot → Storage Box → Snapshots → täglich, 14 behalten). Ohne Snapshots ist Kap. 159 nicht erfüllt — im `docs/betrieb/backup.md` als Pflichtschritt festhalten.

- [ ] **Step 4:** Einmal von Hand laufen lassen und Gegenseite prüfen

```bash
BACKUP_OFFSITE=... /opt/stack/scripts/backup.sh
ssh -p23 -i /root/.ssh/emha_backup uXXXX@uXXXX.your-storagebox.de ls -la backups/emha | tail -3
```

- [ ] **Step 5:** Restore-Test-Skript `scripts/backup-restore-test.sh` — stellt das neueste Backup in eine **Wegwerf-DB** `doku_restoretest` her, zählt Zeilen, wirft sie weg:

```bash
#!/bin/bash
# Dokumentierter Restore-Test (Kap. 159): beweist monatlich, dass aus dem Backup wirklich eine
# Datenbank wird. Berührt die Produktiv-DB nicht — eigene Datenbank, danach gelöscht.
set -euo pipefail
LATEST="$(ls -d /opt/backups/*/ | sort | tail -1)"
echo "Backup: $LATEST"
set -a; source /opt/stack/.env; set +a
PG="docker exec -i -e PGPASSWORD=$PG_PASS stack-postgresql-1 psql -U authentik -v ON_ERROR_STOP=1"
$PG -d postgres -c "DROP DATABASE IF EXISTS doku_restoretest" -c "CREATE DATABASE doku_restoretest"
gunzip -c "$LATEST/doku.sql.gz" | $PG -d doku_restoretest -q
$PG -d doku_restoretest -Atc "SELECT 'general_devices='||count(*) FROM general_devices UNION ALL SELECT 'customers='||count(*) FROM customers UNION ALL SELECT 'migrations='||count(*) FROM schema_migrations"
$PG -d postgres -c "DROP DATABASE doku_restoretest"
tar tzf "$LATEST/stack-config.tar.gz" opt/stack/.env >/dev/null && echo ".env im Config-Backup: ok"
echo "$(date -Iseconds) Restore-Test erfolgreich"
```

Ausführen; Erwartung: drei Zählzeilen > 0, „Restore-Test erfolgreich". Cron: `0 4 1 * * root /opt/stack/scripts/backup-restore-test.sh >> /var/log/stack-restore-test.log 2>&1`.

- [ ] **Step 6:** `docs/betrieb/backup.md`: Was/wohin/wie oft, RPO = 24 h, RTO = 2 h (Neuinstallation Docker + `git clone` + `.env` aus stack-config.tar.gz + `psql` aus Dumps + Volumes aus tar), Restore-Schritte ausformuliert als nummerierte Befehlsliste, Snapshot-Pflicht. Commit:

```bash
git add scripts/backup.sh scripts/backup-restore-test.sh docs/betrieb/backup.md
git commit -m "Backup: Off-Site-Kopie mit Schutz gegen Loeschung, monatlicher Restore-Test, RPO/RTO dokumentiert"
```

### Task A5: Soft Delete für Kunden und Geräte (Kap. 34, offen seit current-state #11)

**Files:**
- Create: `doku/migrations/011_soft_delete.sql` (Nummer nach Ausführungsreihenfolge, siehe Migrationsplan in Block B)
- Modify: `doku/server.js:479` (`DELETE /api/customers/:id`), Geräte-Löschroute (`grep -n "DELETE FROM general_devices" doku/server.js`)
- Test: `doku/soft-delete.test.js`

- [ ] **Step 1:** Migration

```sql
-- 011_soft_delete.sql — Löschen wird zu "als gelöscht markieren" (Masterplan Kap. 34)
-- Ein versehentlicher Klick auf "Kunde löschen" darf nicht mehr 124 Geräte samt Passwörtern
-- unwiederbringlich entfernen. Alle Listen filtern deleted_at IS NULL; ein Admin kann 30 Tage lang
-- wiederherstellen, danach räumt der Retention-Job (Task E3) endgültig auf.
ALTER TABLE customers       ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_customers_alive ON customers (id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_gdev_alive      ON general_devices (customer_id) WHERE deleted_at IS NULL;
```

- [ ] **Step 2:** Test zuerst — die Filterfunktion ist rein:

```js
// doku/soft-delete.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { aliveOnly } = require("./soft-delete");
test("gelöschte Zeilen fallen aus Listen heraus", () => {
  const rows = [{ id: 1, deleted_at: null }, { id: 2, deleted_at: "2026-09-16T00:00:00Z" }];
  assert.deepEqual(aliveOnly(rows).map((r) => r.id), [1]);
});
```

- [ ] **Step 3:** `doku/soft-delete.js`

```js
// Soft Delete (Kap. 34): "löschen" markiert, ein Aufräumjob entfernt später (Task E3).
const GRACE_DAYS = 30;
function aliveOnly(rows) { return rows.filter((r) => !r.deleted_at); }
module.exports = { aliveOnly, GRACE_DAYS };
```

- [ ] **Step 4:** In `server.js` jedes `SELECT … FROM customers` und `FROM general_devices` in Listen-/Detail-Routen um `AND deleted_at IS NULL` ergänzen (Liste: `grep -n "FROM customers\|FROM general_devices" doku/server.js`). Die beiden DELETE-Routen werden zu `UPDATE … SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`; Audit-Action bleibt `deleted`. Neue Admin-Route `POST /api/customers/:id/restore` (`isAdminReq` Pflicht) setzt `deleted_at = NULL`, Audit `restored`. Attachment-Cleanup aus dem alten Customer-Delete (Memory: „wiped attachments on disk") wandert nach E3.
- [ ] **Step 5:** Tests + Deploy + Kurzcheck: Kunde anlegen, löschen, `SELECT deleted_at FROM customers WHERE name='…'` gesetzt, Liste zeigt ihn nicht, `restore` bringt ihn zurück. Commit `Loeschen ist jetzt umkehrbar: Kunden und Geraete werden 30 Tage aufbewahrt`.

### Task A6: Verzicht auf Kap.-149-Verzeichnisstruktur dokumentieren

**Files:** Modify `docs/current-state.md` (Abschnitt B1 #2)

- [ ] **Step 1:** Unter B1 #2 den Status auf **ENTSCHIEDEN: nicht umgesetzt** setzen mit Begründung: 14 Dienste × eigenes Dockerfile mit `COPY`-Pfaden + Bind-Mounts in `docker-compose.yml` + Caddy-Bezüge — ein reiner Verschiebe-Commit wäre ~60 Pfadänderungen ohne fachlichen Nutzen; die Sicherheitsgrenze, die Kap. 149 mit `apps/agent-api` erreichen will, ist bereits durch das getrennte Modul `doku/agent-api.js` + eigenen Caddy-`handle`-Block erreicht. Wiedervorlage, wenn `apps/worker` (Task E3) mehr als ein Skript wird.
- [ ] **Step 2:** Commit `Doku: Verzeichnisstruktur aus Kap. 149 bewusst nicht umgesetzt, Begruendung festgehalten`.

---

## Migrationsplan (Nummern nach Ausführungsreihenfolge, unveränderlich sobald angewendet)

| Nr. | Datei | Task |
|---|---|---|
| 006 | `006_audit_v2.sql` | D1 |
| 007 | `007_sync_suggestions.sql` | B1 |
| 008 | `008_feature_flags.sql` | D4 |
| 009 | `009_agent_commands.sql` | C1 |
| 010 | `010_checks_alerts.sql` | F1 |
| 011 | `011_soft_delete.sql` | A5 |

Jede Migration wird VOR dem Deploy auf einer Wegwerf-DB geprobt (Kap. 150 „auf bestehender Produktionsdatenbank testbar"):

```bash
# Muster — <NNN> einsetzen
set -a; source /opt/stack/.env; set +a
PG="docker exec -i -e PGPASSWORD=$PG_PASS stack-postgresql-1 psql -U authentik -v ON_ERROR_STOP=1"
$PG -d postgres -c "DROP DATABASE IF EXISTS doku_migtest" -c "CREATE DATABASE doku_migtest TEMPLATE doku"
$PG -d doku_migtest -f - < doku/migrations/<NNN>_*.sql && echo "Migration <NNN> ok"
$PG -d postgres -c "DROP DATABASE doku_migtest"
```

(`TEMPLATE doku` braucht eine kurze Pause ohne offene Verbindungen; wenn es „being accessed by other users" meldet: `docker compose stop doku`, Probe, `docker compose start doku` — Ausfall ~5 s.)

---

# Block B — Sync Suggestions und RMM-Ist-Ebene (Kap. 54–56, 122)

Kern: Der bereits vorhandene `device-match.diffFields(candidate, row)` liefert `{fills, appends, conflicts}` — genau die Vorschläge, die Kap. 55 persistieren will. Neu ist nur: (1) beim Inventar-Eingang automatisch rechnen und speichern statt erst im Import-Dialog, (2) am Gerät anzeigen mit `[Übernehmen] [Ignorieren] [Für dieses Feld künftig automatisch]`, (3) RMM-Rohwerte als eigene read-only Ebene zeigen.

### Task B1: Tabelle + reine Vorschlagslogik

**Files:**
- Create: `doku/migrations/007_sync_suggestions.sql`
- Create: `doku/sync-suggestions.js`
- Test: `doku/sync-suggestions.test.js`

**Interfaces:**
- Consumes: `device-match.diffFields(candidate, row)`, `device-match.IMPORT_FIELDS`
- Produces: `buildSuggestions(candidate, row) → [{field_name, documented_value, detected_value, kind}]` (`kind` ∈ `fill|conflict|append`); `candidateFromInventory(payload) → candidate` (Collector-JSON → Feldobjekt mit `name, ip_adresse, mac_adresse, os, geraetetyp, bemerkungen, machine_guid, smbios_uuid, serial, ad_object_guid`); `AUTO_FIELD_RULES` Tabelle `rmm_sync_field_rules`.

- [ ] **Step 1:** Migration

```sql
-- 007_sync_suggestions.sql — persistierte Doku-Vorschläge (Masterplan Kap. 54, 55, 122)
-- Bisher entstanden Vorschläge nur flüchtig im Import-Dialog. Jetzt erzeugt jeder Inventar-
-- Eingang eines verknüpften Agenten Vorschläge, die am Gerät liegen bleiben, bis ein Mensch
-- entscheidet. site_id aus Kap. 55 heißt hier location_id (vereinbarte Abweichung).
CREATE TABLE IF NOT EXISTS rmm_sync_suggestions (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  upload_id         INTEGER REFERENCES rmm_inventory_uploads(id) ON DELETE SET NULL,
  field_name        TEXT NOT NULL,
  documented_value  TEXT NOT NULL DEFAULT '',
  detected_value    TEXT NOT NULL DEFAULT '',
  -- fill | conflict | append  (aus device-match.diffFields)
  kind              TEXT NOT NULL,
  -- pending | accepted | ignored | superseded  (Kap. 55)
  status            TEXT NOT NULL DEFAULT 'pending',
  detected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at       TIMESTAMPTZ,
  reviewed_by       TEXT NOT NULL DEFAULT ''
);
-- "Ein neuer Agent-Wert ersetzt einen alten offenen Vorschlag desselben Feldes": genau ein
-- offener Vorschlag je Gerät und Feld.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_pending_unique
  ON rmm_sync_suggestions (general_device_id, field_name) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_sync_customer_pending
  ON rmm_sync_suggestions (customer_id) WHERE status = 'pending';

-- "Für dieses Feld künftig automatisch übernehmen" (Kap. 54, dritte Aktion). Pro Gerät und Feld;
-- ein Eintrag mit general_device_id NULL gilt kundenweit.
CREATE TABLE IF NOT EXISTS rmm_sync_field_rules (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE CASCADE,
  field_name        TEXT NOT NULL,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id, general_device_id, field_name)
);
```

- [ ] **Step 2:** Test zuerst

```js
// doku/sync-suggestions.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const ss = require("./sync-suggestions");

const row = { name: "PC-023", ip_adresse: "192.168.1.20", mac_adresse: "AA:BB:CC:DD:EE:01", os: "Windows 10",
  geraetetyp: "Workstation", bemerkungen: "", machine_guid: "1111", smbios_uuid: "2222", serial: "ABC", ad_object_guid: "" };

test("Konflikt IP alt/neu wird zum Vorschlag", () => {
  const out = ss.buildSuggestions({ ...row, ip_adresse: "192.168.1.35" }, row);
  assert.deepEqual(out, [{ field_name: "ip_adresse", documented_value: "192.168.1.20", detected_value: "192.168.1.35", kind: "conflict" }]);
});

test("identische Daten ergeben keinen Vorschlag", () => {
  assert.deepEqual(ss.buildSuggestions({ ...row }, row), []);
});

test("leeres Doku-Feld wird als fill vorgeschlagen, nie stillschweigend geschrieben", () => {
  const out = ss.buildSuggestions({ ...row, serial: "NEU1" }, { ...row, serial: "" });
  assert.equal(out[0].kind, "fill");
  assert.equal(out[0].documented_value, "");
});

test("Passwort/Benutzername tauchen nie als Vorschlag auf", () => {
  const out = ss.buildSuggestions({ ...row, passwort: "x", username: "y" }, row);
  assert.deepEqual(out, []);
});

test("candidateFromInventory mappt Collector-JSON auf Doku-Felder", () => {
  const c = ss.candidateFromInventory({ server: { hostname: "DC01", os: "Windows Server 2022", ipAddresses: ["10.0.1.10"],
    macAddresses: ["AA:BB:CC:00:00:01"], serialNumber: "SRV1", machineGuid: "m", smbiosUuid: "s", adObjectGuid: "a",
    deviceType: "Server", manufacturer: "Dell", model: "R450" } });
  assert.equal(c.name, "DC01");
  assert.equal(c.ip_adresse, "10.0.1.10");
  assert.equal(c.mac_adresse, "AA:BB:CC:00:00:01");
  assert.equal(c.serial, "SRV1");
  assert.equal(c.geraetetyp, "Server");
  assert.match(c.bemerkungen, /Dell R450/);
});
```

Run: `docker run --rm -v /opt/stack/doku:/app:ro -w /app node:20-alpine node --test sync-suggestions.test.js` → Erwartet: FAIL `Cannot find module './sync-suggestions'`.

- [ ] **Step 3:** `doku/sync-suggestions.js`

```js
// Doku-Vorschläge aus Agent-Daten (Masterplan Kap. 54/55/122). Rein, ohne Datenbank — dieselbe
// Regel wie im Import-Dialog, nur persistiert. Was hier NICHT passiert: irgendetwas schreiben.
const dm = require("./device-match");

function s(v) { return String(v ?? "").trim(); }

// Collector-Vollinventar → Feldobjekt in Doku-Begriffen. Nur die Felder aus IMPORT_FIELDS — damit
// ist strukturell ausgeschlossen, dass je passwort/username/location_id vorgeschlagen werden.
function candidateFromInventory(payload) {
  const srv = payload?.server || {};
  const facts = [srv.manufacturer, srv.model].map(s).filter(Boolean).join(" ");
  return {
    name: s(srv.hostname),
    ip_adresse: s((srv.ipAddresses || [])[0]),
    mac_adresse: s((srv.macAddresses || [])[0]).toUpperCase(),
    os: s(srv.os),
    geraetetyp: s(srv.deviceType),
    bemerkungen: facts,
    machine_guid: s(srv.machineGuid),
    smbios_uuid: s(srv.smbiosUuid),
    serial: s(srv.serialNumber),
    ad_object_guid: s(srv.adObjectGuid),
  };
}

function buildSuggestions(candidate, row) {
  const safe = {};
  for (const f of dm.IMPORT_FIELD_NAMES) safe[f] = candidate[f];
  const { fills, appends, conflicts } = dm.diffFields(safe, row);
  return [
    ...fills.map((x) => ({ field_name: x.field, documented_value: "", detected_value: x.value, kind: "fill" })),
    ...conflicts.map((x) => ({ field_name: x.field, documented_value: x.oldValue, detected_value: x.newValue, kind: "conflict" })),
    ...appends.map((x) => ({ field_name: x.field, documented_value: s(row[x.field]), detected_value: x.value, kind: "append" })),
  ];
}

module.exports = { candidateFromInventory, buildSuggestions };
```

- [ ] **Step 4:** Tests grün (alle, nicht nur die neue Datei). Migration proben (Muster oben). Commit:

```bash
git add doku/migrations/007_sync_suggestions.sql doku/sync-suggestions.js doku/sync-suggestions.test.js
git commit -m "Doku-Vorschlaege bekommen eine Tabelle und eine reine Vergleichslogik"
```

### Task B2: Vorschläge beim Inventar-Eingang erzeugen (Agent-API)

**Files:**
- Modify: `doku/agent-api.js` (Inventory-Handler, nach dem INSERT in `rmm_inventory_uploads`)
- Modify: `doku/server.js` — beim `agentApi.register(app, {...})`-Aufruf zusätzlich `syncSuggestions: require("./sync-suggestions")` übergeben (`grep -n "agentApi.register" doku/server.js`)
- Modify: `doku/Dockerfile` — `sync-suggestions.js` in die COPY-Zeile

**Interfaces:**
- Consumes: B1 `candidateFromInventory`, `buildSuggestions`
- Produces: Zeilen in `rmm_sync_suggestions`; Antwort `{ accepted, uploadId, suggestions: n }`

- [ ] **Step 1:** In `register(app, { pool, express, deviceMatch, logAudit, syncSuggestions })` nach dem Upload-INSERT im Inventory-Handler:

```js
      // Kap. 55: Vorschläge sofort rechnen, damit sie am Gerät liegen, ohne dass jemand den
      // Eingangskorb öffnet. Regel bleibt: nichts wird geschrieben, nur vorgeschlagen.
      let suggestionCount = 0;
      if (agent.general_device_id) {
        const devRes = await pool.query(`SELECT * FROM general_devices WHERE id = $1`, [agent.general_device_id]);
        const row = devRes.rows[0];
        if (row) {
          const list = syncSuggestions.buildSuggestions(syncSuggestions.candidateFromInventory(payload), row);
          const rules = await pool.query(
            `SELECT field_name FROM rmm_sync_field_rules
              WHERE customer_id = $1 AND (general_device_id = $2 OR general_device_id IS NULL)`,
            [agent.customer_id, row.id]
          );
          const auto = new Set(rules.rows.map((r) => r.field_name));
          for (const sgt of list) {
            if (auto.has(sgt.field_name)) {
              // Der Mensch hat für dieses Feld einmal "künftig automatisch" gesagt (Kap. 54).
              // Nur für IMPORT_FIELDS möglich — passwort/username sind dort nicht enthalten.
              const value = sgt.kind === "append" ? `${sgt.documented_value} · ${sgt.detected_value}` : sgt.detected_value;
              await pool.query(`UPDATE general_devices SET ${sgt.field_name} = $1 WHERE id = $2`, [value, row.id]);
              await pool.query(
                `INSERT INTO rmm_sync_suggestions (customer_id, location_id, general_device_id, agent_id, upload_id,
                   field_name, documented_value, detected_value, kind, status, reviewed_at, reviewed_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accepted',now(),'auto-regel')`,
                [agent.customer_id, agent.location_id, row.id, agent.id, rows[0].id,
                 sgt.field_name, sgt.documented_value, sgt.detected_value, sgt.kind]);
              await logAudit(pool, { customerId: agent.customer_id, entityType: "general_devices", entityName: row.name,
                action: "auto-sync", detail: `${sgt.field_name}: „${sgt.documented_value}" → „${sgt.detected_value}" (Feldregel)`, actor: "agent" });
              continue;
            }
            // Ein neuer Wert ersetzt den offenen Vorschlag desselben Feldes.
            await pool.query(
              `UPDATE rmm_sync_suggestions SET status = 'superseded'
                WHERE general_device_id = $1 AND field_name = $2 AND status = 'pending' AND detected_value <> $3`,
              [row.id, sgt.field_name, sgt.detected_value]);
            await pool.query(
              `INSERT INTO rmm_sync_suggestions (customer_id, location_id, general_device_id, agent_id, upload_id,
                 field_name, documented_value, detected_value, kind)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
               ON CONFLICT (general_device_id, field_name) WHERE status = 'pending' DO NOTHING`,
              [agent.customer_id, agent.location_id, row.id, agent.id, rows[0].id,
               sgt.field_name, sgt.documented_value, sgt.detected_value, sgt.kind]);
            suggestionCount++;
          }
        }
      }
      // … bestehendes logAudit bleibt …
      res.json({ accepted: true, uploadId: rows[0].id, suggestions: suggestionCount });
```

`sgt.field_name` stammt ausschließlich aus `IMPORT_FIELD_NAMES` (B1 Step 3 filtert) — die String-Interpolation in `UPDATE general_devices SET ${…}` ist deshalb kein Injektionspfad; im Code als Kommentar begründen und zusätzlich `if (!deviceMatch.IMPORT_FIELD_NAMES.includes(sgt.field_name)) continue;` davor setzen.

- [ ] **Step 2:** Integrationstest von Hand (es gibt keine DB-Tests): Inventar mit `curl` gegen die echte API schicken, wie in `docs/agent-api.md` beschrieben (Credential eines Test-Agenten). Vorher in doku beim verknüpften Testgerät die IP auf einen falschen Wert setzen. Erwartet: Antwort `suggestions: 1`, `SELECT field_name, documented_value, detected_value, status FROM rmm_sync_suggestions` zeigt genau die IP. Zweiter identischer Upload → `suggestions: 1`, aber keine zweite Zeile (Unique-Index). Testgerät danach zurücksetzen.
- [ ] **Step 3:** Deploy, Commit `Inventar eines Agenten erzeugt jetzt Doku-Vorschlaege am Geraet statt nur im Eingangskorb`.

### Task B3: Vorschläge lesen und entscheiden (doku-API)

**Files:**
- Modify: `doku/server.js` — neue Routen nach `/api/general-devices/:id/detail` (Zeile 2123 ff.)

**Interfaces:**
- Produces: `GET /api/general-devices/:id/suggestions → {items:[…]}`; `POST /api/suggestions/:id/decide {decision: "accept"|"ignore"|"accept_always"}`; `GET /api/customers/:id/suggestions-count → {pending: n}`; `detail`-Antwort bekommt `suggestions: [...]` (pending) dazu.

- [ ] **Step 1:** Routen

```js
// --- Doku-Vorschläge (Kap. 54/55/122) ---------------------------------------------------------
app.get("/api/general-devices/:id/suggestions", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*, a.hostname AS agent_hostname FROM rmm_sync_suggestions s
       LEFT JOIN rmm_agents a ON a.id = s.agent_id
      WHERE s.general_device_id = $1 AND s.status = 'pending' ORDER BY s.detected_at DESC`,
    [req.params.id]);
  res.json({ items: rows });
});

app.post("/api/suggestions/:id/decide", async (req, res) => {
  if (!getPermissions(req).canWrite) return res.status(403).json({ error: "Nur lesender Zugriff." });
  const decision = String(req.body?.decision || "");
  if (!["accept", "ignore", "accept_always"].includes(decision)) return res.status(400).json({ error: "Ungültige Entscheidung." });
  const actor = currentUser(req);
  const sRes = await pool.query(`SELECT * FROM rmm_sync_suggestions WHERE id = $1 AND status = 'pending'`, [req.params.id]);
  const sgt = sRes.rows[0];
  if (!sgt) return res.status(404).json({ error: "Vorschlag nicht gefunden oder bereits entschieden." });
  // Feldname nur aus der festen Liste — nie aus dem Request.
  if (!deviceMatch.IMPORT_FIELD_NAMES.includes(sgt.field_name)) return res.status(400).json({ error: "Unbekanntes Feld." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (decision !== "ignore") {
      const value = sgt.kind === "append" ? `${sgt.documented_value} · ${sgt.detected_value}` : sgt.detected_value;
      await client.query(`UPDATE general_devices SET ${sgt.field_name} = $1 WHERE id = $2`, [value, sgt.general_device_id]);
    }
    if (decision === "accept_always") {
      await client.query(
        `INSERT INTO rmm_sync_field_rules (customer_id, general_device_id, field_name, created_by)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [sgt.customer_id, sgt.general_device_id, sgt.field_name, actor]);
    }
    await client.query(
      `UPDATE rmm_sync_suggestions SET status = $1, reviewed_at = now(), reviewed_by = $2 WHERE id = $3`,
      [decision === "ignore" ? "ignored" : "accepted", actor, sgt.id]);
    const dev = await client.query(`SELECT name FROM general_devices WHERE id = $1`, [sgt.general_device_id]);
    await logAudit(client, { customerId: sgt.customer_id, entityType: "general_devices", entityName: dev.rows[0]?.name || "",
      action: decision === "ignore" ? "suggestion-ignored" : "suggestion-accepted",
      detail: `${sgt.field_name}: „${sgt.documented_value}" → „${sgt.detected_value}"${decision === "accept_always" ? " (künftig automatisch)" : ""}`,
      actor });
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
  res.status(204).end();
});

app.get("/api/customers/:id/suggestions-count", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS pending FROM rmm_sync_suggestions WHERE customer_id = $1 AND status = 'pending'`, [req.params.id]);
  res.json(rows[0]);
});
```

In der `detail`-Route (Zeile ~2140) das `Promise.all` um eine fünfte Abfrage erweitern und `suggestions: suggestions.rows` mit ausgeben.

- [ ] **Step 2:** Negativtest per curl ohne `X-Authentik-*` → 401 durch Caddy; mit Gruppe `doku-readonly` → 403 (Header über Authentik-Testnutzer, oder `docker compose exec doku` + lokalem curl mit `X-Internal-Auth` + `X-Authentik-Groups: doku-readonly`).
- [ ] **Step 3:** Deploy, Commit `Doku-Vorschlaege lassen sich uebernehmen, ignorieren oder fuer ein Feld dauerhaft freigeben`.

### Task B4: Panel „n erkannte Änderungen" am Gerät + Zähler in Listen (Kap. 122)

**Files:**
- Modify: `doku/public/app.js` — `deviceUeberblickHtml` (Zeile ~5683) und Geräteliste (`renderDevicesView`, ~5540), Kunden-Dashboard-Kachel (~905)
- Modify: `doku/public/style.css` (oder wo `.dash-card` definiert ist: `grep -n "\.dash-card {" doku/public/*.css`)

- [ ] **Step 1:** In `deviceUeberblickHtml` über der `ov-grid` einfügen (Daten kommen aus `detail.suggestions`):

```js
function suggestionsPanelHtml(suggestions, customerId) {
  if (!suggestions || suggestions.length === 0) return "";
  const labels = Object.fromEntries(IMPORT_FIELD_LABELS); // s.u.
  return `
    <section class="dash-card sugg-panel" style="border-left:3px solid var(--accent);">
      <header class="dash-card-head"><h2>${suggestions.length} erkannte ${suggestions.length === 1 ? "Änderung" : "Änderungen"}</h2>
        <span class="muted">vom Agenten gemeldet — nichts davon ist übernommen</span></header>
      <ul class="sugg-list">
        ${suggestions.map((s) => `
          <li class="sugg-row" data-id="${s.id}">
            <div class="sugg-field">${escapeHtml(labels[s.field_name] || s.field_name)}</div>
            <div class="sugg-values">
              <span class="sugg-old">${escapeHtml(s.documented_value || "—")}</span>
              <span class="sugg-arrow" aria-hidden="true">→</span>
              <span class="sugg-new">${escapeHtml(s.detected_value)}</span>
            </div>
            <div class="cluster">
              <button class="btn btn-sm btn-primary" data-decide="accept">Übernehmen</button>
              <button class="btn btn-sm btn-ghost" data-decide="ignore">Ignorieren</button>
              <button class="btn btn-sm btn-ghost" data-decide="accept_always" title="Dieses Feld künftig ohne Rückfrage vom Agenten übernehmen">Künftig automatisch</button>
            </div>
          </li>`).join("")}
      </ul>
    </section>`;
}
const IMPORT_FIELD_LABELS = [["name","Name"],["ip_adresse","IP-Adresse"],["mac_adresse","MAC-Adresse"],["os","Betriebssystem"],
  ["geraetetyp","Gerätetyp"],["standort","Standort (Freitext)"],["bemerkungen","Bemerkungen"],["machine_guid","Machine GUID"],
  ["smbios_uuid","SMBIOS UUID"],["serial","Seriennummer"],["ad_object_guid","AD ObjectGUID"]];
```

Event-Delegation im Geräte-Render (dort, wo bereits `.dev-back` u. ä. gebunden werden):

```js
view.querySelectorAll(".sugg-row [data-decide]").forEach((btn) => btn.addEventListener("click", async () => {
  const id = btn.closest(".sugg-row").dataset.id;
  await api(`/api/suggestions/${id}/decide`, { method: "POST", body: JSON.stringify({ decision: btn.dataset.decide }) });
  await renderDeviceDetail(customerId, deviceId); // bestehende Render-Funktion des Master-Detail-Views
}));
```

- [ ] **Step 2:** CSS (Designsystem-Tokens, keine neuen Farben): `.sugg-list{list-style:none;margin:0;padding:0;display:grid;gap:var(--space-2)} .sugg-row{display:grid;grid-template-columns:10rem 1fr auto;gap:var(--space-3);align-items:center;padding:var(--space-2) 0;border-top:1px solid var(--border)} .sugg-old{text-decoration:line-through;color:var(--text-muted)} .sugg-new{font-weight:600} @media(max-width:640px){.sugg-row{grid-template-columns:1fr}}`.
- [ ] **Step 3:** Geräteliste: Badge „n Vorschläge" am Listeneintrag — `devices-overview`-Route (Zeile 2107) um `(SELECT count(*) FROM rmm_sync_suggestions s WHERE s.general_device_id = gd.id AND s.status='pending')::int AS pending_suggestions` erweitern; im Listen-Template `${d.pending_suggestions ? `<span class="badge">${d.pending_suggestions}</span>` : ""}`. Kunden-Dashboard-Kachel „Geräte" bekommt den Wert aus `suggestions-count`.
- [ ] **Step 4:** Browser-Test (Playwright-Plugin oder Chrome): Vorschlag aus B2 Step 2 wiederholen → Panel erscheint, „Übernehmen" ändert das Feld, Panel verschwindet, Verlauf zeigt `suggestion-accepted`. Mobile-Breite 390 px prüfen (kein horizontales Scrollen).
- [ ] **Step 5:** Deploy, Commit `Geraeteansicht zeigt erkannte Aenderungen mit Uebernehmen/Ignorieren/Kuenftig automatisch`.

### Task B5: RMM-Ist-Ebene „Live-Inventar" am Gerät (Kap. 56)

**Files:**
- Modify: `doku/server.js` — `detail`-Route: neueste Inventar-Zeile des verknüpften Agenten mitliefern
- Modify: `doku/public/app.js` — Tab/Abschnitt „Live-Inventar" im Geräte-Detail

- [ ] **Step 1:** In `detail`: sechste Abfrage

```js
pool.query(
  `SELECT u.received_at, u.collector_version,
          u.payload->'server' AS server, u.payload->'collector' AS collector,
          jsonb_array_length(COALESCE(u.payload->'vms','[]'::jsonb)) AS n_vms,
          jsonb_array_length(COALESCE(u.payload->'printers','[]'::jsonb)) AS n_printers
     FROM rmm_inventory_uploads u JOIN rmm_agents a ON a.id = u.agent_id
    WHERE a.general_device_id = $1 ORDER BY u.received_at DESC LIMIT 1`, [device.id])
```

→ `liveInventory: inv.rows[0] || null` in der Antwort. Nur `server`/`collector`, nicht `users` (personenbezogen, Kap. 163 — bleibt im Review-Pfad).

- [ ] **Step 2:** Abschnitt in `deviceUeberblickHtml`, unter den Doku-Fakten, mit sichtbarem Etikett „Live-Inventar (schreibgeschützt, vom Agenten)": Hersteller, Modell, Seriennummer, OS, Rollen, Domäne, IPs, MACs, Stand (`received_at`), Collector-Version; plus `metrics` (bereits vorhanden: CPU/RAM/Disks/Uptime/Defender/Firewall/BitLocker) als „Health Summary" (Kap. 121) oben. Werte werden **nicht** in Doku-Felder kopiert.
- [ ] **Step 3:** Browser-Test, Deploy, Commit `Geraet zeigt das Live-Inventar des Agenten als eigene, schreibgeschuetzte Ebene`.

---

# Block C — Agent 1b: Dienst, Heartbeat, Command-Queue (Kap. 9, 18–19, 101–105, 115–116, 127–130, 152–153)

Grundsatz aus `agent-api.js` Kopfkommentar: bisher gibt es **bewusst** keine Command-Queue, damit ein gestohlenes Credential nur „Daten einreichen" kann. Block C hebt das kontrolliert auf. Die Sicherheitsgrenze wandert dafür in drei Mechanismen: (1) nur ein fester Katalog harmloser Commands (Kap. 19, erste Stufe: `RUN_INVENTORY`, `RUN_METRICS`, `RESTART_SERVICE`, `REBOOT` — kein Script, kein Shell), (2) jeder Command hat Ziel-Agent, ID, Ablauf, wird genau einmal ausgeführt (Kap. 127–129, 155.9/10), (3) Anlegen eines Commands verlangt serverseitig das Recht `rmm.command.<typ>` (D2) und wird auditiert; `quarantined` Agents bekommen keine Commands (Kap. 116).

Agent-Architektur: Der Collector bleibt eine EXE, bekommt aber `--service` — einen Windows-Dienst „EMHA Agent", der eine Schleife fährt: Heartbeat 60 s ± 15 s, Command-Poll 20 s ± 5 s, Messwerte 5 min, Inventar täglich. Die geplanten Aufgaben aus 1a bleiben als Rückfallebene (Dienst deaktiviert → Aufgaben laufen weiter); `--setup` legt Dienst + Aufgaben an. Dienst-Registrierung per `sc.exe` (wie `schtasks.exe` in `ScheduledTasks.cs` — kein WiX-`ServiceInstall`, wixl-Unterstützung dafür unsicher).

### Task C1: Migration Commands + Heartbeat-Felder + Kompatibilitätsmatrix

**Files:**
- Create: `doku/migrations/009_agent_commands.sql`

- [ ] **Step 1:**

```sql
-- 009_agent_commands.sql — Heartbeat, Command-Queue, Agent-Versionen (Kap. 9, 103, 127–130, 153)
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS heartbeat_state   TEXT NOT NULL DEFAULT '';   -- 'ok' | 'pending_reboot' | 'degraded', vom Agent gemeldet
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS service_mode      BOOLEAN NOT NULL DEFAULT false; -- true = Dienst, false = nur geplante Aufgaben (1a)
CREATE INDEX IF NOT EXISTS idx_agents_heartbeat ON rmm_agents (last_heartbeat_at);

-- Persistente Queue in Postgres (Kap. 103). Kein Broker; der Vertrag (poll/ack/result) ist so
-- geschnitten, dass später NATS o. ä. die Zustellung übernehmen kann, ohne den Agent zu ändern.
CREATE TABLE IF NOT EXISTS rmm_commands (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),   -- global eindeutig, Kap. 129
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,                                 -- RUN_INVENTORY | RUN_METRICS | RESTART_SERVICE | REBOOT
  params        JSONB NOT NULL DEFAULT '{}'::jsonb,           -- z.B. {"service":"Spooler"}; max 4 KB (Server prüft)
  -- queued | delivered | running | success | failed | expired | cancelled  (Kap. 103)
  status        TEXT NOT NULL DEFAULT 'queued',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,                          -- Kap. 128, Pflicht
  delivered_at  TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  exit_code     INTEGER,
  output        TEXT NOT NULL DEFAULT '',                      -- max 16 KB (Kap. 130), Server schneidet ab
  result_id     TEXT NOT NULL DEFAULT ''                       -- vom Agent, Idempotenz (Kap. 127)
);
CREATE INDEX IF NOT EXISTS idx_commands_poll ON rmm_commands (agent_id, created_at) WHERE status IN ('queued','delivered');
CREATE INDEX IF NOT EXISTS idx_commands_customer ON rmm_commands (customer_id, created_at DESC);

-- Kompatibilitätsmatrix (Kap. 153): genau eine Zeile, vom Betreiber gepflegt.
CREATE TABLE IF NOT EXISTS rmm_agent_versions (
  id                  INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  current_version     TEXT NOT NULL DEFAULT '',
  recommended_version TEXT NOT NULL DEFAULT '',
  minimum_version     TEXT NOT NULL DEFAULT '1.0.0',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO rmm_agent_versions (id) VALUES (1) ON CONFLICT DO NOTHING;
```

- [ ] **Step 2:** Auf Wegwerf-DB proben (Muster in Block B), Commit `Tabellen fuer Heartbeat, Befehlswarteschlange und Agent-Versionen`.

### Task C2: Reine Zustandsmaschine + Versionsvergleich (testbar ohne DB)

**Files:**
- Create: `doku/command-state.js`
- Test: `doku/command-state.test.js`

**Interfaces:**
- Produces: `COMMAND_TYPES` (Map Typ → `{expiresMinutes, params: {name: "string"|"none"}, permission}`), `canTransition(from, to) → bool`, `validateParams(type, params) → string|null` (Fehlertext oder null), `versionStatus(agentVersion, matrix) → "current"|"update_available"|"outdated"|"unsupported"`, `compareVersions(a, b) → -1|0|1`.

- [ ] **Step 1:** Tests

```js
// doku/command-state.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cs = require("./command-state");

test("Zustandsübergänge folgen Kap. 103", () => {
  assert.equal(cs.canTransition("queued", "delivered"), true);
  assert.equal(cs.canTransition("delivered", "running"), true);
  assert.equal(cs.canTransition("running", "success"), true);
  assert.equal(cs.canTransition("success", "running"), false);   // abgeschlossen ist final
  assert.equal(cs.canTransition("expired", "delivered"), false);
  assert.equal(cs.canTransition("queued", "cancelled"), true);
  assert.equal(cs.canTransition("running", "cancelled"), false);  // läuft schon
});

test("Parameter werden gegen den Katalog geprüft", () => {
  assert.equal(cs.validateParams("REBOOT", {}), null);
  assert.equal(cs.validateParams("RESTART_SERVICE", { service: "Spooler" }), null);
  assert.match(cs.validateParams("RESTART_SERVICE", {}), /service/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "a; b" }), /Dienstname/);
  assert.match(cs.validateParams("RUN_POWERSHELL", {}), /Unbekannter/);
});

test("Versionsstatus nach Kap. 153", () => {
  const m = { current_version: "1.5.0", recommended_version: "1.4.0", minimum_version: "1.2.0" };
  assert.equal(cs.versionStatus("1.5.0", m), "current");
  assert.equal(cs.versionStatus("1.4.2", m), "update_available");
  assert.equal(cs.versionStatus("1.3.0", m), "outdated");
  assert.equal(cs.versionStatus("1.1.9", m), "unsupported");
  assert.equal(cs.versionStatus("", m), "unsupported");
});
```

- [ ] **Step 2:** Implementierung

```js
// doku/command-state.js — Zustandsautomat und Katalog der Befehle (Kap. 19, 103, 128, 153).
// Rein und datenbankfrei. Der Katalog ist bewusst kurz: was nicht hier steht, kann kein Techniker
// anlegen und kein Agent ausführen — auch nicht, wenn jemand die Datenbank direkt beschreibt.
const COMMAND_TYPES = {
  RUN_INVENTORY:   { expiresMinutes: 60 * 24, params: {},                    permission: "rmm.command.inventory" },
  RUN_METRICS:     { expiresMinutes: 30,      params: {},                    permission: "rmm.command.inventory" },
  RESTART_SERVICE: { expiresMinutes: 30,      params: { service: "string" }, permission: "rmm.command.service" },
  REBOOT:          { expiresMinutes: 10,      params: {},                    permission: "rmm.command.reboot" },
};

const TRANSITIONS = {
  queued:    ["delivered", "expired", "cancelled"],
  delivered: ["running", "success", "failed", "expired"],
  running:   ["success", "failed", "expired"],
  success: [], failed: [], expired: [], cancelled: [],
};
function canTransition(from, to) { return (TRANSITIONS[from] || []).includes(to); }

const SERVICE_NAME = /^[A-Za-z0-9_.\-]{1,80}$/;   // Windows-Dienstnamen; kein Leerzeichen, kein Shell-Zeichen
function validateParams(type, params) {
  const def = COMMAND_TYPES[type];
  if (!def) return `Unbekannter Befehlstyp: ${type}`;
  const p = params && typeof params === "object" ? params : {};
  for (const [name, kind] of Object.entries(def.params)) {
    if (kind === "string" && typeof p[name] !== "string") return `Parameter ${name} fehlt.`;
    if (name === "service" && !SERVICE_NAME.test(p[name])) return "Ungültiger Dienstname.";
  }
  for (const k of Object.keys(p)) if (!(k in def.params)) return `Unbekannter Parameter: ${k}`;
  if (JSON.stringify(p).length > 4096) return "Parameter zu groß.";
  return null;
}

function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1; }
  return 0;
}
function versionStatus(agentVersion, m) {
  if (!agentVersion || compareVersions(agentVersion, m.minimum_version) < 0) return "unsupported";
  if (compareVersions(agentVersion, m.current_version) >= 0) return "current";
  if (compareVersions(agentVersion, m.recommended_version) >= 0) return "update_available";
  return "outdated";
}

module.exports = { COMMAND_TYPES, canTransition, validateParams, compareVersions, versionStatus };
```

- [ ] **Step 3:** Tests grün, Dockerfile-COPY um `command-state.js` ergänzen, Commit `Befehlskatalog, Zustandsautomat und Versionsvergleich als reine Module mit Tests`.

### Task C3: Agent-API — Heartbeat, Poll, Ack, Result

**Files:**
- Modify: `doku/agent-api.js` (neue Endpunkte; Kopfkommentar aktualisieren — die Aussage „keine Command-Queue" ist ab hier falsch und wird durch die drei Mechanismen oben ersetzt)
- Modify: `docs/agent-api.md` (Vertrag ergänzen)

**Interfaces (Vertrag v1, additiv):**
- `POST /api/agent/v1/heartbeat` Body `{agentVersion, state, pendingReboot, serviceMode}` → `{ok, versionStatus, intervals:{heartbeatSeconds:60, pollSeconds:20, metricsSeconds:300}, quarantined}`
- `GET /api/agent/v1/commands` → `{commands:[{id, type, params, expiresAt}]}` — liefert `queued` (setzt sie auf `delivered`) **und** `delivered` (Wiederholung nach Netzfehler, Kap. 127); leer für `quarantined`
- `POST /api/agent/v1/commands/:id/result` Body `{resultId, status:"running"|"success"|"failed", exitCode, output}` → `{ok}`; gleiche `resultId` erneut → `{ok, duplicate:true}` ohne Änderung

- [ ] **Step 1:** Heartbeat

```js
  const HEARTBEAT_BODY_LIMIT = 4 * 1024;
  const heartbeatBody = express.json({ limit: HEARTBEAT_BODY_LIMIT });
  app.post("/api/agent/v1/heartbeat", heartbeatBody, requireAgent(async (req, res, agent) => {
    const b = req.body || {};
    const version = String(b.agentVersion || "").slice(0, 40);
    const state = ["ok", "pending_reboot", "degraded"].includes(b.state) ? b.state : "";
    await pool.query(
      `UPDATE rmm_agents SET last_heartbeat_at = now(), last_seen_at = now(), agent_version = COALESCE(NULLIF($1,''), agent_version),
              heartbeat_state = $2, service_mode = $3 WHERE id = $4`,
      [version, state, b.serviceMode === true, agent.id]);
    const m = (await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`)).rows[0];
    res.json({
      ok: true,
      versionStatus: commandState.versionStatus(version || agent.agent_version, m),
      // Intervalle kommen vom Server (Kap. 101 "alle Intervalle policyfähig") — heute fest, später aus Policy.
      intervals: { heartbeatSeconds: 60, pollSeconds: 20, metricsSeconds: 300 },
      quarantined: agent.status === "quarantined",
    });
  }));
```

`commandState` kommt über `register(app, {…, commandState: require("./command-state")})`.

- [ ] **Step 2:** Poll (Ablauf serverseitig erzwungen, Kap. 128)

```js
  app.get("/api/agent/v1/commands", requireAgent(async (req, res, agent) => {
    if (agent.status === "quarantined") return res.json({ commands: [] });   // Kap. 116
    await pool.query(`UPDATE rmm_commands SET status = 'expired', finished_at = now()
                       WHERE agent_id = $1 AND status IN ('queued','delivered') AND expires_at < now()`, [agent.id]);
    const { rows } = await pool.query(
      `UPDATE rmm_commands SET status = 'delivered', delivered_at = COALESCE(delivered_at, now())
        WHERE agent_id = $1 AND status IN ('queued','delivered') AND expires_at >= now()
        RETURNING id, type, params, expires_at`, [agent.id]);
    res.json({ commands: rows.map((c) => ({ id: c.id, type: c.type, params: c.params, expiresAt: c.expires_at })) });
  }));
```

- [ ] **Step 3:** Result (idempotent, Limits, Zustandsautomat)

```js
  const MAX_OUTPUT = 16 * 1024;
  app.post("/api/agent/v1/commands/:id/result", metricsBody, requireAgent(async (req, res, agent) => {
    const b = req.body || {};
    const resultId = String(b.resultId || "").slice(0, 80);
    const next = ["running", "success", "failed"].includes(b.status) ? b.status : null;
    if (!resultId || !next) return res.status(400).json({ error: "resultId und status sind Pflicht." });
    const cur = (await pool.query(`SELECT * FROM rmm_commands WHERE id = $1 AND agent_id = $2`, [req.params.id, agent.id])).rows[0];
    if (!cur) return res.status(404).json({ error: "Unbekannter Befehl." });   // fremder Agent sieht 404, nicht 403 (kein Orakel)
    if (cur.result_id === resultId) return res.json({ ok: true, duplicate: true });
    if (!commandState.canTransition(cur.status, next)) return res.status(409).json({ error: `Übergang ${cur.status} → ${next} nicht erlaubt.` });
    const output = String(b.output || "").slice(0, MAX_OUTPUT);
    await pool.query(
      `UPDATE rmm_commands SET status = $1, exit_code = $2, output = $3, result_id = $4,
              finished_at = CASE WHEN $1 IN ('success','failed') THEN now() ELSE finished_at END
        WHERE id = $5`,
      [next, Number.isInteger(b.exitCode) ? b.exitCode : null, output, resultId, cur.id]);
    if (next !== "running") {
      await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
        action: `command-${next}`, detail: `${cur.type} (${cur.id.slice(0, 8)}) exit=${b.exitCode ?? "–"}`, actor: "agent" });
    }
    res.json({ ok: true });
  }));
```

- [ ] **Step 4:** Rate-Limit-Konstante prüfen: 30/min pro Credential reicht für Heartbeat (1/min) + Poll (3/min) + Metrics (0,2/min) + Results — bleibt.
- [ ] **Step 5:** Negativtests per curl (echte URL): fremder Agent → 404; abgelaufener Command taucht im Poll nicht auf und steht danach auf `expired`; doppelter `resultId` → `duplicate:true`; `quarantined` → leere Liste. Deploy, Commit `Agent-API: Heartbeat, Befehlsabruf und Ergebnisrueckmeldung mit Ablauf und Wiederholungsschutz`.

### Task C4: Commands anlegen und ansehen (doku-API, serverseitig berechtigt)

**Files:** Modify `doku/server.js` (nach den `/api/agents/:id/*`-Routen, Zeile ~2480)

**Interfaces:**
- `POST /api/agents/:id/commands {type, params}` → `{id, expiresAt}`; Recht `COMMAND_TYPES[type].permission` über `hasPermission(req, name)` aus D2 (bis D2 fertig: `isAdminReq`).
- `GET /api/agents/:id/commands?limit=50` → `{items}`; `POST /api/commands/:id/cancel`.

- [ ] **Step 1:**

```js
app.post("/api/agents/:id/commands", async (req, res) => {
  const type = String(req.body?.type || "");
  const def = commandState.COMMAND_TYPES[type];
  if (!def) return res.status(400).json({ error: "Unbekannter Befehlstyp." });
  if (!hasPermission(req, def.permission)) return res.status(403).json({ error: "Kein Recht für diesen Befehl." });
  const err = commandState.validateParams(type, req.body?.params);
  if (err) return res.status(400).json({ error: err });
  const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id])).rows[0];
  if (!agent) return res.status(404).json({ error: "Agent nicht gefunden" });
  if (agent.status !== "active") return res.status(409).json({ error: `Agent ist ${agent.status}.` });
  if (!agent.service_mode && type !== "RUN_INVENTORY" && type !== "RUN_METRICS")
    return res.status(409).json({ error: "Dieser Agent läuft nur als geplante Aufgabe — Dienst-Modus nötig." });
  // Massenschaden-Bremse (Kap. 162): max. 20 offene REBOOTs pro Kunde.
  if (type === "REBOOT") {
    const open = (await pool.query(`SELECT count(*)::int AS n FROM rmm_commands WHERE customer_id=$1 AND type='REBOOT' AND status IN ('queued','delivered','running')`, [agent.customer_id])).rows[0].n;
    if (open >= 20) return res.status(429).json({ error: "Zu viele offene Neustarts für diesen Kunden." });
  }
  const { rows } = await pool.query(
    `INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' minutes')::interval) RETURNING id, expires_at`,
    [agent.customer_id, agent.id, type, JSON.stringify(req.body?.params || {}), currentUser(req), String(def.expiresMinutes)]);
  await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
    action: "command-created", detail: `${type} ${JSON.stringify(req.body?.params || {})}`, actor: currentUser(req) });
  res.json({ id: rows[0].id, expiresAt: rows[0].expires_at });
});

app.get("/api/agents/:id/commands", async (req, res) => {
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const { rows } = await pool.query(`SELECT * FROM rmm_commands WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2`, [req.params.id, limit]);
  res.json({ items: rows });
});

app.post("/api/commands/:id/cancel", async (req, res) => {
  const { rows } = await pool.query(
    `UPDATE rmm_commands SET status='cancelled', finished_at=now() WHERE id=$1 AND status='queued' RETURNING customer_id, agent_id, type`, [req.params.id]);
  if (rows.length === 0) return res.status(409).json({ error: "Nur wartende Befehle lassen sich abbrechen." });
  await logAudit(pool, { customerId: rows[0].customer_id, entityType: "rmm_commands", entityName: String(rows[0].agent_id),
    action: "command-cancelled", detail: rows[0].type, actor: currentUser(req) });
  res.status(204).end();
});
```

`hasPermission` bis D2: `function hasPermission(req, name) { return isAdminReq(req); }` als Platzhalter-Implementierung **mit Kommentar „wird in D2 durch die Matrix ersetzt"** — kein TODO, sondern die aktuell gültige Regel (nur Admins).

- [ ] **Step 2:** Deploy, curl-Tests (readonly → 403, unbekannter Typ → 400, `service: "a;b"` → 400), Commit `Techniker koennen einem Agenten Befehle aus dem festen Katalog erteilen`.

### Task C5: Agent — Dienstmodus mit Heartbeat/Poll/Ausführung

**Files:**
- Create: `agent/Emha.Collector/AgentService.cs` (Schleife), `agent/Emha.Collector/CommandRunner.cs`, `agent/Emha.Collector/ServiceInstaller.cs` (sc.exe)
- Modify: `agent/Emha.Collector/Program.cs` (Mode `Service`, `--service`; `--setup` ruft ServiceInstaller), `Modes.cs` (Setup/Teardown/Uninstall um Dienst erweitern), `ApiClient.cs` (Heartbeat/Poll/Result), `Config.cs` (Command-History-Datei), `Emha.Collector.csproj` (Version 2.0.0, `Microsoft.Extensions.Hosting.WindowsServices` 8.0.0)

**Interfaces:** Agent spricht exakt den Vertrag aus C3.

- [ ] **Step 1:** `ApiClient.cs` ergänzen

```csharp
public Task<Result> HeartbeatAsync(string credential, string json) => PostWithRetryAsync("/api/agent/v1/heartbeat", json, credential);
public async Task<Result> PollCommandsAsync(string credential)
{
    using var req = new HttpRequestMessage(HttpMethod.Get, _baseUrl + "/api/agent/v1/commands");
    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
    using var res = await _http.SendAsync(req);
    return new Result(res.IsSuccessStatusCode, res.StatusCode, await res.Content.ReadAsStringAsync());
}
public Task<Result> SendResultAsync(string credential, string commandId, string json) =>
    PostWithRetryAsync($"/api/agent/v1/commands/{commandId}/result", json, credential);
```

(`_http`/`_baseUrl` heißen in der Datei ggf. anders — beim Einfügen an die vorhandenen Felder in `ApiClient(string baseUrl)` anpassen.)

- [ ] **Step 2:** `CommandRunner.cs` — führt genau den Katalog aus, nichts anderes

```csharp
// Führt Befehle aus der Warteschlange aus (Masterplan Kap. 19, erste Stufe). Ein Typ, der hier
// nicht steht, wird mit "failed" beantwortet — der Agent kennt keinen generischen Ausführungspfad.
[SupportedOSPlatform("windows")]
internal static class CommandRunner
{
    public sealed record Outcome(bool Ok, int ExitCode, string Output);

    public static async Task<Outcome> RunAsync(string type, JsonElement pars, string serverUrl)
    {
        switch (type)
        {
            case "RUN_METRICS":   return new(await Modes.SendMetricsAsync(serverUrl) == 0, 0, "Messwerte gesendet");
            case "RUN_INVENTORY": { var export = Program.CollectAll(serverUrl); return new(await Modes.UploadInventoryAsync(export, serverUrl) == 0, 0, "Inventar gesendet"); }
            case "RESTART_SERVICE":
            {
                var name = pars.TryGetProperty("service", out var s) ? s.GetString() ?? "" : "";
                if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"^[A-Za-z0-9_.\-]{1,80}$")) return new(false, 2, "Ungültiger Dienstname");
                using var sc = new System.ServiceProcess.ServiceController(name);
                if (sc.Status == System.ServiceProcess.ServiceControllerStatus.Running) { sc.Stop(); sc.WaitForStatus(System.ServiceProcess.ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(60)); }
                sc.Start(); sc.WaitForStatus(System.ServiceProcess.ServiceControllerStatus.Running, TimeSpan.FromSeconds(60));
                return new(true, 0, $"{name} neu gestartet");
            }
            case "REBOOT":
                // Erst melden, dann neu starten — sonst kommt "success" nie an.
                Process.Start(new ProcessStartInfo("shutdown.exe", "/r /t 30 /c \"Neustart durch EMHA\"") { UseShellExecute = false, CreateNoWindow = true });
                return new(true, 0, "Neustart in 30 s eingeleitet");
            default:
                return new(false, 3, $"Unbekannter Befehlstyp {type}");
        }
    }
}
```

`Program.CollectAll(serverUrl)` = der bestehende Sammel-Block aus `RunAsync` (ab `var export = new ExportRoot();`) in eine statische Methode ausgelagert, damit Dienst und CLI denselben Code nutzen. `System.ServiceProcess.ServiceController` 8.0.0 als PackageReference.

- [ ] **Step 3:** `AgentService.cs` — Schleife mit Jitter (Kap. 102) und lokaler Command-History (Kap. 129)

```csharp
[SupportedOSPlatform("windows")]
internal sealed class AgentService : BackgroundService
{
    private readonly string _serverUrl;
    private readonly Random _rnd = new();
    private int _heartbeatSec = 60, _pollSec = 20, _metricsSec = 300;
    private DateTime _nextHeartbeat = DateTime.MinValue, _nextPoll = DateTime.MinValue, _nextMetrics = DateTime.MinValue, _nextInventory;
    private readonly HashSet<string> _done = Config.LoadCommandHistory();   // ausgeführte IDs, max. 1000, persistent

    public AgentService(string serverUrl) { _serverUrl = serverUrl; _nextInventory = NextDaily(); }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        Config.Log("Dienst gestartet");
        var api = new ApiClient(_serverUrl);
        while (!ct.IsCancellationRequested)
        {
            var cred = Config.LoadCredential();
            if (cred.Length == 0) { await Task.Delay(TimeSpan.FromMinutes(1), ct); continue; }
            var now = DateTime.UtcNow;
            try
            {
                if (now >= _nextHeartbeat) { await HeartbeatAsync(api, cred); _nextHeartbeat = now.AddSeconds(Jitter(_heartbeatSec, 0.25)); }
                if (now >= _nextPoll)      { await PollAsync(api, cred); _nextPoll = now.AddSeconds(Jitter(_pollSec, 0.25)); }
                if (now >= _nextMetrics)   { await Modes.SendMetricsAsync(_serverUrl); _nextMetrics = now.AddSeconds(Jitter(_metricsSec, 0.1)); }
                if (now >= _nextInventory) { await Modes.UploadInventoryAsync(Program.CollectAll(_serverUrl), _serverUrl); _nextInventory = NextDaily(); }
            }
            catch (Exception ex) { Config.Log($"Dienst: {ex.Message}"); }
            await Task.Delay(TimeSpan.FromSeconds(5), ct);
        }
    }

    private double Jitter(int baseSec, double frac) => baseSec * (1 + (_rnd.NextDouble() * 2 - 1) * frac);
    private DateTime NextDaily() { var t = DateTime.UtcNow.Date.AddHours(3).AddMinutes(Math.Abs(Environment.MachineName.GetHashCode()) % 60); return t > DateTime.UtcNow ? t : t.AddDays(1); }

    private async Task HeartbeatAsync(ApiClient api, string cred)
    {
        var body = JsonSerializer.Serialize(new { agentVersion = Program.Version, state = "ok", serviceMode = true });
        var r = await api.HeartbeatAsync(cred, body);
        if (!r.Ok) { Config.WriteStatus(false, ApiClient.Describe(r)); return; }
        using var doc = JsonDocument.Parse(r.Body);
        if (doc.RootElement.TryGetProperty("intervals", out var iv))
        { _heartbeatSec = iv.GetProperty("heartbeatSeconds").GetInt32(); _pollSec = iv.GetProperty("pollSeconds").GetInt32(); _metricsSec = iv.GetProperty("metricsSeconds").GetInt32(); }
        Config.WriteStatus(true, "Verbunden");
    }

    private async Task PollAsync(ApiClient api, string cred)
    {
        var r = await api.PollCommandsAsync(cred);
        if (!r.Ok) return;
        using var doc = JsonDocument.Parse(r.Body);
        foreach (var c in doc.RootElement.GetProperty("commands").EnumerateArray())
        {
            var id = c.GetProperty("id").GetString() ?? "";
            if (_done.Contains(id)) continue;                                   // Kap. 129: nie zweimal
            if (DateTime.Parse(c.GetProperty("expiresAt").GetString()!) < DateTime.UtcNow) continue; // Kap. 128
            _done.Add(id); Config.SaveCommandHistory(_done);                    // VOR der Ausführung persistieren
            var type = c.GetProperty("type").GetString() ?? "";
            var resultId = Guid.NewGuid().ToString("N");
            await api.SendResultAsync(cred, id, JsonSerializer.Serialize(new { resultId, status = "running" }));
            var o = await CommandRunner.RunAsync(type, c.GetProperty("params"), _serverUrl);
            await api.SendResultAsync(cred, id, JsonSerializer.Serialize(new { resultId, status = o.Ok ? "success" : "failed", exitCode = o.ExitCode, output = o.Output.Length > 16000 ? o.Output[..16000] : o.Output }));
            Config.Log($"Befehl {type} ({id[..8]}): {(o.Ok ? "ok" : "fehlgeschlagen")} — {o.Output}");
        }
    }
}
```

`Config.LoadCommandHistory()/SaveCommandHistory()` = JSON-Array in `%ProgramData%\EMHA\Collector\commands.json`, auf die letzten 1000 IDs gekürzt.

- [ ] **Step 4:** `ServiceInstaller.cs` — analog zu `ScheduledTasks.cs`, per `sc.exe`:

```csharp
internal static class ServiceInstaller
{
    public const string Name = "EmhaAgent";
    public static bool Install(out string error)
    {
        var exe = Environment.ProcessPath!;
        if (!Run($"create {Name} binPath= \"\\\"{exe}\\\" --service\" start= auto DisplayName= \"EMHA Agent\" obj= LocalSystem", out error) && !error.Contains("1073")) return false; // 1073 = existiert schon
        Run($"description {Name} \"Meldet Zustand und Inventar dieses Geräts an emha.app\"", out _);
        Run($"failure {Name} reset= 86400 actions= restart/60000/restart/60000/restart/60000", out _);
        return Run($"start {Name}", out error) || error.Contains("1056");                             // 1056 = läuft schon
    }
    public static void Remove() { Run($"stop {Name}", out _); Run($"delete {Name}", out _); }
    private static bool Run(string args, out string error) { /* wie ScheduledTasks.Run, FileName = "sc.exe" */ }
}
```

- [ ] **Step 5:** `Program.cs`: `Mode.Service` + `case "--service"`; in `RunAsync` vor dem Server-URL-Check: `if (options.Mode is Mode.Service) { await Host.CreateDefaultBuilder().UseWindowsService(o => o.ServiceName = ServiceInstaller.Name).ConfigureServices(s => s.AddHostedService(_ => new AgentService(serverUrl))).Build().RunAsync(); return 0; }`. `Modes.SetupAsync` ruft nach `ScheduledTasks.Install` zusätzlich `ServiceInstaller.Install`; `Teardown`/`Uninstall` rufen `ServiceInstaller.Remove()` **vor** dem Löschen des Datenordners. Hilfetext um `--service` ergänzen. Version in csproj → `2.0.0`.
- [ ] **Step 6:** Build auf dem VPS (`agent/build.sh`), Größe prüfen (< 25 MB — Hosting-Paket kostet ~1 MB), MSI auf dem Windows-11-Testrechner des Nutzers installieren (Nutzer lädt aus doku → Kunde → Agent installieren). Prüfen: `sc query EmhaAgent` RUNNING; in doku `last_heartbeat_at` aktualisiert sich; `RUN_METRICS`-Command aus C4 → Status `success` binnen 30 s; Dienst stoppen + gleichen Command zweimal anlegen → jeder genau einmal ausgeführt; Command mit 10-Min-Ablauf, Dienst 11 Min gestoppt → `expired`, nicht ausgeführt (Kap. 151 Agent-Zusatzkriterien: Offline, Retry, Neustart, Idempotenz).
- [ ] **Step 7:** Commit `Agent 2.0: laeuft als Dienst, meldet Heartbeat und fuehrt Befehle aus dem Katalog genau einmal aus`.

### Task C6: Agenten-Oberfläche — Online-Status, Befehle, Versionen

**Files:** Modify `doku/public/app.js` (`renderAgentsView`, Zeile 6014 ff.; Geräte-Detail-Kopf ~5636), `doku/server.js` (`/api/customers/:id/agents` um `last_heartbeat_at, heartbeat_state, service_mode`, `versionStatus` erweitern)

- [ ] **Step 1:** `agents`-Route: Spalten ergänzen, `versionStatus` per `commandState.versionStatus(a.agent_version, matrix)` je Zeile (Matrix einmal vorab laden — kein N+1).
- [ ] **Step 2:** Agentenliste: Punkt `● Online` (Heartbeat < 3 min), `● Zuletzt vor 2 h`, `○ Offline` (> 24 h) — Text, nicht nur Farbe (a11y-Regel aus Memory). Badge für `versionStatus` (`current` still, `update_available` neutral, `outdated` Warnfarbe, `unsupported` Fehlerfarbe + Text). Buttons je Agent: „Inventar jetzt", „Messwerte jetzt", „Dienst neu starten…" (Prompt Dienstname), „Neustart…" (confirm mit Hostname, nur wenn `service_mode`). Ausklappbare Befehlshistorie (letzte 10, Status + Ausgabe).
- [ ] **Step 3:** Geräte-Detail-Kopf (Kap. 120): `● Online · Agent 2.0.0 · Letzter Kontakt vor 18 s` neben dem Namen, sofern ein Agent verknüpft ist.
- [ ] **Step 4:** Admin-Formular für die Versionsmatrix unter `#/rmm/agent-versionen` (drei Felder, `PUT /api/rmm/agent-versions`, `isAdminReq`); Superuser-Bypass beachten.
- [ ] **Step 5:** Browser-Test inkl. 390 px, Deploy, Commit `Agentenliste zeigt Online-Zustand, Versionsstatus und erlaubt die ersten Befehle`.

### Task C7: Mandanten-Negativtests als echte API-Tests (Kap. 155.14, 156)

Bisher gibt es keine DB-gestützten Tests. Hier kommt der kleinste Rahmen, der reicht: Tests laufen gegen eine **Wegwerf-Datenbank** im laufenden Postgres-Container und starten `agent-api.js` in-process mit einem Express-Stub.

**Files:**
- Create: `doku/test-db.js` (Helper), `doku/agent-api.test.js`
- Modify: `scripts/ci.sh` (Aufruf mit DB), `doku/package.json` (`"test": "node --test"`, `"test:db": "TEST_DB=1 node --test agent-api.test.js"`)

- [ ] **Step 1:** Helper

```js
// doku/test-db.js — Wegwerf-Datenbank für API-Tests. Nur aktiv mit TEST_DB=1 (im Container ohne
// Postgres werden die Tests übersprungen, damit `node --test` überall läuft).
const { Pool } = require("pg");
const fs = require("fs"); const path = require("path");
async function freshDb() {
  const admin = new Pool({ database: "postgres" });
  const name = `doku_test_${process.pid}`;
  await admin.query(`DROP DATABASE IF EXISTS ${name}`); await admin.query(`CREATE DATABASE ${name}`); await admin.end();
  const pool = new Pool({ database: name });
  for (const f of fs.readdirSync(path.join(__dirname, "migrations")).filter((x) => /^\d{3}_.+\.sql$/.test(x)).sort())
    await pool.query(fs.readFileSync(path.join(__dirname, "migrations", f), "utf8"));
  return { pool, async drop() { await pool.end(); const a = new Pool({ database: "postgres" }); await a.query(`DROP DATABASE ${name}`); await a.end(); } };
}
module.exports = { freshDb, enabled: process.env.TEST_DB === "1" };
```

- [ ] **Step 2:** Tests (Auszug — alle Fälle aus Kap. 156 „negative Tests" abdecken)

```js
// doku/agent-api.test.js
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { freshDb, enabled } = require("./test-db");
const agentApi = require("./agent-api");

if (!enabled) { test("agent-api (übersprungen ohne TEST_DB=1)", { skip: true }, () => {}); }
else {
  let db, server, base;
  before(async () => {
    db = await freshDb();
    const app = express();
    agentApi.register(app, { pool: db.pool, express, deviceMatch: require("./device-match"), logAudit: async () => {},
      syncSuggestions: require("./sync-suggestions"), commandState: require("./command-state") });
    server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => { server.close(); await db.drop(); });

  async function enrollAgent(customerId) {
    await db.pool.query(`INSERT INTO customers (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [customerId, `K${customerId}`]);
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, token_hash) VALUES ($1,$2)`, [customerId, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: `PC-${customerId}`, machineGuid: `guid-${customerId}`, smbiosUuid: `uuid-${customerId}` }) });
    return (await r.json());
  }

  test("Agent von Kunde A sieht Befehle von Kunde B nicht", async () => {
    const a = await enrollAgent(1), b = await enrollAgent(2);
    await db.pool.query(`INSERT INTO rmm_commands (customer_id, agent_id, type, expires_at) VALUES (2, $1, 'RUN_METRICS', now() + interval '1 hour')`, [b.agentId]);
    const r = await fetch(`${base}/api/agent/v1/commands`, { headers: { authorization: `Bearer ${a.credential}` } });
    assert.deepEqual((await r.json()).commands, []);
  });

  test("Ergebnis für fremden Command → 404", async () => {
    const a = await enrollAgent(3), b = await enrollAgent(4);
    const { rows } = await db.pool.query(`INSERT INTO rmm_commands (customer_id, agent_id, type, expires_at) VALUES (4, $1, 'RUN_METRICS', now() + interval '1 hour') RETURNING id`, [b.agentId]);
    const r = await fetch(`${base}/api/agent/v1/commands/${rows[0].id}/result`, { method: "POST", headers: { authorization: `Bearer ${a.credential}`, "content-type": "application/json" }, body: JSON.stringify({ resultId: "x", status: "success" }) });
    assert.equal(r.status, 404);
  });

  test("abgelaufener Command wird nicht zugestellt und steht danach auf expired", async () => { /* analog, expires_at = now() - 1 minute, dann SELECT status */ });
  test("widerrufenes Credential → 401", async () => { /* UPDATE rmm_agents SET status='revoked', dann heartbeat */ });
  test("doppelte resultId ändert nichts", async () => { /* zweimal success mit gleicher resultId → duplicate:true, exit_code unverändert */ });
  test("Enrollment-Token über max_uses → 401", async () => { /* max_uses=1, zweites enroll */ });
}
```

Die drei `/* analog */`-Tests **ausformulieren** — sie sind die Pflichtfälle aus Kap. 156; das Muster steht in den zwei vollständigen Tests darüber.

- [ ] **Step 3:** In `scripts/ci.sh` zusätzlich: `docker run --rm --network stack_default -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD="$PG_PASS" -v "$PWD/doku:/app:ro" -w /app node:20-alpine sh -c "npm ci --omit=dev >/dev/null && node --test agent-api.test.js"` (Netzname prüfen: `docker network ls | grep stack`). Tests grün, Commit `Mandantentrennung, Ablauf und Wiederholungsschutz der Agent-API sind jetzt getestet`.

### Task C8: Agent-API-Vertrag als OpenAPI (Kap. 152)

**Files:** Create `docs/agent-api.openapi.yaml`; Modify `docs/agent-api.md` (Link + Änderungslog)

- [ ] **Step 1:** OpenAPI 3.1 mit allen sechs Endpunkten (`enroll`, `metrics`, `inventory`, `heartbeat`, `commands` GET, `commands/{id}/result`), Schemas für Request/Response, `securitySchemes: bearer`, `x-min-agent-version` je Endpunkt. Validieren: `docker run --rm -v "$PWD/docs:/d" redocly/cli lint /d/agent-api.openapi.yaml`.
- [ ] **Step 2:** In `docs/agent-api.md` Abschnitt „Änderungen am Vertrag" mit Datum, additiv/breaking-Kennzeichnung. Commit `Agent-API als OpenAPI-Vertrag beschrieben`.

### Task C9: Agent-Update-Check (ohne Auto-Update, Kap. 96–98 nur Vorbereitung)

**Wartet auf:** Entscheidung 4 (Zertifikat). Ohne Signatur **kein** automatisches Ersetzen der EXE (Kap. 155.6).

- [ ] **Step 1:** Heartbeat-Antwort um `updateAvailable: {version, url, sha256}` erweitern, wenn `versionStatus ∈ {update_available, outdated, unsupported}` und in `agent/dist/` eine neuere signierte MSI liegt (`agentFileInfo("msi")` + `rmm_agent_versions.current_version`).
- [ ] **Step 2:** Agent loggt und zeigt im Tray „Update verfügbar" — ausführen tut er es erst, wenn `EMHA_CERT` gesetzt und die MSI-Signatur mit `Get-AuthenticodeSignature` gültig ist (Implementierung folgt nach Zertifikat, eigener Plan).
- [ ] **Step 3:** Commit `Agent erfaehrt vom Server, ob eine neue Version vorliegt — Installation folgt nach Code-Signing`.

---

# Block D — Security-Querschnitt (Kap. 28, 78, 109–116, 123–124, 154, 155, 162)

### Task D1: Audit v2 — request_id, session_id, source_ip, result, Gerät/Agent (Kap. 112), append-only (Kap. 113)

**Files:**
- Create: `doku/migrations/006_audit_v2.sql`
- Create: `doku/request-context.js` (Middleware)
- Modify: `doku/server.js` — `logAudit` (Zeile 353) erweitern, Middleware einhängen, Audit-Liste (`/api/audit-log`, 4288) um neue Spalten
- Modify: `doku/public/app.js` — Verlauf zeigt `result`, `source_ip` (Admin), `device`
- Test: `doku/request-context.test.js`

- [ ] **Step 1:** Migration

```sql
-- 006_audit_v2.sql — strukturiertes Audit (Kap. 112) und append-only (Kap. 113)
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS request_id TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS session_id TEXT NOT NULL DEFAULT '';   -- Authentik-Session-Hash, nie der Cookie
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS source_ip  TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS result     TEXT NOT NULL DEFAULT 'ok';  -- ok | denied | error
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS device_id  INTEGER;                     -- kein FK: überlebt Löschung (Kap. 113)
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS agent_id   INTEGER;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS location_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_audit_request ON audit_log (request_id) WHERE request_id <> '';

-- Append-only für die App-Rolle: UPDATE/DELETE auf audit_log sind ab jetzt technisch unmöglich.
-- Läuft als Rolle "doku"; die Superuser-Rolle "authentik" (Backups) bleibt unberührt.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM doku;
```

Probe auf Wegwerf-DB; danach `docker compose exec postgresql psql -U doku -d doku -c "DELETE FROM audit_log WHERE false"` → Erwartet: `permission denied for table audit_log`.

- [ ] **Step 2:** Test + Middleware

```js
// doku/request-context.test.js
const { test } = require("node:test"); const assert = require("node:assert/strict");
const { contextOf } = require("./request-context");
test("request_id kommt aus dem Header oder wird erzeugt, IP aus X-Forwarded-For (erster Eintrag)", () => {
  const c = contextOf({ get: (h) => ({ "x-request-id": "abc", "x-forwarded-for": "1.2.3.4, 10.0.0.1", "x-authentik-uid": "u1" }[h.toLowerCase()]) , ip: "10.0.0.1" });
  assert.equal(c.requestId, "abc"); assert.equal(c.sourceIp, "1.2.3.4"); assert.equal(c.sessionId.length, 16);
  const d = contextOf({ get: () => undefined, ip: "10.0.0.1" });
  assert.match(d.requestId, /^[0-9a-f]{16}$/);
});
```

```js
// doku/request-context.js — request_id / session_id / source_ip je Anfrage (Kap. 112, 158).
const crypto = require("crypto");
function contextOf(req) {
  const rid = String(req.get("x-request-id") || "").slice(0, 64) || crypto.randomBytes(8).toString("hex");
  const xff = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  const uid = String(req.get("x-authentik-uid") || "");
  return { requestId: rid, sourceIp: xff || req.ip || "", sessionId: uid ? crypto.createHash("sha256").update(uid).digest("hex").slice(0, 16) : "" };
}
function middleware(req, res, next) { req.ctx = contextOf(req); res.set("X-Request-Id", req.ctx.requestId); next(); }
module.exports = { contextOf, middleware };
```

Caddy: im `doku.emha.app`-Block **beiden** `reverse_proxy`-Aufrufen `header_up X-Request-Id {http.request.uuid}` geben (Caddy erzeugt die UUID) — Caddyfile ist Bind-Mount → `docker compose restart caddy`.

- [ ] **Step 3:** `logAudit(db, {…, req, result, deviceId, agentId, locationId})` — neue optionale Felder; wenn `req` übergeben, werden `request_id/session_id/source_ip` aus `req.ctx` gefüllt. Alle bestehenden Aufrufe bleiben gültig (Felder optional). Die ~40 Aufrufstellen (`grep -c "logAudit(" doku/server.js`) bekommen `req` mitgegeben (mechanisch: `logAudit(pool, {` → `logAudit(pool, { req,` in Handlern, wo `req` im Scope ist). Zentraler Fehler-Handler (existiert laut Memory) schreibt bei 5xx einen Audit-Eintrag `action: "error", result: "error"` mit `request_id`, ohne Stacktrace-Inhalte.
- [ ] **Step 4:** Verlauf-UI: Spalte „Ergebnis" (ok/abgelehnt/Fehler als Text), Filter nach `request_id` (Deep-Link `#/verlauf?request=…`), `source_ip` nur für Admins sichtbar (Kap. 163). Deploy, Commit `Verlauf ist jetzt unveraenderlich und traegt Anfrage-ID, Sitzung, Herkunft und Ergebnis`.

### Task D2: Rechte-Matrix `rmm.*` serverseitig (Kap. 28, 78, 123–124)

Bestehende Gruppen bleiben (`admins`, `doku-readonly`, `doku-no-secrets`, `tool-*`). Neu: Authentik-Gruppen `rmm-operator` (Inventar/Messwerte/Dienst-Neustart) und `rmm-admin` (zusätzlich Reboot, Quarantäne, Revoke, Versionsmatrix, Feature Flags). `admins` bypasst alles (Standing Rule).

**Files:**
- Create: `doku/permissions.js`, `doku/permissions.test.js`
- Modify: `doku/server.js` — `getPermissions` (317) nutzt das Modul; `hasPermission(req, name)` ersetzt den C4-Platzhalter; jede `/api/agents/*`, `/api/commands/*`, `/api/rmm/*`-Route bekommt den passenden Check

- [ ] **Step 1:** Test

```js
const { test } = require("node:test"); const assert = require("node:assert/strict");
const { permissionsFor } = require("./permissions");
test("admins können alles", () => assert.equal(permissionsFor(["admins"]).has("rmm.command.reboot"), true));
test("rmm-operator darf Inventar und Dienst, nicht Reboot", () => {
  const p = permissionsFor(["rmm-operator"]);
  assert.equal(p.has("rmm.command.inventory"), true); assert.equal(p.has("rmm.command.service"), true);
  assert.equal(p.has("rmm.command.reboot"), false); assert.equal(p.has("rmm.agent.revoke"), false);
});
test("readonly verliert alles Schreibende, auch rmm", () => assert.equal(permissionsFor(["rmm-admin", "doku-readonly"]).has("rmm.command.inventory"), false));
```

- [ ] **Step 2:** Modul

```js
// doku/permissions.js — Rechte-Matrix (Kap. 28, 78, 123). Gruppen kommen aus Authentik; die
// Auswertung passiert ausschließlich hier und serverseitig (Kap. 124). "admins" ist Superuser.
const GROUP_GRANTS = {
  "rmm-operator": ["rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.agent.link"],
  "rmm-admin":    ["rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.command.reboot",
                   "rmm.agent.link", "rmm.agent.revoke", "rmm.agent.quarantine", "rmm.versions.edit", "rmm.flags.edit",
                   "rmm.checks.edit", "rmm.alerts.ack"],
};
const ALL = new Set(Object.values(GROUP_GRANTS).flat().concat(["doku.write", "doku.secrets"]));
const WRITE_PERMS = [...ALL].filter((p) => p !== "rmm.view" && p !== "doku.secrets");

function permissionsFor(groups) {
  const set = new Set(["rmm.view"]);
  if (groups.includes("admins")) return new Set(ALL);
  for (const g of groups) for (const p of GROUP_GRANTS[g] || []) set.add(p);
  if (!groups.includes("doku-readonly")) set.add("doku.write"); else for (const p of WRITE_PERMS) set.delete(p);
  if (!groups.includes("doku-no-secrets")) set.add("doku.secrets");
  return set;
}
module.exports = { permissionsFor, GROUP_GRANTS };
```

- [ ] **Step 3:** In `server.js`: `getPermissions(req)` liefert zusätzlich `set: permissionsFor(groups)`; `function hasPermission(req, name) { return getPermissions(req).set.has(name); }`. Routen absichern: `agents/:id/link` → `rmm.agent.link`, `revoke` → `rmm.agent.revoke`, neue `POST /api/agents/:id/quarantine` (Status ↔ `quarantined`, Audit) → `rmm.agent.quarantine`, `create-device` → `doku.write`, `rmm/agent-versions` → `rmm.versions.edit`. Jede Ablehnung wird auditiert mit `result: "denied"` (Kap. 155.15).
- [ ] **Step 4:** In Authentik die beiden Gruppen anlegen (Admin-API oder UI; Memory: Provider-Felder diffen, nicht überschreiben) und den Nutzer testweise in `rmm-operator` stecken → Reboot-Button muss 403 liefern; wieder `admins`. `docs/betrieb/rechte.md` mit der Matrix als Tabelle. Commit `Rechte fuer RMM-Funktionen: rmm-operator und rmm-admin, serverseitig ausgewertet`.

### Task D3: MFA-Step-Up für kritische Funktionen (Kap. 111)

Authentik kann eine Re-Authentifizierung erzwingen. Umsetzung ohne eigenen Code in doku: kritische Aktionen (`REBOOT`, `revoke`, `quarantine`, Versionsmatrix, Feature Flags) prüfen das Alter der Anmeldung.

- [ ] **Step 1:** Authentik: im Proxy-Provider für doku die Header-Weitergabe `X-Authentik-Auth-Time` (Authentik liefert `auth_time` im Session-Scope; falls im verwendeten Release nicht als Header verfügbar → im `/api/me`-Aufruf über den Outpost-Userinfo-Endpoint `/outpost.goauthentik.io/auth/nginx` lesen; welche Variante geht, im Task-Ergebnis festhalten).
- [ ] **Step 2:** `requireFreshAuth(req, maxMinutes = 15)` in `server.js`: liest `auth_time`, bei älter als 15 min → 401 `{error: "Bitte erneut anmelden.", reauth: "/outpost.goauthentik.io/start?rd=…"}`; Frontend fängt `reauth` ab und leitet um. An die fünf kritischen Routen hängen.
- [ ] **Step 3:** In Authentik einen Step-Up-Flow mit TOTP/WebAuthn-Stage für die Gruppe `rmm-admin` konfigurieren (Nutzer richtet seinen zweiten Faktor ein — Stopp-Regel a: Entscheidung TOTP vs. WebAuthn beim Nutzer erfragen, Rest weiterbauen). Commit `Kritische RMM-Aktionen verlangen eine frische Anmeldung`.

### Task D4: Feature Flags (Kap. 154)

**Files:** Create `doku/migrations/008_feature_flags.sql`, `doku/feature-flags.js` + Test; Modify `server.js` (Routen `GET/PUT /api/rmm/flags`), `app.js` (Admin-Seite `#/rmm/flags`)

- [ ] **Step 1:** Migration

```sql
-- 008_feature_flags.sql — Freischaltung riskanter Funktionen je Ebene (Kap. 154)
CREATE TABLE IF NOT EXISTS rmm_feature_flags (
  id          SERIAL PRIMARY KEY,
  flag        TEXT NOT NULL,                       -- z.B. reboot_command, auto_remediation
  -- global | customer | location | device ; scope_id NULL bei global
  scope       TEXT NOT NULL DEFAULT 'global',
  scope_id    INTEGER,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (flag, scope, scope_id)
);
INSERT INTO rmm_feature_flags (flag, scope, enabled) VALUES ('reboot_command','global',false), ('service_restart_command','global',true), ('auto_remediation','global',false) ON CONFLICT DO NOTHING;
```

- [ ] **Step 2:** `feature-flags.js`: `resolve(flagRows, {customerId, locationId, deviceId}) → bool` — spezifischste Ebene gewinnt (device > location > customer > global), Default false. Test mit vier Ebenen. `isEnabled(pool, flag, ctx)` lädt die Zeilen des Flags (eine Abfrage) und ruft `resolve`.
- [ ] **Step 3:** In C4 `POST /api/agents/:id/commands`: `REBOOT` verlangt `isEnabled("reboot_command", {customerId, locationId, deviceId})`, sonst 403 `Funktion für dieses Gerät nicht freigeschaltet`. Admin-UI: Tabelle Flag × Ebene mit Umschaltern, `rmm.flags.edit`. Commit `Feature Flags: Neustart-Befehl ist standardmaessig aus und wird je Kunde/Standort/Geraet freigeschaltet`.

### Task D5: Rate Limits jenseits des Assistenten (Kap. 31, 162)

- [ ] **Step 1:** Generischen In-Memory-Limiter aus `agent-api.js` (`rateLimited(key)`) in `doku/rate-limit.js` extrahieren, parametrisiert (`limit(key, perMinute)`), mit Test. `agent-api.js` importiert ihn.
- [ ] **Step 2:** Anwenden: Login-nahe und teure Pfade — `POST /api/customers/:id/*-import/preview` (10/min/Nutzer), `POST /api/customers/:id/export-all` (3/min), `POST /api/agents/:id/commands` (30/min/Nutzer), `POST /api/customers/:id/enrollment-profiles` (10/min). Schlüssel = `currentUser(req)`. 429 mit deutschem Text. Commit `Massenaktionen und Exporte sind je Nutzer begrenzt`.

### Task D6: Quarantäne + Revoke vollständig (Kap. 115–116)

- [ ] **Step 1:** `POST /api/agents/:id/quarantine` / `unquarantine` (D2 Recht), Audit. Bereits in C3: `quarantined` bekommt keine Commands, darf aber Heartbeat/Metrics/Inventory.
- [ ] **Step 2:** Revoke: offene Commands des Agenten auf `cancelled`; UI-Text „gesperrt am … durch …" aus Audit. Test in `agent-api.test.js`: nach `quarantined` → `commands: []`, Heartbeat weiter 200. Commit `Quarantaene fuer verdaechtige Geraete: meldet weiter, fuehrt nichts mehr aus`.

---

# Block E — Betrieb (Kap. 131, 157–161)

### Task E1: Liveness/Readiness getrennt (Kap. 158)

**Files:** Modify `doku/server.js:51`; `docker-compose.yml` Healthcheck; gleiches Muster in `know/server.js`, `go/server.js`, `profile/server.js` (die drei mit eigener DB)

- [ ] **Step 1:** `/healthz` bleibt liveness (200 sobald der Prozess antwortet). Neu `/readyz`: `SELECT 1` mit 2 s Timeout und Prüfung, dass alle Migrationsdateien angewendet sind; 503 `{ready:false, reason}` sonst. Compose-Healthcheck auf `/readyz`. `status.emha.app` (`status/server.js:36-44`) prüft `/readyz` statt `/healthz` für die DB-Apps.
- [ ] **Step 2:** Commit `Bereitschaft und Lebendigkeit getrennt: ein Dienst ohne Datenbank meldet sich nicht mehr gesund`.

### Task E2: request_id in Logs + Basis-Metriken (Kap. 158)

- [ ] **Step 1:** Mit D1-Middleware: Access-Log-Zeile je Request als JSON (`{ts, rid, method, path, status, ms, user}`) auf stdout — Docker-Logging (`*default-logging`) sammelt es. Kein Secret, kein Body (Kap. 155.11).
- [ ] **Step 2:** `GET /metrics` (nur vom `web`-Netz mit `X-Internal-Auth`, nicht öffentlich) im Prometheus-Textformat, minimal: `http_requests_total{status}`, `http_request_duration_ms` (Summe/Anzahl), `agent_heartbeats_total`, `commands_queued` (Gauge, eine Abfrage), `db_pool_waiting` (`pool.waitingCount`). `status.emha.app` zeigt `commands_queued` und ältesten queued Command als zwei Kacheln. Commit `Jede Anfrage hat eine ID im Log; doku liefert Basismetriken fuer status.emha.app`.

### Task E3: Retention-/Aufräumjob (Kap. 131, 163 + Soft-Delete-Nachlauf)

**Files:** Create `doku/retention.js` (+Test), Modify `server.js` (Intervall-Timer, 1×/Stunde, mit `pg_try_advisory_lock` damit nur ein Prozess läuft)

- [ ] **Step 1:** Regeln als Tabelle im Modul (`RETENTION = {rmm_device_metrics: 30 Tage, rmm_commands (finished): 90 Tage, rmm_inventory_uploads (reviewed/discarded): 90 Tage, rmm_sync_suggestions (nicht pending): 180 Tage, audit_log: nie}`) — testbar: `dueDeletes(now) → [{table, sql, params}]`.
- [ ] **Step 2:** 1-Stunden-Aggregate für Messwerte: Tabelle `rmm_device_metrics_hourly` (Migration in 010 mit F1 zusammen) — `INSERT … SELECT date_trunc('hour'), avg(cpu), avg(mem), min(free disk)` für die letzte volle Stunde, dann Rohdaten > 30 Tage löschen. Soft-Delete-Endgültigkeit (A5): Kunden/Geräte mit `deleted_at < now() - 30 days` inkl. Attachments auf Platte (die Cleanup-Logik aus dem alten Customer-Delete hierher verschieben).
- [ ] **Step 3:** Log-Zeile je Lauf (`retention: metrics -1240, commands -3`), Commit `Aufraeumjob: Messwerte 30 Tage roh + Stundenwerte, alte Befehle und Eingaenge werden entfernt`.

### Task E4: Pagination der Geräteliste (Kap. 161)

- [ ] **Step 1:** `GET /api/customers/:id/devices-overview` bekommt `?offset=&limit=` (Default 100, max 500) + `total` in der Antwort; Sortier-/Filter-Chips aus der Scaling-Runde bleiben serverseitig wirksam (`grep -n "devices-overview" doku/server.js`).
- [ ] **Step 2:** Frontend: „Weitere 100 laden"-Button unter der Liste, Suchfeld filtert serverseitig (`?q=`) ab 100 Geräten. Test mit 124 realen Geräten: erste Seite 100, zweite 24. Commit `Geraeteliste laedt seitenweise — bereit fuer tausende Geraete`.

### Task E5: Staging-Stack (Kap. 157)

**Wartet auf:** Entscheidung 3. Plan für „zweiter Stack auf demselben Host":

- [ ] **Step 1:** `git clone /opt/stack /opt/stack-staging`; `.env` kopieren und **alle** Secrets neu erzeugen (`openssl rand -hex 32`), `DOMAIN=staging.emha.app`, eigene `COMPOSE_PROJECT_NAME=staging`; Ports nicht doppelt binden — Staging-Caddy hört auf 8443 und der Produktiv-Caddy bekommt einen `handle`-Block `*.staging.emha.app → reverse_proxy staging-caddy:8443` (Wildcard-DNS `*.staging.emha.app` auf den VPS, Nutzer im DNS eintragen lassen).
- [ ] **Step 2:** Eigene DB (eigener Postgres-Container im Staging-Stack), Daten: nur ein Testkunde (kein Produktiv-Dump — Kap. 157 „kein Zugriff auf produktive Agent-Credentials"). Enrollment-Tokens entstehen dort neu.
- [ ] **Step 3:** `scripts/deploy-staging.sh`: `ci.sh` → `git -C /opt/stack-staging pull` → `docker compose -p staging up -d --build`. `scripts/promote.sh`: nach Staging-OK `git -C /opt/stack pull --ff-only && docker compose up -d --build <geänderte Dienste>`. Ab hier: **Änderungen erst nach Staging, dann Produktiv** — im Plan-Kopf unter Global Constraints ergänzen, sobald E5 fertig ist.
- [ ] **Step 4:** Testrechner des Nutzers gegen `doku.staging.emha.app` enrollen (MSI mit `SERVER_URL=`). Commit `Staging-Umgebung auf demselben Host mit eigener Datenbank und eigenen Zugaengen`.

---

# Block F — Phase-2-Grundlagen: Checks, Alerts, dynamische Gruppen (Kap. 63–69)

Bewusst nur die Grundlage: Checks werten **vorhandene** Messwerte/Heartbeats serverseitig aus (kein Agent-Code nötig), Alerts sind Objekte mit Lebenszyklus, Gruppen sind gespeicherte Regeln. Keine Remediation (Kap. 71), keine Policy-Vererbung (Kap. 58–62) — das ist der nächste Plan.

### Task F1: Migration Checks, Alerts, Gruppen, Stundenwerte

**Files:** Create `doku/migrations/010_checks_alerts.sql`

- [ ] **Step 1:**

```sql
-- 010_checks_alerts.sql — Checks, Alert-Lebenszyklus, dynamische Gruppen, Stundenwerte
-- (Masterplan Kap. 63–69, 131)
CREATE TABLE IF NOT EXISTS rmm_checks (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = global (alle Kunden)
  name          TEXT NOT NULL,
  -- disk_free_percent | cpu_percent | mem_percent | agent_offline_minutes | pending_reboot | defender_off | firewall_off
  type          TEXT NOT NULL,
  params        JSONB NOT NULL DEFAULT '{}'::jsonb,    -- z.B. {"drive":"C:","lessThan":10}
  severity      TEXT NOT NULL DEFAULT 'warning',        -- info | warning | error | critical (Kap. 69)
  failure_threshold INTEGER NOT NULL DEFAULT 3,         -- Kap. 68
  enabled       BOOLEAN NOT NULL DEFAULT true,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Zähler je Check und Gerät: wie oft hintereinander fehlgeschlagen (Kap. 68).
CREATE TABLE IF NOT EXISTS rmm_check_state (
  check_id          INTEGER NOT NULL REFERENCES rmm_checks(id) ON DELETE CASCADE,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_value        TEXT NOT NULL DEFAULT '',
  last_evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (check_id, general_device_id)
);
CREATE TABLE IF NOT EXISTS rmm_alerts (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  device_name       TEXT NOT NULL DEFAULT '',            -- denormalisiert, überlebt Löschung
  check_id          INTEGER REFERENCES rmm_checks(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  detail            TEXT NOT NULL DEFAULT '',
  severity          TEXT NOT NULL,
  -- open | acknowledged | resolved | suppressed (Kap. 69)
  status            TEXT NOT NULL DEFAULT 'open',
  opened_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at   TIMESTAMPTZ, acknowledged_by TEXT NOT NULL DEFAULT '',
  resolved_at       TIMESTAMPTZ, resolved_by TEXT NOT NULL DEFAULT ''   -- 'auto' bei Selbstheilung
);
-- Genau ein offener Alert je Check und Gerät.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_open_unique
  ON rmm_alerts (check_id, general_device_id) WHERE status IN ('open','acknowledged');
CREATE INDEX IF NOT EXISTS idx_alerts_customer_open ON rmm_alerts (customer_id) WHERE status IN ('open','acknowledged');

CREATE TABLE IF NOT EXISTS rmm_device_groups (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = global
  name          TEXT NOT NULL,
  -- {"all":[{"field":"os","operator":"contains","value":"Server"}]}  (Kap. 64, kein SQL)
  rules         JSONB NOT NULL DEFAULT '{"all":[]}'::jsonb,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rmm_device_metrics_hourly (
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  hour              TIMESTAMPTZ NOT NULL,
  cpu_avg REAL, mem_avg REAL, disk_c_free_min REAL, samples INTEGER NOT NULL,
  PRIMARY KEY (general_device_id, hour)
);

-- Sinnvolle Startwerte, global, deaktivierbar:
INSERT INTO rmm_checks (name, type, params, severity, failure_threshold) VALUES
  ('C: unter 10 % frei',       'disk_free_percent',     '{"drive":"C:","lessThan":10}', 'error',    2),
  ('CPU über 95 %',            'cpu_percent',           '{"greaterThan":95}',           'warning',  3),
  ('Agent seit 30 min offline','agent_offline_minutes', '{"greaterThan":30}',           'warning',  1),
  ('Defender deaktiviert',     'defender_off',          '{}',                           'error',    2),
  ('Neustart ausstehend',      'pending_reboot',        '{}',                           'info',     3)
ON CONFLICT DO NOTHING;
```

Probe, Commit `Tabellen fuer Checks, Alerts, Geraetegruppen und Stundenwerte`.

### Task F2: Reine Auswertungslogik: Checks, Threshold, Alert-Übergänge, Gruppenregeln

**Files:** Create `doku/checks.js`, `doku/checks.test.js`, `doku/device-groups.js`, `doku/device-groups.test.js`

**Interfaces:**
- `evaluateCheck(check, snapshot) → {failed: bool, value: string}` — `snapshot` = `{metrics (letzte Zeile), agent (last_heartbeat_at, status), now}`
- `nextState(prevFailures, failed, threshold) → {failures, openAlert: bool, resolveAlert: bool}`
- `matchesGroup(rules, deviceRow) → bool` mit Operatoren `equals|not_equals|contains|less_than|greater_than|is_empty|older_than_minutes`, Feldern aus `general_devices` + `metrics.*` + `agent.*` (feste Whitelist)

- [ ] **Step 1:** Tests

```js
// doku/checks.test.js
const { test } = require("node:test"); const assert = require("node:assert/strict");
const { evaluateCheck, nextState } = require("./checks");
const now = new Date("2026-09-16T12:00:00Z");

test("Disk-Check schlägt fehl, wenn C: unter Schwelle", () => {
  const check = { type: "disk_free_percent", params: { drive: "C:", lessThan: 10 } };
  const snap = { metrics: { disks: [{ drive: "C:", freeGb: 5, totalGb: 100 }] }, agent: null, now };
  assert.deepEqual(evaluateCheck(check, snap), { failed: true, value: "5 %" });
});
test("Offline-Check nutzt Heartbeat-Alter", () => {
  const check = { type: "agent_offline_minutes", params: { greaterThan: 30 } };
  assert.equal(evaluateCheck(check, { metrics: null, agent: { last_heartbeat_at: "2026-09-16T11:00:00Z", status: "active" }, now }).failed, true);
  assert.equal(evaluateCheck(check, { metrics: null, agent: { last_heartbeat_at: "2026-09-16T11:50:00Z", status: "active" }, now }).failed, false);
});
test("ohne Messwerte kein Fehlschlag (unbekannt ist nicht kaputt)", () => {
  assert.equal(evaluateCheck({ type: "cpu_percent", params: { greaterThan: 95 } }, { metrics: null, agent: null, now }).failed, false);
});
test("Alert erst nach threshold aufeinanderfolgenden Fehlern (Kap. 68)", () => {
  assert.deepEqual(nextState(0, true, 3), { failures: 1, openAlert: false, resolveAlert: false });
  assert.deepEqual(nextState(2, true, 3), { failures: 3, openAlert: true, resolveAlert: false });
  assert.deepEqual(nextState(3, true, 3), { failures: 4, openAlert: false, resolveAlert: false }); // bleibt offen, kein Duplikat
  assert.deepEqual(nextState(3, false, 3), { failures: 0, openAlert: false, resolveAlert: true });
  assert.deepEqual(nextState(1, false, 3), { failures: 0, openAlert: false, resolveAlert: false });
});
```

```js
// doku/device-groups.test.js
const { test } = require("node:test"); const assert = require("node:assert/strict");
const { matchesGroup } = require("./device-groups");
const dev = { os: "Windows Server 2019", geraetetyp: "Server", metrics: { pending_reboot: true, disks: [{ drive: "C:", freeGb: 12, totalGb: 100 }] }, agent: { agent_version: "1.3.0" } };
test("all-Regeln sind UND", () => {
  assert.equal(matchesGroup({ all: [{ field: "os", operator: "contains", value: "Server 2019" }, { field: "metrics.pending_reboot", operator: "equals", value: true }] }, dev), true);
  assert.equal(matchesGroup({ all: [{ field: "os", operator: "contains", value: "Windows 10" }] }, dev), false);
});
test("unbekanntes Feld matcht nie (Whitelist)", () => assert.equal(matchesGroup({ all: [{ field: "passwort", operator: "is_empty" }] }, dev), false));
test("disk.c.free_percent ist ein abgeleitetes Feld", () => assert.equal(matchesGroup({ all: [{ field: "disk.c.free_percent", operator: "less_than", value: 15 }] }, dev), true));
```

- [ ] **Step 2:** Implementierung `checks.js`

```js
// Checks und Failure Thresholds (Kap. 66, 68). Rein: nimmt einen Schnappschuss, gibt ein Urteil.
function diskFree(metrics, drive) {
  const d = (metrics?.disks || []).find((x) => String(x.drive).toUpperCase() === String(drive).toUpperCase());
  return d && d.totalGb > 0 ? Math.round((d.freeGb / d.totalGb) * 100) : null;
}
function evaluateCheck(check, { metrics, agent, now }) {
  const p = check.params || {};
  switch (check.type) {
    case "disk_free_percent": { const v = diskFree(metrics, p.drive || "C:"); return v === null ? { failed: false, value: "" } : { failed: v < Number(p.lessThan), value: `${v} %` }; }
    case "cpu_percent": { const v = metrics?.cpu_percent; return v == null ? { failed: false, value: "" } : { failed: v > Number(p.greaterThan), value: `${Math.round(v)} %` }; }
    case "mem_percent": { const v = metrics?.mem_percent; return v == null ? { failed: false, value: "" } : { failed: v > Number(p.greaterThan), value: `${Math.round(v)} %` }; }
    case "agent_offline_minutes": {
      if (!agent?.last_heartbeat_at || agent.status !== "active") return { failed: false, value: "" };
      const min = (now - new Date(agent.last_heartbeat_at)) / 60000;
      return { failed: min > Number(p.greaterThan), value: `${Math.round(min)} min` };
    }
    case "pending_reboot": return { failed: metrics?.pending_reboot === true, value: metrics?.pending_reboot ? "ja" : "nein" };
    case "defender_off":   return { failed: metrics?.defender_ok === false, value: metrics?.defender_ok === false ? "aus" : "an" };
    case "firewall_off":   return { failed: metrics?.firewall_ok === false, value: metrics?.firewall_ok === false ? "aus" : "an" };
    default: return { failed: false, value: "" };
  }
}
function nextState(prevFailures, failed, threshold) {
  if (!failed) return { failures: 0, openAlert: false, resolveAlert: prevFailures >= threshold };
  const failures = prevFailures + 1;
  return { failures, openAlert: failures === threshold, resolveAlert: false };
}
module.exports = { evaluateCheck, nextState, diskFree };
```

`device-groups.js`: Feld-Whitelist `["name","os","geraetetyp","standort","ip_adresse","metrics.pending_reboot","metrics.defender_ok","metrics.firewall_ok","metrics.cpu_percent","metrics.mem_percent","disk.c.free_percent","agent.agent_version","agent.last_heartbeat_at","agent.status"]`; `resolveField(field, dev)` liest per Pfad, `disk.c.free_percent` über `diskFree`; Operatoren wie in der Schnittstelle; `all` = jede Regel wahr, optional `any` = mindestens eine. Unbekanntes Feld/Operator → `false`.

- [ ] **Step 3:** Tests grün, Dockerfile-COPY ergänzen, Commit `Check-Auswertung, Fehlerschwellen und Gruppenregeln als reine Module mit Tests`.

### Task F3: Auswertungsjob + Alert-Lebenszyklus (Kap. 69)

**Files:** Modify `doku/server.js` (Timer alle 60 s, Advisory-Lock wie E3), Routen: `GET /api/customers/:id/alerts?status=open`, `POST /api/alerts/:id/ack|resolve|suppress` (Recht `rmm.alerts.ack`), `GET/POST/PATCH/DELETE /api/rmm/checks` (`rmm.checks.edit`), `GET /api/rmm/alerts` (global, alle Kunden, für Kap. 117)

- [ ] **Step 1:** Job: **eine** Abfrage holt je verknüpftem Agenten die neueste Messwert-Zeile + Agent-Felder (`DISTINCT ON (general_device_id)` über `rmm_device_metrics` mit Index `idx_metrics_device_time`, JOIN `rmm_agents`) — kein N+1 (Kap. 161). Für jedes Paar (Check, Gerät) → `evaluateCheck` → `nextState` mit `rmm_check_state` → bei `openAlert` INSERT in `rmm_alerts` (`ON CONFLICT DO NOTHING` über den partiellen Unique-Index), bei `resolveAlert` UPDATE offener Alert → `resolved, resolved_by='auto'`. `rmm_check_state` per `INSERT … ON CONFLICT (check_id, general_device_id) DO UPDATE`. Alles in einer Transaktion je Lauf; Laufzeit loggen.
- [ ] **Step 2:** Alert-Routen mit Zustandsautomat: `open → acknowledged|suppressed|resolved`, `acknowledged → resolved|suppressed`, `suppressed → open` (durch Job, wenn erneut fehlschlägt: suppressed gilt 24 h — `suppressed_until` als Spalte in 010 ergänzen **vor** dem Anwenden der Migration, sonst neue Migration). Jede Statusänderung → Audit (`entityType: "rmm_alerts"`, `deviceId`).
- [ ] **Step 3:** Test von Hand: Testgerät, Check „CPU über 1 %" mit threshold 1 anlegen → binnen 2 min Alert `open`; Check löschen → Alert bleibt (`check_id` SET NULL), `resolve` per UI. Commit `Checks laufen jede Minute serverseitig; Alerts haben einen Lebenszyklus mit Bestaetigen und Aufloesen`.

### Task F4: Alert-Oberfläche + globales RMM-Dashboard (Kap. 117–119, 121)

**Files:** Modify `doku/public/app.js` (Router 426 ff.; neue Views), `server.js` (`/api/rmm/overview`)

- [ ] **Step 1:** `#/rmm` — globale Ansicht (Kap. 117) mit Kacheln: Alle Geräte mit Agent, Offline (> 30 min), Offene Alerts nach Severity, Neustart ausstehend, Agent-Updates (versionStatus ≠ current), Gruppen, Checks. Eine Abfrage `GET /api/rmm/overview` mit fertigen Zählern (kein N+1). Tabellen darunter paginiert (`?offset`), Filter nach Kunde.
- [ ] **Step 2:** Kunden-Dashboard (`#/kunden/:id`) bekommt Kachel „Alerts" (Anzahl offen, schlimmste Severity als Text + Farbe), Standort-Ansicht Zeile „Offline-Geräte". Geräte-Detail: Health Summary (Kap. 121) oben — CPU/RAM/C:/Uptime/Security/Alerts — als Zeile mit Textwerten; Tab/Abschnitt „Alerts" mit Ack/Resolve-Buttons.
- [ ] **Step 3:** Dashboard-Startseite (`emha.app`) bekommt den Link „RMM" nur für Gruppen mit `rmm.view` (Superuser-Bypass). Browser-Test 390 px + Desktop, Deploy, Commit `RMM-Uebersicht ueber alle Kunden: Offline, Alerts, Neustarts, Agent-Versionen auf einen Blick`.

### Task F5: Dynamische Gruppen — Verwaltung + Verwendung als Filter (Kap. 63–65)

- [ ] **Step 1:** `GET/POST/PATCH/DELETE /api/rmm/groups` (`rmm.checks.edit`), Regel-JSON serverseitig gegen Whitelist aus F2 validieren (400 bei fremdem Feld). `GET /api/rmm/groups/:id/devices?offset=` — lädt Geräte+Snapshot **eines** Kunden oder aller (eine Abfrage wie F3 Step 1) und filtert mit `matchesGroup`; `total` in der Antwort; Ergebnis 60 s im Speicher cachen (Map, `Date.now()`), weil das Dashboard es je Kachel abfragt.
- [ ] **Step 2:** UI `#/rmm/gruppen`: Regel-Editor als Formularzeilen (Feld-Dropdown aus Whitelist, Operator, Wert) — kein Freitext-JSON. Vorschau „37 Geräte betroffen [Geräteliste anzeigen]" (Kap. 65) vor dem Speichern. Vier Startgruppen anlegen: Windows Server, Neustart ausstehend, Defender aus, Agent veraltet.
- [ ] **Step 3:** Gruppen erscheinen in `#/rmm` als Kacheln mit Zähler. **Noch keine** Massenaktionen aus Gruppen heraus (das braucht Preview/Target-Count/Circuit-Breaker aus Kap. 162 — nächster Plan). Commit `Dynamische Geraetegruppen mit gespeicherten Regeln und Live-Vorschau`.

---

# Block G — Abschluss

### Task G1: Dokumentation und Masterplan-Änderungslog

- [ ] **Step 1:** `docs/current-state.md` Teil B komplett neu bewerten (jede Zeile EXISTS/PARTIAL/MISSING gegen den neuen Stand, Datum), Teil C Zahlen neu, Teil D offene Fragen auf das reduzieren, was wirklich offen ist.
- [ ] **Step 2:** `docs/masterplan-aenderungen.md` — Änderungslog zum Nutzer-Masterplan im Stil von Kap. 146: `locations` statt `sites`; Phase 1a/1b; Teststrategie; Kap.-149-Struktur nicht umgesetzt; Command-Katalog erste Stufe; Feature-Flag-Defaults; Retention-Werte; was von Phase 2 gebaut ist und was nicht (Policies, Remediation, Massenaktionen). Der Nutzer pflegt das in seine `EMHA_MASTERPLAN.md` ein (Version 0.3).
- [ ] **Step 3:** `docs/agent-api.md`, `docs/funktionsweise.txt`, `agent/README.md` auf Agent 2.0 (Dienst, Heartbeat, Befehle) aktualisieren. `docs/betrieb/README.md` als Index: backup, git-remote, rechte, staging, restore-test. Commit `Doku: Ist-Stand, Masterplan-Aenderungslog und Betriebshandbuch nachgezogen`.

### Task G2: Verifikation gegen Kap. 151 und Memory

- [ ] **Step 1:** Für jeden Block die DoD-Liste aus Kap. 151 abhaken und in `docs/current-state.md` als Tabelle eintragen (Code / Migration / API-Doku / Permissions / Audit / Validation / Fehlerfälle / Tests / Tests grün / Docker Build / Staging-Test / Rollback / Doku). Fehlende Punkte werden **nicht** stillschweigend als erledigt markiert.
- [ ] **Step 2:** `./scripts/ci.sh` grün; `git log --oneline` zeigt einen Commit je Task; `git push` (falls Remote).
- [ ] **Step 3:** Memory-Datei `emha_app_rmm_masterplan_2026_09_16.md` aktualisieren: Plan-Pfad, was gebaut ist, was in „Offen für dich" steht, gefundene Bugs/Fallen dieser Runde.

---

## Selbstprüfung des Plans (Kap. 165 / writing-plans)

**Spec-Abdeckung** — Masterplan-Kapitel → Task: 9/101/102 → C3/C5 · 18/19 → C2/C4/C5 · 28/78/123/124 → D2 · 31/162 → C4 (Reboot-Deckel), D5 · 34 → A5, D5 · 54/55/122 → B1–B4 · 56/121 → B5, F4 · 63–65 → F1/F2/F5 · 66–69 → F1–F4 · 103–105 → C1/C3/C5 (Offline-Queue existiert seit 1a) · 111 → D3 · 112/113 → D1 · 115/116 → C3/D6 · 117–120 → C6/F4 · 127–130 → C3/C5 (Limits: Heartbeat 4 KB, Result 16 KB, Params 4 KB) · 131/132 → E3 · 149 → A6 (bewusst nicht) · 150 → Migrationsplan · 151 → G2 · 152/153 → C1/C3/C8 · 154 → D4 · 155 → durchgängig, 155.14 → C7 · 156 → C7 (klein) · 157 → E5 · 158 → E1/E2 · 159 → A4 · 161 → E4, F3 (kein N+1) · 163 → B5 (keine users im Live-Inventar), D1 (source_ip nur Admin).
**Nicht in diesem Plan (nächster Plan):** Policies/Vererbung (58–62), Remediation (71–73), Script Library/PowerShell (86–89), Patch Management (90–95), Remote Tools/Desktop (74–86), Massenaktionen aus Gruppen (65 zweite Hälfte), Agent Auto-Update-Ausführung (96–98, blockiert durch Zertifikat), Secret-Service-Prozesstrennung (27), Netzsegmentierung (4.2), Linux-Agent (136).
**Typkonsistenz geprüft:** `register(app, {pool, express, deviceMatch, logAudit, syncSuggestions, commandState})` in B2/C3/C7 identisch; `hasPermission(req, name)` C4 → D2; `versionStatus(v, matrix)` C2/C3/C6; `evaluateCheck/nextState` F2 → F3; Migrationsnummern 006–011 eindeutig zugeordnet.
