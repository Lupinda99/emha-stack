# Bestandsaufnahme Sicherheit 2026-09-21

Reine Code-Durchsicht des lokalen Klons (Branch `feat/verkaufsreife` = aktueller `main`), ohne
Zugriff auf den Server. Baut auf dem Vollaudit vom 16.09. (`docs/sicherheit-audit-2026-09-16.md`)
und dem verifizierten Stand in Memory `emha_app_security_state` auf; dort behobene Befunde werden
hier nicht wiederholt. Schwerpunkt ist alles, was seit dem 16.09. neu dazukam: die fünf
Domain-Monitore in `status`, die öffentlichen Status-Pfade, `sites`/`sites-admin`, der
Whitelabel-Umbau (Caddy-Templates), Installer und Blueprints. Der übrige Stack wurde per
Stichprobe gegengelesen.

Was ich nicht am laufenden System nachweisen konnte, ist als **zu prüfen** markiert.

## Kurzfassung

Der neue Code hält das Niveau des Bestands: SSRF-Guard in allen fünf neuen Checkern dort, wo
tatsächlich eine Verbindung aufgebaut wird (HTTP, TCP, TLS, SMTP, Whois-Referral), reine
DNS-Checker bewusst ohne; Konfig-Whitelists je Monitorart; Heartbeat- und Statusseiten-Token mit
160–192 bit und Drossel; jede Ausgabe im Frontend über `escapeHtml`; `sites-admin` und
`sites-gateway` sauber getrennt; alle 14 Node-Container als `node`; Caddy-Environment-Liste
vollständig; Blueprints mit `matching_mode: strict` für alle 13 Provider.

Die schwereren Punkte liegen wieder drumherum:

1. **Der Access-Control-Blueprint deckt nur 8 der 13 Apps ab** — `go`, `status`, `labels`
   haben keine Policy. Bei einer Kundeninstallation per `install.sh` erreicht jeder angemeldete
   Benutzer diese drei Apps. Auf emha.app zu prüfen, ob die Bindungen manuell in der DB liegen.
2. **Passwortgeschützte Kundensites sind ohne Drossel brute-forcebar und per synchronem scrypt
   DoS-bar** — ein Angreifer ohne Login kann mit wenigen Dutzend Anfragen pro Sekunde den einen
   Gateway-Prozess und damit alle Kundensites blockieren.
3. **Installer legt Postgres-Rollen mit dem Passwort im Kommandozeilenargument an** — sichtbar in
   `ps` und im Fehlerfall im Postgres-Container-Log.
4. **`AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS` ist auf 172.18/172.19 festgenagelt** — bei einem
   anderen Docker-Subnetz zählt die neue Brute-Force-Policy alle Fehlversuche auf die Caddy-IP
   und sperrt nach fünf Fehlversuchen die Anmeldung für alle (zu prüfen).

Dazu ein funktionaler Befund mit hoher Tragweite: `X-Robots-Tag: noindex` liegt über **allen**
Kundensites unter `*.sites.<domain>`.

## Befunde

### HOCH

#### H1 — Drei Apps ohne Zugriffs-Policy im Blueprint
- **Datei:** `authentik/blueprints/access-control.yaml` (Policies nur für convert, doku, know,
  lookup, pass, share, sites, speak); `authentik/blueprints/dashboard-forward-auth.yaml` legt
  aber 13 Anwendungen an (zusätzlich dashboard, go, status, labels, profile).
- **Szenario:** Kunde installiert per `install.sh`, legt Benutzer an und ordnet sie einer
  `tool-*`-Gruppe zu. Jeder dieser Benutzer erreicht ohne weitere Gruppe `go` (Kurzlinks,
  Tracking-Pixel, Kampagnen anlegen), `status` (alle Monitorziele, Kunden, Vorfälle; Admin-Rechte
  innerhalb der App hängen nur an `admins`) und `labels`. `dashboard` und `profile` sind
  absichtlich für alle offen; `go`/`status`/`labels` nicht. Bauregel 2 ist für diese drei nicht
  erfüllt. Auf emha.app **zu prüfen**: existieren die Bindungen `tool-go-access`,
  `tool-status-access`, `tool-labels-access` in der DB? Der Blueprint legt sie nicht an, löscht
  sie aber auch nicht.
- **Fix (S):** drei Blöcke nach dem Muster von `policy-tool-sites` ergänzen (Gruppe,
  Expression-Policy mit `is_superuser or ak_is_group_member(...)`, Binding auf die Application).
  In `scripts/install/test.sh` eine Prüfung ergänzen: jede `slug:` aus
  `dashboard-forward-auth.yaml` außer `dashboard`/`profile` muss in `access-control.yaml` eine
  Bindung haben.

### MITTEL

#### M1 — Kundensites: Basic-Auth ohne Drossel, synchroner scrypt, Mindestlänge 4
- **Datei:** `sites/server.js:42-48`, `sites/lib/auth.js:23` (`scryptSync`),
  `sites-admin/server.js:74` (`password.length >= 4`); `caddy/Caddyfile:515-524` (kein
  Rate-Limit-Modul in Caddy).
- **Szenario:** Ohne Login schickt ein Angreifer parallel Anfragen mit beliebigem
  `Authorization: Basic …` an eine passwortgeschützte Site. Jede Anfrage rechnet
  `scryptSync` (N=16384, ~50–100 ms) **im Event-Loop des einzigen Gateway-Prozesses** — ab
  ~20 Anfragen/s stehen alle Kundensites still. Nebenbei sind 4-stellige Passwörter (Freigabe
  durch sites-admin) in Stunden durchprobiert. Registry wird zudem bei jeder Anfrage von der
  Platte gelesen (`loadRegistry` in der Middleware).
- **Fix (S/M):** (1) Fixed-Window-Limiter je IP+Slug vor `verifyPassword` (z. B. 10
  Fehlversuche / 10 min, 429 danach; Vorlage `status/lib/ratelimit.js`); (2) `crypto.scrypt`
  asynchron statt `scryptSync`; (3) kleiner Verifikations-Cache (Hash von Passwort+Salt → ok,
  60 s), damit ein legitimer Besucher nicht bei jedem Asset erneut scrypt kostet; (4)
  Mindestlänge in `sites-admin` auf 12 anheben (die UI generiert ohnehin); (5) Registry im
  Speicher halten und per `fs.watch`/mtime nachladen.

#### M2 — Installer: Rollenpasswort im psql-Argument
- **Datei:** `scripts/install/lib.sh:464` (`psql_super -d postgres -c "CREATE ROLE $app LOGIN
  PASSWORD '$pass'"`), gleiches Muster `scripts/staging/init-db.sh:20`.
- **Szenario:** Das Passwort steht im argv von `docker compose exec … psql -c …` und ist während
  des Laufs für jeden Prozess auf dem Host per `ps` lesbar. Schlägt das Statement fehl (Syntax,
  Verbindung mitten im Lauf), schreibt Postgres mit dem Standard `log_min_error_statement=error`
  das **komplette Statement inklusive Passwort** ins Container-Log (json-file, 3×10 MB, `docker
  logs`). Die Passwörter sind alphanumerisch, SQL-Injection ist damit ausgeschlossen — es geht
  nur um die Sichtbarkeit.
- **Fix (S):** SQL über stdin, Passwort per Umgebungsvariable in den Container und in psql mit
  `\set pw `echo "$ROLE_PW"`` und `PASSWORD :'pw'` einsetzen; davor `SET
  log_min_error_statement = 'panic';` in derselben Sitzung (die Rolle `authentik` ist
  Superuser, darf das). Gleiche Änderung in `init-db.sh`.

#### M3 — Vertrauenswürdige Proxy-Netze fest verdrahtet (zu prüfen)
- **Datei:** `docker-compose.yml:136` (`AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS:
  172.18.0.0/16,172.19.0.0/16`); `docker-compose.staging.yml` setzt bewusst `172.16.0.0/12`,
  weil die Staging-Netze andere Subnetze bekamen.
- **Szenario:** Auf einem Kundenhost, auf dem `web`/`internal` andere Subnetze erhalten (weitere
  Docker-Netze vorhanden, `default-address-pools` geändert), verwirft Authentik
  `X-Forwarded-For`. Die neue Reputation-Policy aus `auth-hardening.yaml` (`check_ip: true`,
  Schwelle −5) zählt dann jeden Fehlversuch weltweit auf die Caddy-Container-IP: fünf falsche
  Passwörter von irgendwo sperren die Anmeldung für alle Benutzer. Zusätzlich fehlt
  `X-Forwarded-Proto` → http-Redirects. Ob das auf emha.app greift, hängt vom realen Subnetz ab —
  nicht aus dem Repo verifizierbar.
- **Fix (S):** `172.16.0.0/12` (wie Staging) im Haupt-Compose, oder Installer liest das Subnetz
  per `docker network inspect web` und schreibt `AUTHENTIK_TRUSTED_PROXIES` in `.env`.

### NIEDRIG

#### N1 — status: Webhook-Versand ohne SSRF-Guard
- **Datei:** `status/lib/alerts.js:43-57` (`fetch(url, …)` auf Admin-eingegebene URL, folgt
  Redirects).
- **Szenario:** Ein Admin (oder wer eine Admin-Sitzung hat) legt als Webhook
  `http://doku:3000/api/…` oder `http://authentik-server:9000/…` an; status POSTet bei jedem
  Alarm JSON ins interne Netz. Ohne Internal-Secret/Token richtet das nichts an, aber lookup und
  alle Checker gehen durch den Guard — der Alarmkanal ist die einzige Lücke.
- **Fix (S):** `resolveGuardedTarget` + gepinnter `lookup` wie in `checkHttp`, `redirect:
  "manual"`.

#### N2 — status: E-Mail-Kanal ohne `requireTLS`
- **Datei:** `status/lib/alerts.js:10-16` (`secure` nur bei Port 465).
- **Szenario:** Port 587 gegen einen Relay, der STARTTLS nicht anbietet (oder ein Angreifer im
  Pfad entfernt das Angebot) → nodemailer sendet `STATUS_SMTP_USER/PASS` im Klartext.
- **Fix (S):** `requireTLS: port !== 465`.

#### N3 — status: Test-Endpunkt gibt Fehlertext des Transports zurück
- **Datei:** `status/server.js:516` (`res.status(502).json({ error: String(err.message) })`).
- **Szenario:** `getaddrinfo ENOTFOUND doku` u. Ä. verraten interne Hostnamen; nur Admins.
- **Fix (S):** feste Meldung, Detail ins Log.

#### N4 — sites: `/ask` und `/healthz` über den öffentlichen Host erreichbar
- **Datei:** `sites/server.js:22-33` (vor der Host-Prüfung registriert); Caddy proxied
  `*.sites.<domain>` komplett.
- **Szenario:** `https://irgendwas.sites.<domain>/ask?domain=kunde.sites.<domain>` antwortet
  200/404 → Orakel, welche Kunden-Slugs existieren (auch Staging-Slugs über den Delegate-Zweig).
  Certificate Transparency verrät die Namen ohnehin, deshalb nur NIEDRIG.
- **Fix (S):** `/ask` nur beantworten, wenn `req.hostname` das Site-Suffix **nicht** trägt
  (Caddy ruft mit `Host: sites-gateway:3000`), sonst 404.

#### N5 — sites/sites-admin: Registry-Lookup über Prototyp-Schlüssel
- **Datei:** `sites/lib/registry.js:19-27`, `sites/server.js:32,40`,
  `sites-admin/server.js:105-137` (kein `isValidSlug` in PATCH/DELETE).
- **Szenario:** `registry["constructor"]` ist ein truthy Funktionsobjekt: `/ask?domain=
  constructor.sites.<domain>` liefert 200, Caddy stellt ein Let's-Encrypt-Zertifikat für den
  Namen aus (Gateway liefert danach 404). In sites-admin setzt `PATCH /api/clients/__proto__`
  mit `{ "password": "x" }` `Object.prototype.passwordHash` — Prototype Pollution im
  Admin-Prozess (danach zeigt jede Zeile `hasPassword: true`, bis zum Neustart). Nur für
  Mitglieder von `tool-sites`.
- **Fix (S):** `Object.hasOwn(registry, slug)` an allen vier Stellen, `isValidSlug` auch für
  `req.params.slug`, Registry als `Object.create(null)` parsen.

#### N6 — know: öffentliche Freigabe-Pfade ohne Drossel
- **Datei:** `know/server.js:1031` (`/share/:token`), `:1073` (Attachment-Download).
- **Szenario:** Einzige anonymen Pfade im Stack ohne Limiter (share, pass, status, go haben
  alle einen). Token 192 bit → Raten aussichtslos; bleibt eine DB-Abfrage je Anfrage.
- **Fix (S):** Fixed-Window-Limiter wie `pass/lib/ratelimit.js`, 60/min/IP.

#### N7 — dashboard: `DOMAIN` in `href` ohne `| html`
- **Datei:** `dashboard/index.html:109-112, 136-206` (`href="https://know.{{env
  "DOMAIN"}}"`); `BRAND_*` sind überall escaped, `brand.js` nutzt `toJson`, die
  `placeholder`-Header sind mit `html` escaped.
- **Szenario:** Nur der Betreiber setzt `DOMAIN`, und `domain_pruefen` im Installer lässt keine
  Anführungszeichen zu — ein hand-editiertes `.env` könnte trotzdem Attribut-Injection erzeugen.
- **Fix (S):** `{{env "DOMAIN" | html}}` an allen Stellen; alternativ die Links komplett
  `links.js` überlassen (`data-link`), wie die Bauregel es vorsieht.

#### N8 — update.sh / promote.sh: kein Signaturnachweis des geholten Stands
- **Datei:** `update.sh:41-47`, `scripts/promote.sh:18`.
- **Szenario:** Ein Kunde führt als root aus, was auf `origin/main` liegt. Wer den GitHub-Zugang
  oder ein Deploy-Token kompromittiert, führt Code auf allen Kundenservern aus.
- **Fix (M):** Releases als signierte Tags, `git verify-tag` (bzw. `verify-commit`) vor dem
  Merge, Kunden folgen einem Tag statt `main`.

#### N9 — `PGPASSWORD=…` im Prozess-Argument
- **Datei:** `scripts/install/lib.sh:446`, `scripts/backup.sh:45,54`,
  `scripts/staging/init-db.sh:13`.
- **Szenario:** `docker compose exec -e PGPASSWORD=<wert>` steht kurz im argv (host `ps`).
- **Fix (S):** `PGPASSWORD` exportieren und `-e PGPASSWORD` **ohne** Wert übergeben — Docker
  übernimmt den Wert aus der Umgebung, argv bleibt sauber.

#### N10 — Bootstrap-Admin-Passwort bleibt dauerhaft in `.env` und geht auf stdout
- **Datei:** `install.sh:225-234`, `scripts/install/lib.sh:141` (Idempotenz überschreibt es
  nie).
- **Szenario:** Terminal-Mitschnitte (`script`, CI-Logs, Copy-Paste in Tickets) enthalten das
  Passwort; `.env` wird zudem in `stack-config.tar.gz` gesichert. Die Variable wirkt nur beim
  ersten Start.
- **Fix (S):** Im Abschluss-Text ausdrücklich „nach Erstanmeldung ändern", und `update.sh`
  leert `AUTHENTIK_BOOTSTRAP_PASSWORD`, sobald `akadmin` existiert.

#### N11 — Keine Passwort-Richtlinie in den Blueprints
- **Datei:** `authentik/blueprints/auth-hardening.yaml` (Reputation −5, MFA-Pflicht — gut; kein
  `authentik_policies_password.passwordpolicy`).
- **Szenario:** Authentik erzwingt ohne Policy keine Mindestlänge; ein Kunde vergibt
  „Sommer2026".
- **Fix (S):** Password-Policy (≥ 12 Zeichen, HIBP-Check) an `default-password-change` binden.

#### N12 — Container-Härtung ohne `no-new-privileges`/`cap_drop`
- **Datei:** `docker-compose.yml` (kein `security_opt`, kein `cap_drop`, kein `read_only`).
- **Szenario:** Reduziert nur die Auswirkung einer künftigen RCE; alle 14 App-Container laufen
  bereits als `node`, Caddy-Container als root (Image-Standard, Ports 80/443).
- **Fix (S):** YAML-Anker `x-hardening` mit `security_opt: [no-new-privileges:true]`,
  `cap_drop: [ALL]` (status braucht `ping` per setcap im Image — dort `CAP_NET_RAW` behalten),
  `tmpfs` für `/tmp` bei convert/speak.

#### N13 — sites: `Cache-Control: public` auf passwortgeschützten Sites
- **Datei:** `sites/server.js:55` (`maxAge: '5m'` → Express setzt `public, max-age=300`).
- **Szenario:** Geteilte Caches gibt es im Pfad nicht; Browser-Cache auf einem geteilten Rechner
  zeigt Inhalte nach dem „Abmelden" (das es bei Basic-Auth nicht gibt) weiter an.
- **Fix (S):** bei `entry.passwordHash` `setHeaders` mit `Cache-Control: private, no-store`.

### INFO

#### I1 — `noindex` auf allen Kundensites (funktional, hohe Tragweite, zu prüfen)
- **Datei:** `caddy/Caddyfile:521` (`import hardening` im `*.sites.{$DOMAIN}`-Block), Snippet
  `hardening` setzt `X-Robots-Tag "noindex, nofollow"` (Zeile 57); gleiches in
  `scripts/staging/make-caddyfile.sh:33-39` und `caddy/extra/emha-staging-edge.Caddyfile:21-30`.
- **Wirkung:** Jede live geschaltete Kundenwebsite (tieraerzte-wiblingen, stb-schaupp,
  bau-eberhardt, …) trägt am Perimeter `noindex` — Sitemaps, Schema.org und die SEO-Pässe der
  `site-*`-Agenten sind damit wirkungslos. Laut Memory ist nur die emha-Landing bewusst
  `noindex`; in `docs/superpowers/specs/2026-09-17-client-sites-hosting-design.md` und
  `sites/agents/README-sites.md` steht nichts dazu. Kein Sicherheitsproblem, aber ein
  Produktfehler.
- **Fix (S):** eigenes Snippet `hardening_sites` (Header-Entfernung + Permissions-Policy, ohne
  `X-Robots-Tag`) für die drei Sites-Blöcke; `noindex` dann je Site über eine Meta-Angabe.

#### I2 — status: Geheimnisse der Monitore im Klartext in SQLite
- `basicAuthPass`, `heartbeatToken`, Webhook-URLs (Teams/Slack/Discord-Secrets in der URL) und
  Alarm-Empfänger liegen unverschlüsselt in `status_data`; der Admin-Detail-Endpunkt
  (`status/server.js:150-160`) liefert sie für die maskierte UI (Bauregel 4, by design). Backups
  sind seit dem 16.09. `600 root`. Akzeptabel; bei Bedarf AES-GCM wie in doku.

#### I3 — Installer: Besitz von `/opt/client-sites` (zu prüfen)
- `scripts/install/lib.sh:64` legt `/opt/client-sites` als `root:root 755` an;
  `sites-admin` läuft als `node` (uid 1000, `sites-admin/Dockerfile:9`) und muss dort
  `mkdir`/`rename` ausführen (`sites-admin/server.js:99,101`). Auf einer frischen Installation
  endet „Kunde anlegen" voraussichtlich mit EACCES → 500. Auf emha.app läuft es, vermutlich weil
  das Verzeichnis dort anders gehört. Fix: `chown 1000:1000 /opt/client-sites` im Installer.

#### I4 — `env_quote` und der Compose-Parser (zu prüfen)
- `scripts/install/lib.sh:90-102` schreibt Werte mit `$` als `"…\$…"`. bash liest das
  korrekt; ob der dotenv-Parser von `docker compose` `\$` in doppelten Anführungszeichen ebenfalls
  als literales `$` nimmt (oder `$$` erwartet), ist nicht verifiziert. Betrifft nur `BRAND_*`
  mit Dollarzeichen.

#### I5 — Statische Caddy-Container liefern ihre eigene `Caddyfile` aus
- `dashboard`, `authbrand`, `shared` mounten das ganze Verzeichnis als `/srv` (inkl.
  `Caddyfile`, `README.md`). Inhalt ist im Repo öffentlich einsehbar für Teammitglieder,
  harmlos; bei Bedarf `@deny path /Caddyfile` → 404.

#### I6 — Bekannt und weiterhin offen (aus dem 16.09.)
- Off-site-Backup ohne Ziel; Agent-Code-Signing; `style-src 'unsafe-inline'`; Node 20 außerhalb
  der Wartung; `audit_log` gehört der `doku`-Rolle selbst.

## Bestätigt sauber (geprüft, in Ordnung)

**status (neu)**
- SSRF: `checkHttp` pinnt die Verbindung per undici-`lookup` auf die geprüfte IP (kein
  Rebinding), `checkTcp`/`checkTls`/`checkSmtp` verbinden nur zur Guard-IP mit SNI auf den
  Hostnamen; `domain.js:110-114` schickt auch den von IANA **gelieferten** Referral-Whois-Server
  durch `resolveGuardedTarget`; `blacklist`, `emailsec`, `dnsdrift` sind reine DNS-Abfragen
  ohne Verbindungsaufbau (`email-security.js` ohne `fetch`); `internal-checks.js` nur feste URLs.
- Guard-Logik (`lib/ssrf.js`) deckt 0/8, 10/8, 127/8, 169.254/16, 172.16/12, 192.168/16,
  100.64/10, ≥224/8, IPv6 loopback/mapped/link-local/ULA/multicast, Container-Namen und
  `.internal`/`.local`.
- Injection: `safeHelo` (`smtp.js:47-50`) und `isValidDomain` (`domain.js:102-105`) verhindern
  CRLF in EHLO bzw. Whois-Query; Antwortgrößen gedeckelt (16 KB SMTP, 64 KB Whois, 512 KB
  HTTP-Body); Gesamt-Deadline im SMTP-Dialog; Blacklist-Zonen nur aus `ALLOWED_BLACKLIST_ZONES`.
- Konfiguration: `validateKindConfig` als eigener ablehnender Schritt, danach
  `pickKnownConfigKeys`-Whitelist je Art; dnsdrift-Basis nur serverseitig erfasst, leere Basis
  abgelehnt; Heartbeat-Token nie per PUT überschreibbar; `redactConfig` entfernt Token und
  Basic-Auth-Passwort in der Liste und für Nicht-Admins.
- Öffentliche Pfade: `/h/<token>` (192 bit, 120/min/IP, `msg` auf 200 Zeichen, im Admin-UI
  escaped), `/p/<token>` + `/api/public/<token>` (160 bit, 60/min/IP, widerrufbar, nur
  Name/Zustand/Verfügbarkeit); Caddy-Block korrekt als `handle`-Split mit
  `strip_client_identity` auf Site-Ebene; `trust proxy` sicher, weil Caddy ≥ 2.5 fremde
  `X-Forwarded-For` ohne `trusted_proxies` verwirft.
- Frontend: alle `innerHTML`-Pfade in `app.js` und `public.js` gehen durch `escapeHtml`
  (inkl. Anführungszeichen); zentrale Fehler-Middleware ohne `err.message`.

**sites / sites-admin**
- Slug-Regex `^[a-z0-9-]+$` (≤ 63) vor jedem `path.join`; Express-static mit `dotfiles`-Ignore,
  kein Traversal; Passwort-Hash scrypt mit 16-Byte-Salt und `timingSafeEqual`; Registry-Schreiben
  atomar (tmp + rename); Gateway mountet nur lesend, Admin schreibend, getrennte Prozesse;
  `on_demand_tls ask` fail-closed; `sites-admin` mit eigenem Internal-Secret und Policy
  `tool-sites`; sites-admin-Frontend escaped alle Ausgaben.

**Whitelabel**
- `shared/Caddyfile` wendet `templates` nur auf `/brand.js` an; `brand.js` nutzt `toJson`
  (korrektes JS-Escaping); `dashboard/index.html` escaped `BRAND_*` und die
  `X-Authentik-*`-Platzhalter mit `html`; `authbrand` nutzt keine Templates; `links.js` lässt
  in `data-link="app:…"` nur `[a-z0-9-]` zu; kein Hostname mehr in der CSP.

**Caddy / Compose**
- Jeder Host importiert `security_headers` (auth nur HSTS, bewusst), `hardening`,
  `accesslog`; `app_csp` auf allen App-Hosts (nicht auf auth und `*.sites`, beides
  begründet); jeder Split-Host ausschließlich aus `handle`-Blöcken;
  `strip_client_identity` auf Site-Ebene vor jedem `forward_auth` bzw. innerhalb `sso_app`;
  Staging-Kante strippt ebenfalls. 13 `*_INTERNAL_SECRET` in der Caddy-Umgebung, je App genau
  ihr eigenes; kein Docker-Socket; Postgres nur im `internal`-Netz; Blueprints `:ro`;
  `sites-gateway` beide Datenpfade `:ro`; Log-Rotation auf allen Containern.

**Blueprints**
- 13 Proxy-Provider mit `property_mappings`, `external_host` aus `DOMAIN`, jeweils zwei
  `redirect_uris` (Outpost-Callback + App-URL) mit `matching_mode: strict`; alle vorhandenen
  Policies mit Superuser-Bypass; Reputation-Policy (IP+Benutzername, −5) negiert an den
  Anmelde-Flow gebunden; MFA-Stage `not_configured_action: configure` (TOTP-Pflicht).

**Installer**
- Secrets aus `openssl rand` (32 Byte hex bzw. 32 Zeichen alnum, unverzerrt); `.env` per
  `mktemp` + `chmod 600`, vorhandene Werte nie überschrieben; `.gitignore` schließt `.env*`
  aus, `.env.example` ohne Werte; `update.sh` verweigert bei schmutzigem Arbeitsbaum, nur
  Fast-Forward, Backup davor; Backup mit `umask 077` auf Host und im Container; kein `-it`,
  keine Heredocs durch `ssh`.

**Stack-weit (Stichprobe)**
- lookup: eigener Guard `lib/ssrf-guard.js`, TLS-Verbindungen zur geprüften IP mit
  `servername`; Whois-Referral durch den Guard.
- Uploads: convert/know/doku/share speichern unter `randomUUID` + auf `[a-zA-Z0-9.]`
  gefilterter Endung, `limits.fileSize` gesetzt (25/200/10 MB), share mit `sanitizeFilename`;
  kein `originalname` in einem Pfad.
- Downloads: share setzt `nosniff` + `attachment`/`inline` bewusst; know `res.download`.
- Drosseln: share 90/20 pro min + 10 Passwortversuche; pass 30/min; go 60/min POST, 300/min
  Träger, weiche Bremse am Kurzcode; status 120/60; doku per Benutzer je teurer Route.
- Tokens: share/pass/know/status 24 Byte, doku-Agent 32 Byte, go-Token 16 Byte hex; überall
  `crypto`, nirgends `Math.random`.
- Logs: kein `console.*` mit Token/Passwort/Secret (einzige Fundstelle ist eine Warnung ohne
  Wert).
- doku: Löschen/Wiederherstellen/Purge nur `isAdminReq`; `export-all` verlangt Identität, ist
  auf 3/min gedrosselt, entschlüsselt über `decryptIfAllowed(req, …)` (Rechte-Matrix greift)
  und schreibt einen Audit-Eintrag `exported`; Schreibsperre für `doku-readonly` zentral mit
  bewusster Ausnahme nur für `interpret` (schlägt nur vor).
- Assistent: Server sucht die Aktion in `ASSISTANT_ACTIONS` (fester Tabelle), Parameter
  laufen durch `ASSISTANT_PARAM_VALIDATORS`, `JSON.parse` der Modellausgabe im try/catch;
  Widget zeigt `METHODE /pfad` + maskierte Parameter und baut nur bei Treffer in der
  Freigabeliste (relative Pfade, kein `//`, kein `..`) überhaupt einen Bestätigen-Knopf —
  propose-then-confirm eingehalten, Prompt-Injection über gespeicherte Inhalte kann höchstens
  eine erlaubte Aktion mit validierten Parametern vorschlagen, nie ausführen.

## Top-10-Fixliste (nach Risiko)

| # | Befund | Aufwand |
|---|--------|---------|
| 1 | H1 — Policies für `go`, `status`, `labels` in `access-control.yaml` + Test im Installer; auf emha.app DB prüfen | S |
| 2 | M1 — sites: Limiter je IP+Slug, `scrypt` async, Verifikations-Cache, Mindestlänge 12 | S/M |
| 3 | M3 — `TRUSTED_PROXY_CIDRS` auf `172.16.0.0/12` bzw. vom Installer ermitteln (vorher auf emha.app Subnetz prüfen) | S |
| 4 | M2 — `CREATE ROLE` per stdin mit `:'pw'`, `log_min_error_statement` in der Sitzung anheben; auch `init-db.sh` | S |
| 5 | I1 — `hardening_sites` ohne `X-Robots-Tag` für die drei Sites-Blöcke (Produktfehler, Kundenwirkung) | S |
| 6 | N2 — `requireTLS` im E-Mail-Alarmkanal | S |
| 7 | N5 — `Object.hasOwn` + Slug-Validierung in PATCH/DELETE (sites, sites-admin) | S |
| 8 | N1 — SSRF-Guard und `redirect: "manual"` für Webhooks | S |
| 9 | N8 — signierte Release-Tags, `git verify-tag` in `update.sh` | M |
| 10 | N4 + N6 — `/ask` nur intern beantworten; Limiter auf `know /share/*` | S |

Danach in einem Rutsch (je S): N3, N7, N9, N10, N11, N12, N13, I3.
