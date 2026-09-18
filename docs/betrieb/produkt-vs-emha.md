# Produkt vs. emha-intern

Stand 2026-09-18. Dieses Repository ist beides zugleich: das Produkt `emha-stack`, das ein Kunde
per `install.sh` auf eigener Domain betreibt, und emha's eigene Entwicklungs-/Betriebsumgebung
(GitHub-Remote `Lupinda99/emha-stack`, Staging-Kette, Kunden-Websites-Pipeline). Diese Liste trennt
beides, geprüft gegen `git ls-files` auf `feat/installer` — kein Pfad hier ist erfunden.

## Produkt (gehört auf jede Installation)

- **Alle Apps**, je eigenes Verzeichnis: `authbrand/`, `convert/`, `doku/`, `go/`, `know/`,
  `labels/`, `lookup/`, `pass/`, `profile/`, `share/`, `sites/`, `sites-admin/`, `speak/`,
  `status/`, `dashboard/` — inklusive ihrer `Dockerfile`, Tests und `seed-demo.js`.
- **`agent/`** — der Windows-RMM-Collector (`Emha.Collector`, MSI-Installer), den doku ausliefert
  und den Kunden auf ihren Endgeräten installieren. Gehört fachlich zum Produkt, auch wenn einzelne
  Stellen noch emha-spezifisch benannt sind (`agent-api.js` Token-Präfix, MSI-Branding im
  Installer) — das ist der offene Umfang einer separaten Untersuchung dieser Runde
  (`docs/plans/2026-09-18-collector-whitelabel-umfang.md`, von einem parallelen Agenten bearbeitet
  und zum Zeitpunkt dieses Dokuments noch nicht angelegt), keine neue Erkenntnis dieses Dokuments.
- **`shared/`** — Designsystem, Marken-Overlay (`shared/branding/`), gemeinsames JS
  (`brand.js`, `theme.js`, `links.js`, `account-menu.js`, `assistant-widget.js`, `tablist.js`),
  Schriften.
- **`caddy/Caddyfile`** — die Haupt-Reverse-Proxy-Konfiguration. Domainlos (`{$DOMAIN}`-Platzhalter),
  importiert am Ende `caddy/extra/*.Caddyfile`, ein leeres `extra/`-Verzeichnis ist ausdrücklich in
  Ordnung.
- **`docker-compose.yml`** — die eine Compose-Datei, die ein Kunde startet.
- **`authentik/blueprints/`** — `access-control.yaml`, `dashboard-forward-auth.yaml`,
  `emha-branding.yaml` (plus die von einem parallelen Agenten ergänzte `auth-hardening.yaml`).
  Der Dateiname `emha-branding.yaml` ist historisch gewachsen; inhaltlich liest sie `BRAND_NAME`
  per `!Env` und ist für jede Domain nutzbar, nichts darin ist emha-spezifisch.
- **`scripts/backup*`** — `backup.sh`, `backup-scope.sh`, `backup-scope-check.sh`,
  `backup-restore-test.sh`.
- **`scripts/demo/seed-all.sh`** — ruft die `seed-demo.js` jeder App auf, für `--demo` beim
  Installieren.
- **`install.sh`, `update.sh`, `scripts/install/lib.sh`** — noch im Bau (paralleler Agent dieser
  Runde), gehören aber zum Produkt: das ist der Installer selbst.
- **`.env.example`** — Vorlage, die der Installer nach `.env` kopiert und befüllt.

## emha-intern (nie Teil einer Kundeninstallation)

- **`caddy/extra/emha-staging-edge.Caddyfile`** — Zusatzblöcke für `*.staging.emha.app` und
  `*.sites.staging.emha.app`. Wird von `install.sh` ohne `--keep-extra` automatisch gelöscht (siehe
  Regel unten); `--keep-extra` existiert ausschließlich für emha selbst.
- **`docker-compose.staging.yml`** — Staging-Overlay, setzt Ports/Volumes für den zweiten,
  parallelen Stack unter `/opt/stack-staging`. Ein Kunde hat keinen zweiten Stack und startet nur
  `docker-compose.yml`.
- **`scripts/staging/`** (`deploy.sh`, `init-db.sh`, `make-caddyfile.sh`) — Staging-Deploy-Kette.
  `init-db.sh` dient als Vorlage für die App-Rollen/Datenbanken-Logik im Installer, bleibt aber
  selbst ein emha-Werkzeug.
- **`scripts/promote.sh`** — `git pull --ff-only origin main` gegen emha's eigenes privates
  GitHub-Remote; ein Kunde hat dieses Remote nicht. Die reine Bau-Logik daraus wird von `update.sh`
  als Funktion wiederverwendet (siehe Installer-Spec Abschnitt 2), die Datei selbst bleibt aber
  emha's Staging→Produktion-Werkzeug.
- **`scripts/create-client-site.sh`** — legt einen Kunden für die `sites`-Hosting-Funktion an;
  Kommentar im Skript selbst nennt noch hart `sites.emha.app` (nicht whitelabel-fähig) und geht von
  emha's Verzeichnisstruktur (`/opt/client-sites`) aus.
- **`sites/agents/`** — die Subagenten-Prompts der emha-eigenen Website-Bau-Pipeline
  (`site-lead.md`, `site-builder.md`, `site-designer.md`, `site-content.md`, `site-legal.md`,
  `site-motion.md`, `site-seo.md`, `site-security.md`, `site-performance.md`, `site-a11y.md`,
  `site-google.md`, `site-qa.md`, `site-deploy.md`, `README-sites.md`). Das ist emha's
  Arbeitsweise, um Kunden-Websites zu bauen, kein Bestandteil der laufenden `sites`-App. Hinweis:
  in diesem Checkout existiert kein `sites/_starter/`-Verzeichnis (Stand `feat/installer`) — die
  Agenten-Dateien liegen direkt unter `sites/agents/`.
- **`scripts/ci.sh`, `scripts/hooks/pre-push`** — die volle Test-/Build-Pipeline vor einem Push
  gegen emha's Remote. Ein Kunde entwickelt keinen Code gegen dieses Repository und braucht weder
  den Pre-Push-Hook noch `ci.sh`.
- **`scripts/migrate-key-versioning.sql`** — einmalige, historische Migration von emha's eigener
  doku-Datenbank (2026-09-11, Umstellung auf `v1:`-Schlüsselpräfix). Eine frische Installation
  startet mit leerer Datenbank und braucht sie nie; `doku/migrations/` ist die laufend gepflegte,
  unveränderliche Migrationskette und bleibt davon unberührt.
- **`authentik/media/emha-icon.svg`** — Altlast: laut Kommentar in
  `authentik/blueprints/emha-branding.yaml` akzeptiert Authentik seit 2026.5 keine Logo/Favicon-Werte
  mehr über den Blueprint; diese Datei wird von nichts im Repo mehr referenziert oder gemountet
  (kein Bind-Mount in `docker-compose.yml`). Kandidat zum Aufräumen, aber außerhalb dieses Auftrags.
- **`docs/`** — außer `docs/betrieb/installation.md` (und, sinngemäß, diesem Dokument selbst) ist
  die gesamte Dokumentation emha's eigene Historie: Planungsdokumente, Spezifikationen,
  Sicherheitsaudits, Masterplan-Abweichungen, `docs/betrieb/staging.md`, `docs/agent-api.md` als
  interner Vertrag. Ein Kunde braucht davon nichts für den Betrieb; was er braucht, steht in
  `docs/betrieb/installation.md`, `docs/betrieb/backup.md` und `docs/betrieb/rechte.md` — letztere
  beide sind bewusst produktneutral geschrieben und gelten unverändert für jede Installation.
- **`.claude/`** — kein solches Verzeichnis ist in diesem Repository eingecheckt (geprüft per
  `git ls-files`). Sollte künftig ein `.claude/`-Verzeichnis mit Agenten-Definitionen hinzukommen,
  gehört es hierher, nicht ins Produkt.

## Regel: was der Installer entfernt, was ein Kunde nie braucht

- **Aktiv entfernt** (ohne `--keep-extra`): nur `caddy/extra/*.Caddyfile`. Das ist der einzige Pfad,
  bei dem "emha-intern" tatsächlich bedeutet, dass er beim Kunden aus dem Arbeitsverzeichnis
  verschwindet — weil er sonst aktiv schädlich wäre (Caddy würde Zertifikate für
  `*.staging.emha.app` anfordern, die für den Kunden nie ausgestellt werden können).
- **Bleibt im Repo, wird aber nie gebraucht:** alles andere in der emha-intern-Liste oben
  (`scripts/staging/`, `scripts/promote.sh`, `scripts/create-client-site.sh`, `sites/agents/`,
  `scripts/ci.sh`, `docker-compose.staging.yml`, `docs/`-Historie, die alte `emha-icon.svg`). Diese
  Dateien tun beim Kunden nichts von selbst — sie verweisen auf emha's eigene Infrastruktur (privates
  GitHub-Remote, zweiter Staging-Stack, `sites.emha.app`) oder sind reine Entwicklungswerkzeuge ohne
  Laufzeitwirkung. Sie schaden nicht, wenn sie liegen bleiben, sollten aber nicht in eine
  Kunden-Kurzanleitung aufgenommen werden.
- **Ein Kunde braucht nie:** Zugriff auf `Lupinda99/emha-stack` auf GitHub, einen zweiten
  (Staging-)Stack, die `site-*`-Subagenten-Prompts (die setzen Claude Code mit denselben
  Skills/Agenten voraus, die emha intern nutzt), oder `scripts/ci.sh` — sein Update-Weg ist
  ausschließlich `./update.sh`, nicht `git pull` plus manuelles Bauen.
