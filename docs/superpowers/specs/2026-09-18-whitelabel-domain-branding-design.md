# Whitelabel: Domain, Branding, Demo-Daten (2026-09-18)

Ziel: der Stack läuft unverändert auf emha.app, kann aber pro Kunde auf einer eigenen Domain mit
eigenem Namen/Logo/Farben installiert werden. Erste Stufe: keine Domain und kein Markenname mehr im
Code, Branding als Overlay, Demo-Daten als reproduzierbare Seed-Skripte.

Nicht Teil dieser Stufe: Installer, Image-Registry, vollständige Authentik-Blueprints für alle
Apps, Collector (`agent/`), Kunden-Sites unter `sites/` (bleiben unangetastet).

## 1. Konfiguration: eine Quelle, `.env`

| Variable         | Pflicht | Beispiel (emha)          | Bedeutung |
|------------------|---------|--------------------------|-----------|
| `DOMAIN`         | ja      | `emha.app`               | Basisdomain. Apps liegen auf `<app>.$DOMAIN`, Dashboard auf `$DOMAIN`, SSO auf `auth.$DOMAIN`. Staging: `staging.emha.app`. |
| `BRAND_NAME`     | nein    | `emha.app`               | Voller Produktname: Titel, Fußzeilen, PDF-Kopf, E-Mail-Betreff. Default `emha.app`. |
| `BRAND_WORDMARK` | nein    | `emha`                   | Kurzform in der Kopfzeile (`emha / doku`). Default `emha`. |
| `BRAND_TAGLINE`  | nein    | `Interne Tools & Dienste`| Untertitel auf dem Dashboard. |
| `ACME_EMAIL`     | ja      | …                        | Let's-Encrypt-Kontakt für Caddy. |

`docker-compose.yml` reicht `DOMAIN`, `BRAND_NAME`, `BRAND_WORDMARK`, `BRAND_TAGLINE` über einen
YAML-Anker (`x-branding-env`) an **jeden** Dienst. Abgeleitete URLs stehen im Compose, nicht im
Code: `PUBLIC_BASE_URL: https://doku.${DOMAIN}`, `BASE_URL: https://go.${DOMAIN}`,
`AUTHENTIK_HOST: https://auth.${DOMAIN}`, `SITE_DOMAIN_SUFFIX: .sites.${DOMAIN}`.
`docker-compose.staging.yml` überschreibt keine Hostnamen mehr; Staging hat `DOMAIN=staging.emha.app`
in seiner eigenen `.env`.

## 2. Caddy

- Site-Adressen mit Umgebungsplatzhalter: `know.{$DOMAIN} {`, `{$DOMAIN} {`, `www.{$DOMAIN}`,
  `*.sites.{$DOMAIN}`. Globale Option `email {$ACME_EMAIL}`.
- Neuer Snippet `(shared_assets)`: `handle /shared/*` → `shared:80` (Prefix gestrippt). Wird in
  **jedem** App-Host als erster `handle`-Block importiert, damit jede Seite (auch die öffentlichen
  wie share `/d/*`, status `/p/*`, pass `/s/*`, know `/share/*`) das Designsystem **relativ** unter
  `/shared/…` lädt. Hosts, die bisher nur einen `route {}`-Block hatten, bekommen
  `handle { route { … } }` (Bauregel 8: keine nackten Direktiven neben `handle`).
- CSP verliert die Domain: `script-src 'self'`, `style-src 'self' 'unsafe-inline'`,
  `font-src 'self' data:`, `img-src 'self' data: blob:`, `form-action 'self' https://auth.{$DOMAIN}`.
- emha-spezifische Produktionsblöcke (Staging-Edge `*.staging.emha.app`, `*.sites.staging.emha.app`)
  wandern nach `caddy/extra/emha-staging-edge.Caddyfile`; die Haupt-Caddyfile endet mit
  `import /etc/caddy/extra/*.Caddyfile` (leerer Glob = nur Warnung). Compose mountet `./caddy/extra`.
- `scripts/staging/make-caddyfile.sh` schreibt keine Domains mehr um: nur `auto_https off`,
  `http://`-Präfix vor jede Site-Adresse, `*.sites.{$DOMAIN}`-Block wie bisher ersetzen.
- `scripts/ci.sh` validiert mit `-e DOMAIN -e ACME_EMAIL`.

## 3. Shared-Laufzeit (`shared/`)

Lade-Reihenfolge im `<head>` jeder App-Seite (alle Pfade relativ, gleiche Origin):

```html
<html lang="de" data-app="doku">          <!-- Dashboard: data-apex statt data-app -->
<link rel="stylesheet" href="/shared/tokens.css">
<link rel="stylesheet" href="/shared/branding/brand.css">
<link rel="icon" type="image/svg+xml" href="/shared/branding/favicon.svg">
<script src="/shared/brand.js"></script>
<script src="/shared/theme.js"></script>
<script src="/shared/links.js"></script>
```

- `shared/brand.js` wird vom `shared`-Container per Caddy-`templates` aus der Umgebung gerendert:
  `window.stackBrand = { name, wordmark, tagline, domain }` (alle Strings, JSON-escaped).
- `shared/links.js` (neu, statisch): berechnet `window.stack = { domain, brand, url(app), auth }`.
  `domain` = `stackBrand.domain`, sonst Hostname ohne erstes Label (`data-apex`: Hostname selbst).
  Bei `DOMContentLoaded` füllt es:
  - `[data-link="dashboard"]` → `https://$DOMAIN`, `[data-link="profile"]` → `https://profile.$DOMAIN`,
    `[data-link="password"]` → `https://auth.$DOMAIN/if/flow/default-password-change/`,
    `[data-link="admin"]` → `https://auth.$DOMAIN/if/admin/`, `[data-link="logout"]` → `https://auth.$DOMAIN/logout`,
    `[data-link="app:<name>"]` → `https://<name>.$DOMAIN`.
  - `[data-brand="wordmark"]` → `BRAND_WORDMARK`, `[data-brand="name"]` → `BRAND_NAME`,
    `[data-brand="wordmark-suffix"]` → Rest von `BRAND_NAME` hinter dem Wordmark (`.app`), sonst leer,
    `[data-brand="tagline"]`.
  - `document.title` = `<data-app> · <BRAND_NAME>` (Dashboard: `BRAND_NAME`), sofern die Seite den
    Titel nicht selbst dynamisch setzt.
- `shared/theme.js`: Cookie-Domain aus dem Hostname abgeleitet (Hostname ohne erstes Label bzw.
  Hostname bei `data-apex`), kein `emha.app` mehr.
- `shared/account-menu.js`: unverändert in der Logik; die Links im Markup tragen `data-link`.
- `shared/favicon.svg` zieht nach `branding/favicon.svg` um.

Kopfzeilen-Markup einer App (Vorlage, identisch in allen Apps):

```html
<span class="brand"><a href="#" data-link="dashboard" data-brand="wordmark">emha</a><span class="sep">/</span><a href="/">doku</a></span>
…
<a href="#" data-link="dashboard" class="btn btn-ghost">← Dashboard</a>
…
<a class="account-item" href="#" data-link="profile">Profil bearbeiten</a>
<a class="account-item" href="#" data-link="password">Passwort ändern</a>
<a class="account-item hidden" id="admin-link" href="#" data-link="admin" target="_blank" rel="noopener">Admin-Panel</a>
<a class="account-item" href="#" data-link="logout">Abmelden</a>
```

Dashboard und authbrand sind statische Caddy-Sites mit `templates`: dort werden Domain und Name
serverseitig eingesetzt (`{{env "DOMAIN"}}`, `{{env "BRAND_NAME"}}`), kein `data-link` nötig.

## 4. Branding-Overlay (`shared/branding/`)

Nur Assets, keine Konfiguration (die steht in `.env`):

- `shared/branding/favicon.svg` – Browser-Tab-Icon (Default: bisheriges emha-Icon).
- `shared/branding/logo.svg` – Wort-/Bildmarke für Anmeldeseite und Dokumente (Default: emha).
- `shared/branding/brand.css` – wird **nach** `tokens.css` geladen und überschreibt nur Variablen
  (`--accent`, `--accent-solid`, …); Default leer bis auf Kommentar.
- `shared/branding/README.md` – was ein Kunde austauschen darf.

Liegt innerhalb von `shared/` (der Container mountet `./shared` als Ganzes schreibgeschützt; ein
zweiter Mount hinein scheitert am fehlenden Mountpoint) → erreichbar als `/shared/branding/…`.
Authentik-Brand (`authentik/blueprints/emha-branding.yaml`): `branding_title: !Env [BRAND_NAME, emha.app]`.

## 5. Serverseitiger Code (Node)

Jede App liest am Anfang von `server.js`:

```js
const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
```

und ersetzt damit jeden literalen Markennamen/Host: PDF-Kopf (`know`, `doku`: `"know.emha.app"` →
`` `know.${DOMAIN}` ``), HTML-Titel/Fußzeilen gerenderter Seiten (`share/lib/render.js`,
`pass/server.js`, `know` Share-Seite), Absender-Defaults (`share@${DOMAIN}`), EHLO-Name (`lookup`),
Testalarm-Text und Heartbeat-URL (`status`, neue Env `PUBLIC_BASE_URL`), TLS-Monitorliste
(`status/lib/seed.js` baut die Hosts aus `DOMAIN`). Gerenderte HTML-Seiten laden `/shared/tokens.css`
relativ. Kommentare dürfen `emha.app` weiter erwähnen; Tests dürfen `emha.app` als Testdatum nutzen.

Authentik-Blueprints: `external_host: !Format ["https://know.%s", !Env DOMAIN]`,
`cookie_domain: !Env DOMAIN`, `authentik_host: !Format ["https://auth.%s", !Env DOMAIN]`.
Die Authentik-Container bekommen `DOMAIN`/`BRAND_NAME` in ihre Umgebung.

## 6. Demo-Daten

Jede App mit eigenem Datenbestand bekommt `seed-demo.js` im App-Verzeichnis (liegt im Image, läuft
per `docker compose exec <app> node seed-demo.js`), **idempotent** (zweiter Lauf ändert nichts,
erkennt vorhandene Demo-Daten an ihrem Namen/Titel), gibt eine Zusammenfassung aus.
`scripts/demo/seed-all.sh` ruft alle nacheinander auf. Apps ohne sinnvollen Demo-Bestand: convert
(zustandslos), pass (Einmal-Geheimnisse), profile (pro Benutzer), sites-admin (Kundensites bleiben).

Gemeinsame fiktive Kunden, damit die Apps zusammenpassen (alle Domains unter `.example`, RFC 2606):

| Kunde | Branche/Ort | Domain | Netz | Umfang |
|---|---|---|---|---|
| Musterbau GmbH | Bauunternehmen, Ulm | musterbau.example | 10.10.0.0/24 (Zentrale), 10.11.0.0/24 (Bauhof Neu-Ulm) | 2 Standorte, 1 Rack (Zentrale), ~25 Geräte, 12 Benutzer, 3 Provider, 6 Lizenzen |
| Zahnarztpraxis Dr. Beispiel | Praxis, Augsburg | praxis-beispiel.example | 10.20.0.0/24 | 1 Standort, kein Rack (Wandschrank), ~12 Geräte, 6 Benutzer |
| Kanzlei Muster & Partner | Steuerberatung, Stuttgart | kanzlei-muster.example | 10.30.0.0/24 | 1 Standort, 1 Rack, ~18 Geräte, 9 Benutzer |

Personen: erfundene deutsche Namen (z. B. Anna Weber, Jonas Vogel, Sabine Krüger). Passwörter
erkennbar fiktiv, aber realistisch geformt (`Demo-2026!Musterbau`). Kein Bezug zu echten Kunden
von emha. Demo-Einträge in `know` sind allgemeine IT-Support-Anleitungen (Problem → Lösung), werden
nur ergänzt, nie bestehende geändert.

## 7. Verifikation

- CI grün (`scripts/ci.sh`, Caddyfile-Validierung mit Env).
- Staging-Deploy mit `DOMAIN=staging.emha.app`; im Browser: Login, Dashboard-Kacheln, Kopfzeilen-Links,
  Kontomenü, Theme-Cookie über Subdomains, öffentliche Seiten (share/status/pass) laden das
  Designsystem; hell und dunkel. `git grep 'emha\.app' -- ':!sites' ':!docs' ':!agent' ':!*.md'`
  liefert nur noch Kommentare, Tests und `caddy/extra/`.
- Produktion: Promote, gleiche Stichprobe. Danach doku: `pg_dump` der doku-DB nach `/opt/backups/`
  (chmod 600), alle echten Kunden über die Admin-API löschen, Demo-Seed einspielen.
