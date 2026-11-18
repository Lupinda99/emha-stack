# Dev-Server emha01 — Staging, CI und 1:1-Klon (seit 2026-10-02)

Bis zum 2026-10-02 lief Staging als zweiter Stack auf dem Produktiv-VPS (`/opt/stack-staging`,
`*.staging.emha.app`, Overlay `docker-compose.staging.yml`, Kap. 157). Das ist abgebaut: der VPS
(217.154.168.105) ist allein Produktion. Staging, CI und die `/opt/work`-Klone liegen auf dem
eigenen Rechner **emha01** (i5-12400, 32 GB RAM, Ubuntu Server, Docker aus dem Docker-Repo,
ufw: 22 nur LAN, 80, 443). Plan und Verlauf: `emha-plans/2026-10-02-dev-server.md` (lokal).

| | Produktiv (VPS) | emha01 |
|---|---|---|
| Verzeichnis | `/opt/stack` | `/opt/stack` — mit `install.sh` installiert (echter Kundenpfad), danach Prod-Backup eingespielt: 1:1-Klon inkl. Authentik, aller Volumes und `/opt/client-sites` (`/root/klon.sh`) |
| Domain | `*.emha.app` | `*.dev.moritz-haeberle.de` (Blueprints mit dieser `DOMAIN` angewendet; 19 Provider zeigen dorthin) |
| TLS | Let's Encrypt | im LAN `CADDY_DEV_TLS=local_certs` in `.env` → Caddy stellt interne Zertifikate aus (Platzhalter `{$CADDY_DEV_TLS}` im globalen Block der `caddy/Caddyfile`, leer = Let's Encrypt). Echtes Let's Encrypt, sobald Portfreigabe 80/443 und DNS stehen |
| Secrets | `/opt/stack/.env` | Kopie der Prod-`.env` mit angepasstem `DOMAIN`/`ACME_EMAIL` — **dieselben Schlüssel wie Prod**, deshalb nach dem Prod-Werks-Reset dort rotieren |
| Konten | Authentik | dieselben Benutzer und TOTP-Geräte wie Prod (Stand des Klons) |
| Git-Remote | `origin` = GitHub über Alias `github-emha`, Deploy-Key `/root/.ssh/emha_stack_deploy` | eigener Deploy-Key `emha01-deploy` (Schreibrecht) unter demselben Alias und Pfad; `known_hosts` enthält github.com |
| CI | Pre-Push-Hook in `/opt/stack` (nur für Hotfixes, die dort committet werden) | Pre-Push-Hook in `/opt/work/vendor` — der Regelweg (unten) |
| Zugang | `ssh root@217.154.168.105` | nur LAN bzw. später WireGuard: `ssh emha01` (Host-Alias in `~/.ssh/config`, Key `emha_ed25519`) |

Agenten: eine MSI von `doku.dev.moritz-haeberle.de` trägt deren `SERVER_URL` und einen Token des
Klons; Enrollment gegen emha01 ist erst mit öffentlicher Erreichbarkeit sinnvoll.

## Push-Weg: Windows → emha01 → GitHub → Produktiv

Der Windows-Klon `C:\Users\User\emha-stack` hat `origin = emha01:/opt/work/vendor`, weil GitHub
aus dem Büronetz nicht erreichbar ist (Fallback bei ausgeschaltetem emha01: Remote `vps` =
`root@217.154.168.105:/opt/work/vendor`, derselbe Aufbau, läuft CI dann auf dem VPS).
`/opt/work/vendor` auf emha01 ist ein normaler Klon von GitHub mit
`receive.denyCurrentBranch=updateInstead` (ein Push auf den ausgecheckten Branch aktualisiert den
Arbeitsbaum mit) und dem Pre-Push-Hook `.git/hooks/pre-push → scripts/hooks/pre-push`
(`scripts/ci.sh`, Vergleichsbasis `origin/main`, also alle noch ungepushten Commits). Seine `.env`
ist eine Kopie der emha01-`.env`: CI braucht `DOMAIN` für die Caddyfile-Prüfung und den
Postgres-Zugang für die doku-DB-Tests (laufen gegen das Netz `stack_db` des emha01-Stacks, vor der
Netz-Segmentierung `stack_internal` — `scripts/ci.sh` nimmt, was es gibt; [netze.md](netze.md)).

Seit 2026-11-18 (Architektur-Review S2–S4, M5/M6) gehören zur CI außerdem:
- **doku-Tests ohne Liste:** ein Lauf `node --test` über den ganzen doku-Ordner im Image mit
  `TEST_DB=1` — neue Testdateien laufen ohne Änderung an `ci.sh` mit.
- **Statische Prüfungen** (`scripts/lint/run.cjs` im Image `stack-lint`): ESLint-Fehler blockieren
  (no-undef im Node-Code, `require()` ins Leere, Syntax), Warnungen und `tsc --noEmit`-Befunde
  (checkJs für `shared/` und `*/lib/`) werden nur gezählt.
- **Browser-Smoke** (`scripts/smoke/run.sh`, nicht blockierend): öffnet mit einem Testkonto jede
  App-Startseite hell und dunkel gegen den laufenden Klon. Zugangsdaten in
  `~/.config/stack-smoke.env` auf emha01 (chmod 600, nicht in `.env`):
  `SMOKE_DOMAIN`, `SMOKE_USER`, `SMOKE_PASSWORD`, `SMOKE_TOTP_SECRET`. Fehlt die Datei, überspringt
  er sich. `SMOKE_STRICT=1` macht ihn blockierend.
- **Cache-Busting:** `stack_aktualisieren` (promote.sh, update.sh) baut mit
  `--build-arg BUILD_ID=<Git-Kurzkennung>`; die Dockerfiles ersetzen damit jedes `?v=__BUILD__` in
  `public/`. Ohne Argument (Handbau) nehmen sie eine Prüfsumme über `public/`.

```bash
# 1. lokal committen und auf emha01 ablegen (dieser Push löst keinen Hook aus)
git push origin feat/x
# 2. auf emha01 mit CI nach GitHub (Pre-Push-Hook = scripts/ci.sh, 10–20 min)
ssh emha01 'cd /opt/work/vendor && git checkout -q feat/x && git push origin feat/x'
# 3. auf emha01 ansehen — der Stack dort ist das Staging. update.sh verlangt einen sauberen Baum,
#    holt den Stand per fast-forward und baut nur die geänderten Dienste
ssh emha01 '/opt/stack/update.sh origin/feat/x'       # Branch muss main enthalten
# 4. lokal nach main mergen (kein Force), Schritte 1–2 für main
# 5. Produktiv nachziehen (origin/main per fast-forward, nur geänderte Dienste)
ssh root@217.154.168.105 /opt/stack/scripts/promote.sh
```

Verworfener Branch auf emha01: `git -C /opt/stack reset --hard origin/main`, danach die
betroffenen Dienste mit `docker compose up -d --build <dienst>` zurückbauen. `/opt/stack` ist auf
emha01 wie auf dem VPS ein geteilter Arbeitsbaum paralleler Sessions: dort nie `git pull` oder
`checkout <branch>` von Hand, nur `update.sh`/`promote.sh` oder pfadbezogen
`git checkout <ref> -- <app>/` ([git-remote.md](git-remote.md)).

## Einmalige Einrichtung (erledigt 2026-10-02; Vorlage für einen neuen Dev-Host)

```bash
# Grundsystem: Ubuntu Server, Docker-Repo (Engine ≥ 24, Compose v2), git/openssl/curl/jq/rsync,
# ufw (22 aus dem LAN, 80, 443), sshd nur mit Schlüssel, Zeitzone Europe/Berlin, unattended-upgrades.
ssh-keygen -t ed25519 -f /root/.ssh/emha_stack_deploy -C emha01-deploy  # Public-Key als Deploy-Key mit Schreibrecht in GitHub
printf 'Host github-emha\n  HostName github.com\n  User git\n  IdentityFile /root/.ssh/emha_stack_deploy\n  IdentitiesOnly yes\n' >> /root/.ssh/config
ssh-keyscan github.com >> /root/.ssh/known_hosts
git clone git@github-emha:Lupinda99/emha-stack.git /opt/stack && cd /opt/stack
./install.sh --check                                   # im LAN: DNS-Befund ist erwartet
./install.sh --domain dev.moritz-haeberle.de --yes     # ohne --keep-extra, ohne --demo
# Klon (nur für emha): Prod-Backup + Prod-.env (DOMAIN/ACME_EMAIL anpassen) einspielen, Stack
# starten, Blueprints neu anwenden; im LAN zusätzlich CADDY_DEV_TLS=local_certs in .env
# CI-Klon
git clone git@github-emha:Lupinda99/emha-stack.git /opt/work/vendor
git -C /opt/work/vendor config receive.denyCurrentBranch updateInstead
ln -s ../../scripts/hooks/pre-push /opt/work/vendor/.git/hooks/pre-push
cat /opt/stack/.env > /opt/work/vendor/.env && chmod 600 /opt/work/vendor/.env
```

Auf dem Arbeitsrechner: `~/.ssh/config` mit `Host emha01` (HostName = LAN-Adresse, User root,
IdentityFile `emha_ed25519`), dann `git remote set-url origin emha01:/opt/work/vendor`.

## Grenzen

- Die LAN-Adresse wechselt mit dem Standort (Büro 192.168.178.247, daheim hinter der Fritzbox):
  nur `HostName` im Host-Alias anpassen, alles andere bleibt.
- Kein Backup von emha01: der Stand ist jederzeit aus dem Prod-Backup neu klonbar.
- Solange Prod nicht zurückgesetzt und rotiert ist, enthält emha01 echte Prod-Daten und
  -Geheimnisse und ist entsprechend zu behandeln (keine Portfreigabe ohne die Härtung aus Welle 5).
- Das alte `*.staging.emha.app` zeigt per DNS weiter auf den VPS; dort gibt es keinen Host-Block
  mehr, TLS-Handshakes dafür scheitern erwartungsgemäß.
