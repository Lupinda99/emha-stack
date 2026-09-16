# go.emha.app — Tracking v2 (Design-Spec)

Datum: 2026-09-16 · Status: freigegeben (Nutzer: „wenns für dich passt passts für mich auch")
Bezug: `/opt/stack/go/` (Express + Postgres, SPA in `public/`), Caddy-Block `go.emha.app` in `/opt/stack/caddy/Caddyfile`.

## Ziel

go.emha.app von einem Kurzlink-Tool mit Pixeln zu einem **Tracking-Werkzeug mit mehreren Trägern** ausbauen: Links, Pixel, getrackte Bilder, getrackte Dateien, Web-Snippet für Kunden-Websites, Mailings mit personalisierten Empfängern. Pro Treffer wird **so viel erfasst, wie technisch geht** (Entscheidung Nutzer: Roh-IP + dauerhafte Besucher-ID speichern). Alle Treffer landen in **einer** Ereignistabelle, damit Dashboard, Live-Feed, Filter, Export, Bot-Filter und Aufbewahrung einmal gebaut werden.

Entscheidungen des Nutzers:
1. Datenhaltung **maximal**: Roh-IP speichern, dauerhafte Besucher-ID per Cookie, Klarnamen bei personalisierten Empfängern.
2. Mail-Versand: **Runde 1 nur Snippet-Erzeugung**, Datenmodell so bauen, dass SMTP-Versand in Runde 2 ohne Umbau folgt.
3. Datenmodell **A**: Träger-Tabellen getrennt, Treffer vereinheitlicht in `hits`.

## 1. Datenmodell

### Träger

| Tabelle | Neu? | Felder (zusätzlich zu id/created_by/created_at/archived_at/campaign_id/customer_id/customer_name) |
|---|---|---|
| `links` | bestehend | `capture_mode TEXT NOT NULL DEFAULT 'redirect'` (`redirect` \| `beacon` \| `gps`) ersetzt `gps_enabled` (Migration: `gps_enabled=true` → `'gps'`); Rest unverändert |
| `pixels` | bestehend | unverändert; `mailing_id INTEGER NULL REFERENCES mailings ON DELETE SET NULL` |
| `images` | neu | `name`, `token TEXT UNIQUE`, `mime`, `ext`, `size_bytes`, `width`, `height`, `storage_path` |
| `files` | neu | `name`, `token TEXT UNIQUE`, `filename` (Download-Name), `mime`, `size_bytes`, `storage_path` |
| `sites` | neu | `name`, `domain`, `site_key TEXT UNIQUE` (öffentlich, im Snippet) |
| `mailings` | neu | `name`, `subject`, `body_html` (Vorlage mit Platzhaltern), `from_address TEXT NULL` (für SMTP später), `pixel_id` (automatisch angelegtes Pixel) |
| `mailing_recipients` | neu | `mailing_id` (CASCADE), `email`, `name`, `fields JSONB`, `token TEXT UNIQUE` (12 Zeichen, Alphabet wie Kurzcodes), `status TEXT DEFAULT 'draft'`, `sent_at`, `send_error` |
| `campaigns` | bestehend | + `customer_id`, `customer_name` |

`customer_id`/`customer_name` auf allen Trägern + Kampagnen: `customer_id` ist die doku-Kunden-ID, `customer_name` ein Cache des Namens zum Anzeigen/Filtern (kein FK, andere DB).

### Ereignisse

```sql
CREATE TABLE hits (
  id BIGSERIAL PRIMARY KEY,
  carrier_type TEXT NOT NULL,        -- link | pixel | image | file | site
  carrier_id INTEGER NOT NULL,
  event TEXT NOT NULL,               -- click | open | view | download | pageview
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  token TEXT UNIQUE,                 -- öffentlicher Treffer-Token (für _gk, Beacon-Nachträge, Conversions)
  ip INET,
  ip_asn INTEGER, ip_org TEXT, ip_type TEXT,          -- ip_type: isp | hosting | vpn | unknown (Heuristik)
  country TEXT, region TEXT, city TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION, timezone TEXT,
  referrer TEXT, referrer_host TEXT,
  user_agent TEXT, browser TEXT, browser_version TEXT, os TEXT, os_version TEXT,
  device_type TEXT, device_vendor TEXT, device_model TEXT,
  email_client TEXT,                 -- Outlook | Gmail | Apple Mail | Thunderbird | Yahoo | ... | NULL
  language TEXT,
  is_bot BOOLEAN NOT NULL DEFAULT false, bot_reason TEXT,
  proxied BOOLEAN NOT NULL DEFAULT false,             -- Gmail-Image-Proxy, Apple Mail Privacy/Private Relay
  visitor_id UUID REFERENCES visitors(id) ON DELETE SET NULL,
  recipient_id INTEGER REFERENCES mailing_recipients(id) ON DELETE SET NULL,
  utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  gps_lat DOUBLE PRECISION, gps_lng DOUBLE PRECISION, gps_accuracy_m DOUBLE PRECISION, gps_captured_at TIMESTAMPTZ,
  page_url TEXT, page_title TEXT,    -- nur site-Events
  client JSONB,                      -- Client-Daten (siehe §3), NULL wenn keine
  engagement JSONB                   -- {duration_ms, scroll_pct, clicks}, per sendBeacon nachgetragen
);
CREATE INDEX ON hits (carrier_type, carrier_id, occurred_at DESC);
CREATE INDEX ON hits (occurred_at DESC);
CREATE INDEX ON hits (visitor_id);
CREATE INDEX ON hits (recipient_id);

CREATE TABLE visitors (
  id UUID PRIMARY KEY,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_ip INET, last_ip INET, hit_count INTEGER NOT NULL DEFAULT 0
);
```

`conversions.click_id` → `conversions.hit_id BIGINT REFERENCES hits(id) ON DELETE CASCADE`.

`clicks` und `pixel_opens` entfallen nach Migration (§8).

## 2. Server-seitige Anreicherung

Eine Funktion `enrich(req)` wird von jeder Träger-Route aufgerufen und liefert alle Spalten außer Träger-/Event-Bezug:

- **IP**: `req.ip` (Trust-Proxy ist gesetzt), roh gespeichert.
- **Geo**: `geoip-lite` (`country`, `region`, `city`, `ll` → lat/lng, `timezone`).
- **ASN**: neue lokale Datenbank `data/ip2asn.tsv` (Snapshot von iptoasn.com, `ip2asn-combined.tsv`, IPv4+IPv6; beim Start in sortierte Bereiche geladen, Binärsuche). Liefert `ip_asn`, `ip_org`. `ip_type`-Heuristik: Organisationsname matcht `/hosting|cloud|server|datacenter|vps|amazon|microsoft|google|digitalocean|hetzner|ovh|linode|vultr|m247|contabo|leaseweb/i` → `hosting`; kleine Liste bekannter VPN-ASNs (NordVPN/Packethub, ExpressVPN, Mullvad/31173, Proton) → `vpn`; sonst `isp`; ohne Treffer `unknown`. Datei liegt in `go/data/`, Aktualisierung über `go/scripts/update-ip2asn.sh` (manuell, mit Rebuild).
- **UA**: `ua-parser-js@^1` (MIT — 2.x ist AGPL, nicht verwenden) für Browser/OS-Versionen, Gerät (Typ/Hersteller/Modell). Eigene Schicht darüber:
  - **Mail-Client**: `GoogleImageProxy` → Gmail (+`proxied=true`); `Microsoft Outlook`/`MSOffice`/`Outlook-iOS`/`Outlook-Android` → Outlook; `Thunderbird`; `YahooMailProxy` → Yahoo (+proxied); Apple Mail: UA `Mail/…` oder AppleWebKit ohne `Safari/` und ohne Browser-Token → Apple Mail; Apple-Privacy-Erkennung: `ip_org` matcht `/apple|icloud private relay|akamai/i` bei einem Pixel-Open → `proxied=true`.
  - **Bot/Scanner** (`is_bot=true`, `bot_reason`): UA matcht `/bot|crawler|spider|preview|scan|fetch|monitor|headless|python-requests|curl|wget|SkypeUriPreview|Teams|WhatsApp|Slackbot|LinkedInBot|facebookexternalhit|Twitterbot|Barracuda|Mimecast|Proofpoint|SafeLinks|Symantec|Trend/i` → Grund = getroffenes Muster; **SafeLinks-Verdacht**: ASN 8075 (Microsoft) + `os=Windows` + Desktop + kein `Accept-Language` → `bot_reason='safelinks-suspect'`; HTTP-Methode HEAD → Bot.
- **Sprache**: erstes Tag aus `Accept-Language`.
- **Referrer**: roh + Host (URL-Parse, Fehler → NULL).
- **Besucher**: Cookie `_gv` (UUID v4, `Max-Age=34560000` (400 Tage), `Secure`, `HttpOnly`, `SameSite=Lax`, Pfad `/`). Fehlt es, wird es auf der Antwort gesetzt (auch auf dem 302) und ein `visitors`-Datensatz angelegt; vorhanden → `last_seen`, `last_ip`, `hit_count` aktualisiert. Ungültiges Cookie-Format → wie fehlend.
- **Empfänger**: Query-Parameter `r` → `mailing_recipients.token` → `recipient_id` (unbekannter Token wird ignoriert, nicht als Fehler behandelt).
- **UTM**: wie bisher (Query überschreibt Link-Voreinstellung).
- Bots werden **gespeichert**, alle Zählungen (`COUNT`, Unique, Verläufe, Aufschlüsselungen) filtern standardmäßig `is_bot = false`; jede Statistik-API akzeptiert `?bots=1` zum Einschließen und liefert zusätzlich `bot_count`.

## 3. Client-seitige Erfassung

### `/t.js` (Web-Snippet, öffentlich, CORS `*`)

Einbau auf Kunden-Websites: `<script src="https://go.emha.app/t.js" data-site="SITE_KEY" defer></script>`. `/pixel.js` bleibt als Alias (gleicher Inhalt).

Ablauf:
1. Beim Laden `POST /api/beacon` mit `{site_key, event:'pageview', page_url, page_title, referrer, gk (aus ?_gk oder Cookie), sv (Site-Besucher-Cookie `_gsv`, auf der Kundendomain, JS-gesetzt, 400 Tage), client:{…}}`. Antwort: `{hit_token}`.
2. Client-Objekt (Whitelist, alles optional): `screen_w, screen_h, viewport_w, viewport_h, dpr, tz, lang, langs[], platform, touch (bool), connection (effectiveType), dark (bool), cores, memory_gb, cookies_enabled, dnt`.
3. Bei `visibilitychange→hidden`/`pagehide`: `navigator.sendBeacon('/api/beacon/'+hit_token+'/engagement', JSON{duration_ms, scroll_pct, clicks})` — höchstens alle 5 s, letzter Stand gewinnt.
4. `window.goTrack({value,label})` unverändert (Conversion gegen `_gk`; falls kein `_gk`, gegen den eigenen `hit_token` des Pageviews).
5. Korrelation: Enthält der Pageview ein `gk`, wird `hits.visitor_id` des Pageviews auf den Besucher des Klicks gesetzt (falls der Klick einen hat) — so hängt der Website-Besuch am Kurzlink-Klick.

Site-Besucher: `_gsv` ist ein eigener UUID pro Kundendomain; er wird in `client.sv` mitgeschickt und in `visitors` als eigener Besucher geführt (kein domänenübergreifendes Zusammenführen außer über `_gk`).

### Links mit `capture_mode`

- `redirect`: wie bisher (302 sofort, Cookie `_gv` auf der 302-Antwort).
- `beacon`: Antwort ist eine minimale HTML-Zwischenseite (neutrales Design wie die GPS-Seite, Text „Weiterleitung…") mit `<script src="/interstitial.js">` und `data-target`/`data-token` auf einem Element; das Script sammelt das Client-Objekt, sendet `POST /api/hits/<token>/client` (keepalive), dann `location.replace(target)`; Timeout 300 ms → Weiterleitung auch ohne Antwort. `<noscript><meta http-equiv="refresh" content="0;url=…"></noscript>`. Kein Inline-JS (CSP).
- `gps`: bestehende Consent-Seite, zusätzlich Client-Objekt wie `beacon`; Buttons „Standort teilen" / „Ohne Standort weiter" wie bisher. Die Position geht an `POST /api/hits/:token/gps` (ersetzt `/api/clicks/:token/gps`).

`POST /api/hits/:token/client` und `POST /api/beacon/:token/engagement` akzeptieren nur Treffer, die jünger als 1 Stunde sind, und überschreiben `client`/`engagement` vollständig.

## 4. Empfänger & Personalisierung

- Empfänger gibt es nur in Mailings. Jeder Empfänger hat `token` (12 Zeichen).
- Jede öffentliche Träger-Route liest `?r=<token>`; die Snippet-Erzeugung (§5) hängt `r` an alle Träger-URLs eines Empfängers an.
- Ansicht `#/mailing/:id/recipient/:rid`: Zeitleiste aller Treffer (Zeit, Träger, Event, Ort, Gerät, Mail-Client, Bot-Flag), Kennzahlen (geöffnet ja/nein, erste/letzte Öffnung, Klicks). **Weiterleitungs-Hinweis**: mindestens zwei Nicht-Bot-Treffer desselben Empfängers mit unterschiedlichem `country` oder unterschiedlichem `(os, browser)` → Badge „vermutlich weitergeleitet".
- Mailing-Übersicht: Tabelle aller Empfänger mit Status (nicht geöffnet / geöffnet / geklickt), sortier- und filterbar, CSV-Export.

## 5. Mailings (Snippet-Modus)

- Anlegen: Name, Betreff, HTML-Vorlage (Textarea, mit Vorschau), Empfänger per CSV-Einfügen (`email;name;feld1;feld2…`, erste Zeile Kopfzeile; Trennzeichen `;` oder `,` automatisch erkannt; ungültige E-Mails werden mit Zeilennummer abgewiesen), Kampagne, Kunde.
- Beim Anlegen wird automatisch ein Pixel `Mailing: <Name>` erzeugt und mit dem Mailing verknüpft.
- Platzhalter in `body_html`: `{{name}}`, `{{email}}`, `{{feld}}` (aus `fields`), `{{pixel}}` → `<img src="https://go.emha.app/px/<pixeltoken>.png?r=<r>" width="1" height="1" alt="">`, `{{link:<code>}}` → `https://go.emha.app/<code>?r=<r>`, `{{image:<token>}}` → `https://go.emha.app/i/<token>.<ext>?r=<r>`, `{{file:<token>}}` → `https://go.emha.app/f/<token>/<filename>?r=<r>`. Unbekannte Platzhalter bleiben stehen und werden in der Vorschau rot markiert. Alle Werte HTML-escaped.
- Ausgabe: pro Empfänger „HTML kopieren"; „Alle herunterladen" liefert ein ZIP mit `<nr>-<email>.html` plus `empfaenger.csv` (email, name, token, alle Träger-URLs). ZIP über das bereits im Stack genutzte `archiver` (wie doku).
- SMTP-Vorbereitung: `status` (`draft` \| `sent` \| `failed`), `sent_at`, `send_error`, `from_address` existieren und werden angezeigt (Snippet-Modus setzt sie nicht). Kein `nodemailer` in dieser Runde.

## 6. Auswertung / UI

Navigation (Tabs im Header der SPA, `tablist.js` aus shared wie bei anderen Apps): **Übersicht · Links · Pixel · Bilder · Dateien · Websites · Mailings · Kampagnen · Live**.

- **Übersicht** `#/`: Zeitraum-Picker (7 / 30 / 90 Tage / alles / von–bis, Standard 30), Kennzahlen (Treffer, Unique Besucher, Conversions, gefilterte Bots), Verlauf (Inline-SVG-Linie, Tag oder Stunde je nach Zeitraum), Top-Träger, Länder, Städte, Referrer-Hosts, Browser, OS, Gerätetyp, Mail-Clients, Wochentag×Stunde-Heatmap (in Zeitzone Europe/Berlin), Kundenfilter.
- **Live** `#/live`: letzte 100 Treffer, Polling alle 5 s, Zeile → Treffer-Detail.
- **Träger-Listen** (Links/Pixel/Bilder/Dateien/Websites/Mailings): Suchfeld (Code/Name/Titel/Ziel), Filter (Kampagne, Kunde, Ersteller, Archiv ja/nein), Sortierung (neueste, meiste Treffer, Name), Aktionen Archivieren/Wiederherstellen/Löschen; Anlegen im selben Muster wie heute.
- **Träger-Detail**: Kopf mit URL/Snippet/QR (Links: QR-PNG wie bisher), gleiche Widgets wie Übersicht, aber auf den Träger begrenzt, plus **Treffer-Tabelle** (paginiert 50/Seite, Spalten Zeit·Event·Ort·IP·Provider·Gerät·Browser·Mail-Client·Referrer·Empfänger·Bot; Zeile aufklappbar mit allen Feldern inkl. `client`/`engagement` als Key-Value-Liste), Schalter „Scanner/Bots einblenden", **CSV-Export** aller Treffer des Trägers im gewählten Zeitraum. Bearbeiten deckt alle Felder ab (Links: auch `short_code`, UTM, Kampagne, Kunde, `capture_mode`).
- **Treffer-Detail** `#/hit/:id` und **Besucher** `#/visitor/:id` (alle Treffer eines Besuchers trägerübergreifend, chronologisch).
- **Einstellungen** `#/settings`: Roh-IP-Löschung nach N Tagen (aus/30/90/365; setzt `ip`, `lat`, `lng` auf NULL, behält Land/Stadt/ASN), Datenschutztext für `/datenschutz`. Persistiert in Tabelle `settings (key, value)`.
- Kundenpicker: `GET /api/customers` in go ruft `http://doku:3000/api/internal/customers` (neu in doku, Header `X-Internal-Auth: <DOKU_INTERNAL_SECRET>`, liefert `[{id,name}]`) auf; go bekommt `DOKU_INTERNAL_SECRET` per Env. Fällt doku aus → Feld wird Freitext.
- Diagramme: Inline-SVG/CSS ohne Bibliothek; Farben aus `tokens.css`.

## 7. Routing, Sicherheit, Datenschutz

- **Caddy** `go.emha.app`: `@public_exact` wird zu `@public path /t.js /pixel.js /gps-redirect.js /interstitial.js /api/beacon /api/beacon/* /api/conversions /api/hits/*/client /px/* /i/* /f/* /datenschutz /healthz`. `/api/clicks/*/gps` wird durch `/api/hits/*/gps` ersetzt. Nach dem Edit `docker compose restart caddy` und mit `docker exec stack-caddy-1 grep` verifizieren (Bind-Mount-Inode).
- **Reservierte Codes**: + `i`, `f`, `px`, `t.js`, `interstitial.js`, `datenschutz`, `settings`.
- **Öffentliche POSTs** (`/api/beacon*`, `/api/hits/*/*`, `/api/conversions`): Rate-Limit 60/min pro IP (In-Memory, wie das Assistant-Limit), `express.json({limit:'16kb'})`, Whitelist-Validierung des Client-Objekts (nur bekannte Schlüssel; Strings ≤ 200 Zeichen, Zahlen in plausiblen Bereichen, Arrays ≤ 10 Einträge), alles andere wird verworfen — nie ungeprüft in JSONB.
- **Uploads** (`POST /api/images`, `POST /api/files`, `express.raw`, Dateiname/Name aus Headern/Query): Bilder nur `image/png|jpeg|gif|webp` (Magic-Bytes geprüft, kein SVG), ≤ 5 MB; Dateien ≤ 100 MB, jeder MIME, aber Auslieferung immer `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, MIME aus Whitelist sonst `application/octet-stream`. Gesamtquote 2 GB (Summe `size_bytes`, atomar geprüft wie doku's Anhang-Quote). Speicherort Volume `go_uploads` → `/data/uploads/{images,files}/<token>.<ext>`; **Volume wird in das tägliche Backup-Skript aufgenommen**.
- **Auslieferung**: `/px/:token.png` unverändert (immer identisches PNG, immer 200); `/i/:token.:ext` liefert das Bild mit `Cache-Control: no-store, private` (bei unbekanntem Token ein 1×1-PNG, kein 404); `/f/:token/:filename` streamt die Datei (unbekannt → 404-Seite).
- **Zugriff** unverändert: Authentik-Gruppe `tool-go` + Superuser-Bypass; Admin-Routen weiterhin hinter `X-Internal-Auth`.
- **Datenschutz**: Roh-IP-Aufbewahrung standardmäßig unbegrenzt (Nutzerentscheidung), täglicher Job wendet die Einstellung aus §6 an; `/datenschutz` zeigt den hinterlegten Text (Standard: Platzhalter-Hinweis, dass der Text noch zu ergänzen ist). Kommentare im Code, die das alte „keine Roh-IP"-Prinzip beschreiben, werden angepasst.
- **Kompatibilität**: `/pixel.js`, `/px/*`, `/api/conversions`, GPS-Seite und bestehende Kurzlinks funktionieren unverändert weiter.

## 8. Migration & Verifikation

- Vorab `pg_dump` der `go`-DB nach `/opt/stack/backups/go-pre-v2-<datum>.sql`.
- `schema.sql` bleibt idempotent: neue Tabellen `CREATE IF NOT EXISTS`; Migrationsblock in `initDb()` läuft nur, wenn `clicks` noch existiert: in einer Transaktion `clicks` → `hits` (`carrier_type='link'`, `event='click'`, `token` übernehmen, `is_bot` per Bot-Erkennung auf dem gespeicherten UA nachberechnet) und `pixel_opens` → `hits` (`carrier_type='pixel'`, `event='open'`), `conversions` von `click_id` auf `hit_id` umhängen, Zeilenzahlen vergleichen (Abbruch bei Abweichung), dann `DROP TABLE clicks, pixel_opens`; `links.gps_enabled` → `capture_mode`, Spalte danach entfernen.
- Container-Testskript (`test-script.js`, bestehendes Muster, nutzt Container-Env): pro Träger ein Treffer mit korrekter Anreicherung (IP, Geo, ASN, UA-Versionen, Sprache, Referrer-Host); Bot-UA → `is_bot`; Gmail-Proxy-UA → `email_client='Gmail'`, `proxied`; `_gv`-Cookie wird gesetzt und beim zweiten Treffer wiedererkannt; `?r=` löst Empfänger auf; Beacon-Pageview + Engagement-Nachtrag; Client-Objekt mit unbekannten Schlüsseln wird bereinigt; Upload Bild (gültig/SVG abgelehnt/zu groß) + Auslieferung; Datei-Upload + Attachment-Header; Mailing-Rendering aller Platzhalter + ZIP; Übersichts-API mit/ohne `bots=1`; Migrationszahlen.
- Danach End-to-End durch Caddy im echten Browser (Login, jede Ansicht, Snippet auf einer Testseite, Kurzlink in allen drei `capture_mode`s), `npm audit` = 0, Testdaten über die API gelöscht.
- Memory-Regeln beachten: `npm ci` mit Lockfile, kein Inline-Script, Caddy-Restart, UTF-8, Assistant-Widget bleibt.

## 9. Nicht in dieser Runde

SMTP-Versand (Runde 2), Geräte-/Geo-Routing, Fallback-URL/Klick-Limit, passwortgeschützte Links, A/B-Split, Social-Vorschau (OG), Benachrichtigungen/Digest, zweite Domain, Zusammenführen von Besuchern über Domänen hinweg (außer über `_gk`).

## Bekannte Grenzen

- Gmail-Proxy und Apple Mail Privacy Protection verschleiern IP/Gerät bei Pixel-Öffnungen und lösen Öffnungen teils vorab aus → als `proxied` sichtbar, nicht herausgerechnet.
- Safari (ITP) löscht Cookies von Weiterleitungs-Domains schneller → Wiederkehrer-Erkennung dort schwächer.
- ASN-Typ (Hosting/VPN) und SafeLinks-Verdacht sind Heuristiken und werden als solche beschriftet.
