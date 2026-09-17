# Kunden-Site-Hosting (sites.emha.app)

Status: umgesetzt 2026-09-17. Entscheidung aus Brainstorming mit dem Nutzer (Ansatz A: Wildcard +
On-Demand-TLS statt Block pro Kunde).

## Ziel

Statische Kunden-Websites unter einer eigenen Subdomain pro Kunde ablegen und sofort per Link
teilen können, ohne Caddy-Edit/Neustart pro Kunde. Verwaltung ausschließlich über mich/Claude via
SSH — kein eigenes Admin-UI.

## Architektur

- Neuer Dienst `sites-gateway` (`sites/`, Node/Express, Caddy-Konventionen des Stacks, aber
  bewusst OHNE Internal-Auth-Middleware und OHNE emha-CSP — siehe "Abweichungen" unten).
- Kundendaten liegen außerhalb von Git: `/opt/client-sites/<slug>/` (Produktion),
  `/opt/client-sites-staging/<slug>/` (Staging), je mit eigener `registry.json`
  (`{"<slug>": {"label", "passwordHash"|null, "createdAt"}}`).
- Caddy bekommt einen globalen `on_demand_tls { ask http://sites-gateway:3000/ask }` und zwei neue
  Server-Blöcke: `*.sites.emha.app` (prod, `tls { on_demand }`, reverse_proxy sites-gateway:3000)
  und `*.sites.staging.emha.app` (an der Kante, weil dort auch TLS terminiert wird — wie alle
  anderen Staging-Hosts —, reverse_proxy staging-caddy-1:80). Beide brauchen On-Demand-TLS, weil
  HTTP-01 keine Wildcard-Zertifikate ausstellen kann (deshalb hat der bestehende Staging-Host-Block
  eine feste Liste statt Wildcard).
- `caddy/Caddyfile.staging` wird weiterhin von `scripts/staging/make-caddyfile.sh` erzeugt. Der
  generische sed-Ersetzungspfad greift bei einem zweistufigen Wildcard-Hostnamen nicht (passt auf
  keines der vorhandenen Muster) — das Skript entfernt den unveränderten `*.sites.emha.app`-Block
  deshalb explizit per sed-Bereichslöschung und hängt den korrekten, von Hand geschriebenen
  `http://*.sites.staging.emha.app`-Block (ohne eigenen `tls`-Unterblock, da `auto_https off`)
  an. Sicherheitsnetz: der bestehende "kein produktiver Host"-Check läuft danach über die
  gesamte Datei, fängt also auch einen Fehler hier ab.

## Ask-Endpoint ohne Netz-Ausweitung

Nur der jeweilige Stack-Caddy hängt am Netz `staging-link` — Prod erreicht Staging-Container sonst
nicht (bewusste Trennung, Audit-Entscheidung). Damit der EINE globale `on_demand_tls`-Ask-Endpoint
(läuft im Prod-`sites-gateway`) trotzdem für `*.sites.staging.emha.app`-Domains entscheiden kann,
bekommt der Prod-Container einen ZWEITEN, rein lesenden Bind-Mount auf
`/opt/client-sites-staging` (`STAGING_DATA_DIR`/`STAGING_DELEGATE_SUFFIX`). Das ist nur ein reiner
Existenz-Check der Registry — die eigentliche Inhaltsauslieferung für Staging-Domains läuft
weiterhin über den ganz normalen Weg (Edge → staging-caddy-1 → Staging-eigener `sites-gateway`),
damit der Staging-Deploy dieses Dienstes selbst auch echt getestet wird, nicht nur die
Zertifikatslogik.

## Sicherheit

- Slug-Validierung `^[a-z0-9-]+$`, sowohl aus dem Hostnamen als auch im CLI-Tool.
- On-Demand-TLS fail-closed: `/ask` antwortet nur 200 für einen existierenden Slug in der
  jeweiligen Registry, sonst 400/404 — ein erfundener Sub­domain-Name löst keine
  Zertifikatsanfrage aus.
- Passwortschutz optional, pro Kunde: HTTP-Basic-Auth, `crypto.scryptSync` (kein bcrypt-Build
  nötig), timing-safe Vergleich.
- Keine Schreib-Endpoints über HTTP — Kunde/Ordner/Passwort ausschließlich über
  `scripts/create-client-site.sh` (ruft einen Wegwerf-`node:20-alpine`-Container mit
  Schreibzugriff auf, der eigentliche `sites-gateway`-Container mountet beide Datenverzeichnisse
  `:ro`).
- Keine Internal-Auth-Middleware (Regel 13) und keine emha-CSP (Regel 14): beide sind für interne,
  SSO-gebundene Tool-Oberflächen gedacht. Hier ist der Zweck, dass beliebiger, fremder Kundencode
  öffentlich und unabhängig läuft — eine restriktive `script-src 'self' https://auth.emha.app`
  würde jede Kunden-Site brechen, die eigenes Inline-JS/fremde Ressourcen nutzt.
- `import accesslog`, `import security_headers`, `import hardening`, `import perf` auf beiden
  neuen Caddy-Blöcken (Perimeter-Protokoll gilt laut Audit M3 für ALLE Hosts).

## Backup

`/opt/client-sites` (Produktion, echte Kundendeliverables) wird neu in `scripts/backup.sh`
aufgenommen (eigener host-Pfad-Schritt, `BACKUP_HOST_PATHS` in `scripts/backup-scope.sh`
dokumentiert) — sonst genau die Lücke aus dem 16.09.-Vorfall (neues Datenverzeichnis, Backup weiß
nichts davon). `/opt/client-sites-staging` wird bewusst NICHT gesichert (Test-/Entwurfsdaten,
gleiche Konvention wie die übrigen Staging-Secrets).

## Nicht in diesem Wurf

- Kein Admin-UI (Wunsch des Nutzers: Verwaltung nur über mich).
- Keine Sites mit eigenem Backend (nur statische Dateien).
- `scripts/backup-restore-test.sh` prüft weiterhin nur DB+Volumes zurück, nicht den neuen
  Host-Pfad — optionaler Folgeschritt.

## Werkzeug für "leg Kunde an"

```
scripts/create-client-site.sh <slug> <label> [--password <pw>] [--staging]
```
Legt Ordner + Registry-Eintrag an, gibt den Zielordner aus. Website-Dateien danach per `scp` dort
ablegen — sofort live unter `https://<slug>.sites.emha.app` (bzw. `.sites.staging.emha.app`).
