# go — Tracking für Links, Pixel, Bilder, Dateien, Websites und Mailings

## Zweck

go misst, ob und wie etwas ankommt, das das Systemhaus nach außen schickt: Kurzlinks, Tracking-Pixel
in E-Mails, eingebettete Bilder, Download-Dateien, Website-Besuche und personalisierte Mailings.
Jedes Ereignis landet als „Treffer" in einer gemeinsamen Tabelle und wird angereichert (Land/Stadt,
Netzbetreiber/ASN, Browser/Gerät, Mailprogramm, Bot-Erkennung). Kampagnen fassen mehrere Träger einer
Aktion zusammen und werten sie gemeinsam aus.

## Für wen

- **Vertrieb/Marketing und Technik**: Links und Pixel anlegen, Mailings vorbereiten, auswerten.
- **Administratoren**: Einstellungen (Datenschutzseite, Aufbewahrung), Betrieb und Backup.

Zugang über die Authentik-Gruppe `tool-go` (Superuser immer). Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `go.links` (Links,
Pixel, Seiten, Bilder, Dateien, Mailings, Kampagnen; ohne Rolle erlaubt), `go.statistiken`
(Übersicht, Aufrufe, Live, CSV, Mailing-Empfänger mit Öffnungen/Klicks; ohne Rolle erlaubt), `go.einstellungen` (ohne Rolle aus).

## Erste Schritte

1. **Kampagne** anlegen (Reiter „Kampagnen" → „+ Neue Kampagne") — optional, aber sinnvoll, sobald
   mehrere Träger zu einer Aktion gehören.
2. **Link** anlegen (Reiter „Links" → „+ Neu"): Ziel-URL, optional Titel, UTM-Parameter, Kampagne,
   Kunde, Ablaufdatum und Erfassungsmodus, dazu die aufklappbaren Zusatzfelder Klick-Limit,
   Passwortschutz, Vorschau (OG-Tags), Geräte-/Land-Weiterleitung und Wochenbericht (siehe
   „Erweiterte Link-Einstellungen"). Der Kurzlink lautet `https://go.<domain>/<code>`; der QR-Code
   steht in der Detailansicht zum Herunterladen bereit.
3. **Pixel, Bilder, Dateien, Websites** über „Mehr" → „Weitere Träger". Die Detailansicht zeigt das
   fertige Einbau-Snippet zum Kopieren.
4. **Mailing** (Reiter „Mailings" → „+ Neues Mailing"): Betreff und HTML mit Platzhaltern
   (`{{name}}`, `{{link:code}}`, `{{image:token}}`, `{{pixel}}` …), Empfänger als CSV einfügen,
   Vorschau je Empfänger prüfen, dann fertiges HTML kopieren oder alle Mails als ZIP herunterladen.
5. **Auswerten**: „Übersicht" (Zeitraum wählbar), Detail je Träger mit Verlauf und Trefferliste,
   „Live" für die letzten Minuten, Klick auf einen Treffer bzw. Besucher für alle Einzelheiten.

## Funktionen

- Aufbau nach UI-Playbook: fünf Reiter (Übersicht, Links, Kampagnen, Mailings, Live), Pixel,
  Bilder, Dateien, Websites und Einstellungen im Mehr-Menü.
- Listen seitenweise (100 je Abruf, „Weitere laden"; API `limit`/`offset`, Antwort mit `total`)
  mit Suche, Sortierung (Neueste, Meiste Treffer, Name), Archiv und dem Schalter
  „Inaktive Kunden" — Träger von Kunden mit Status „inaktiv" im Kundenstamm sind sonst
  ausgeblendet, Kunden im Papierkorb immer. Der Kundenname in der Zeile ist der aktuelle aus dem
  Kundenstamm (auch nach Umbenennen oder Zusammenführen).
- Anreicherung lokal: ASN aus einer mitgelieferten Tabelle, Geo aus `geoip-lite`, Browser/Gerät
  aus `ua-parser-js` — keine IP-Adresse verlässt den Server.
- Bot- und Scanner-Erkennung (Teams/Slack/WhatsApp-Vorschau, SafeLinks, Mailfilter, Heuristik);
  Bots werden gespeichert, aber standardmäßig ausgeblendet („Bots einblenden").
- Website-Snippet `/t.js` mit Verweildauer/Scrolltiefe; Beacon-Modus und GPS-Zwischenseite für
  Links (nur mit Einwilligung des Besuchers).
- Mailings: Platzhalter, Empfängerliste mit Status je Person, Hinweis „vermutlich weitergeleitet"
  (mehrere Nicht-Bot-Treffer mit unterschiedlichem Land/System/Browser), ZIP-Export.
- CSV-Export der Treffer. Zellen, die mit `=`, `+`, `-`, `@`, Tab oder CR beginnen, bekommen ein
  führendes Hochkomma (Schutz vor Formel-Injektion aus Referrer, Stadt, Bot-Grund); reine Zahlen
  bleiben unverändert.
- **Berichte** (Tiefe-Paket lookup-go-tiefe, G-5): `#/report?campaign=<id>` bzw.
  `#/report?customer=<zentrale Kennung>` (Knopf „Bericht“ in der Kampagne, „Kundenbericht“ in der
  nach Kunde gefilterten Kampagnenliste). Zeitraum wie überall, Treffer nach Ereignis (Klicks,
  Öffnungen, Bildaufrufe, Downloads, Seitenaufrufe), eindeutige Besucher, Conversions, je Träger,
  Gerät/Land/Betriebssystem/Browser, Verlauf je Tag; Bots nur mit „Bots einblenden“. Der
  Kundenbericht umfasst die Träger des Kunden UND die Träger seiner Kampagnen. API
  `GET /api/reports` und `GET /api/reports.csv` (Recht `go.statistiken`, CSV mit Formel-Schutz).
  PDF über „Drucken / PDF“ (Druckdialog) mit Logo des IT-Betriebs und des Kunden
  (`shared/print-brand.js`, Logos über `/api/branding/*` aus `lib/stack-branding.js`).
- **Link-Gesundheit** (G-6, `lib/link-health.js`): täglicher Lauf (erster 15 min nach dem Start)
  über alle aktiven Links (nicht archiviert, nicht abgelaufen, höchstens 500 je Lauf, nacheinander):
  HEAD auf die Ziel-URL, bei 405/501 GET; Weiterleitungen folgt go selbst (höchstens 5). Jede
  Station wird vorher aufgelöst und nie angefragt, wenn sie ins interne Netz zeigt („übersprungen“);
  zusätzlich löst der Socket beim Verbindungsaufbau selbst über ein geprüftes `lookup` auf
  (http/https-Modul, kein fetch), sodass DNS-Rebinding zwischen Vorprüfung und Verbindung keine
  interne Adresse erreicht. Gesperrt: privat, Loopback, Link-local, CGNAT, 198.18.0.0/15,
  192.0.0.0/24, Multicast, ULA, NAT64 64:ff9b::/96, 6to4 2002::/16, Teredo, IPv4-gemappte und
  -kompatible IPv6. „Jetzt prüfen“ ist auf 10 Anfragen je Minute und Adresse gedrosselt. Statuswort `ok` / `eingeschränkt` (401/403/429) /
  `kaputt` (404/410/5xx, TLS, DNS, Zeitüberschreitung) / `übersprungen` in `links.health_*`; „Jetzt
  prüfen“ am Link (`POST /api/links/:id/health-check`). Ab der zweiten kaputten Prüfung in Folge
  erscheint der Link in der Attention Queue und unter „Heute“ (`kind: alarm`, `since` = erste
  kaputte Prüfung). Eine neue Ziel-URL setzt den Befund zurück.
- Löschen eines Trägers entfernt seine Treffer mit (die Rückfrage sagt das), erst danach die
  hochgeladene Datei. Kunde bei Anlage/Änderung gegen den Kundenstamm geprüft; Träger von Kunden im
  Papierkorb lassen sich weder ändern noch archivieren oder löschen (404).

## Erweiterte Link-Einstellungen (Ausbau 2026-09-24)

Alle fünf Felder sind optional und stehen im Link-Editor (aufklappbare Abschnitte), leer bzw.
abgeschaltet ändert nichts am bisherigen Verhalten:

- **Passwortschutz**: Aufruf zeigt eine eigene, gestaltete Passwortseite statt der Weiterleitung.
  Das Passwort wird nie im Klartext gespeichert (`crypto.scrypt`, Feld `password_hash`), im Editor
  ist das Feld maskiert mit Auge-Aufdecken und Kopieren-Knopf; beim Bearbeiten zeigt ein leeres
  Feld „gespeichert — leer lassen = unverändert", eine eigene Kennzeichnung entfernt den Schutz
  wieder. Fehlversuche sind je (IP, Link) gedrosselt (5 pro 10 Minuten, unabhängig vom
  scrypt-Rechenaufwand selbst). Ein Entsperr-Cookie (an den Code gebunden, 24 h) erspart erneutes
  Eingeben; es ist ein HMAC über Link-Id und Passwort-Hash mit `INTERNAL_SECRET` als Schlüssel,
  ändert sich das Passwort, entwertet das automatisch alte Cookies.
- **Klick-Limit** und **Ablaufdatum**: nach Erreichen zeigt der Link eine freundliche
  „Link abgelaufen"-Seite (HTTP 410) statt der Weiterleitung. Gezählt werden nur echte (Nicht-Bot-)
  Klicks, damit ein Mail-Scanner das Kontingent nicht vorzeitig aufbraucht; ohne gesetztes Limit
  entfällt die zusätzliche Datenbankabfrage.
- **Vorschau/OG-Tags**: optionaler Vorschautitel, Beschreibung und Bild-URL (nur `https`,
  geprüft). Nur Anfragen, die die vorhandene Bot-/Scanner-Erkennung (`lib/ua.js#detectBot`,
  Teams/Slack/WhatsApp-Vorschau, Mail-Scanner, Crawler) als Bot einstuft, bekommen eine HTML-Seite
  mit `og:title`/`og:description`/`og:image` statt der Weiterleitung; normale Besucher werden
  weiterhin sofort per 302 weitergeleitet.
- **Weiterleitung nach Gerät/Land**: Regeln mit Gerät (mobile/desktop/ios/android) und/oder
  ISO-Ländercode (aus `geoip-lite`, derselben Quelle wie die übrige Geo-Anreicherung), je Regel
  eine eigene Ziel-URL (nur `http`/`https`, wie die Haupt-Ziel-URL geprüft). Die erste passende
  Regel gewinnt, sonst gilt die normale Ziel-URL. Ohne Regeln entfällt die zusätzliche
  UA-/Geo-Auswertung für die Weiterleitung.
- **Wochenbericht**: je Link zuschaltbar (Schalter „Wöchentlicher Bericht per Mail"). Montags
  06:00–07:59 Europe/Berlin sammelt `lib/link-digest.js` alle so markierten Links in EINER Mail
  (Klicks der letzten 7 Tage, Top-3-Länder/-Geräte je Link) an die Authentik-Gruppe `tool-go`,
  über den internen Mail-Konnektor von `settings` (`lib/stack-mail.js#notify`, Sekret
  `SETTINGS_INTERNAL_SECRET` — dasselbe wie bei tickets/status/share/doku, kein eigenes
  Geheimnis). Ohne dieses Secret in der Umgebung bleibt der Versand ein stiller No-Op.

## „Treffer ganz löschen“ bewahrt Conversions (Feinschliff A, G-9)

`conversions.hit_id` hängt per `ON DELETE CASCADE` am Treffer. Die Einstellung „Treffer ganz
löschen“ (`hit_delete_days`) löscht deshalb nur Treffer **ohne** Conversion; Treffer mit Conversion
werden anonymisiert (dieselben Rohdaten wie bei „Personenbezogene Rohdaten leeren“, zusätzlich
`visitor_id`, `recipient_id` und `token` = NULL, unabhängig von `ip_retention_days`). Träger, Zeitpunkt und grobe Merkmale bleiben, damit Statistik und Berichte
alte Conversions weiter zählen (`lib/retention.js`, Ergebnisfeld `anonymizedHits`). Kein
Schemawechsel.

## Öffentliche Pfade und was sie preisgeben

Ohne Anmeldung erreichbar, weil Empfänger keinen Zugang haben:
`/<code>` (Kurzlink → Weiterleitung, ggf. Passwortseite/OG-Vorschau/„abgelaufen"),
`POST /<code>/unlock` (Passwort prüfen, gedrosselt), `/px/<token>.png` (Pixel),
`/i/<token>.<ext>` (Bild), `/f/<token>/<name>` (Datei), `/t.js`, `/pixel.js`, `/interstitial.js`,
`/gps-redirect.js`, `POST /api/beacon`, `/api/hits/<token>/client|gps`, `/api/conversions`,
`/datenschutz`.
Sie liefern nur das angefragte Objekt bzw. nehmen einen Treffer/ein Passwort entgegen — keine
Liste, keine Auswertung, nie der Passwort-Hash oder die Weiterleitungsregeln eines Links.
Träger von Kunden im Papierkorb antworten mit 404 und erfassen nichts.

`/api/internal/*` (nur mit `CUSTOMERS_INTERNAL_SECRET`): Kunden-Cockpit-Zähler, Console-Suche,
Hinweise (fehlgeschlagene Mailings, abgelaufene Links).

## Umgebungsvariablen

`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, `INTERNAL_SECRET` (Caddy↔App, `GO_INTERNAL_SECRET`,
auch Schlüssel für das Passwort-Entsperr-Cookie), `BASE_URL` (öffentliche Adresse für Snippets),
`UPLOAD_ROOT` (Bilder/Dateien), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL` (Kundenstamm),
`DOMAIN`/`BRAND_NAME` (Whitelabel), `SETTINGS_INTERNAL_SECRET`/`SETTINGS_URL` (Wochenbericht über
den Mail-Konnektor von `settings`, Ausbau 2026-09-24).

## Datenhaltung und Backup

Schema-Ergänzungen sind additiv in `schema.sql` (`ADD COLUMN IF NOT EXISTS`); zuletzt
`links.health_status/health_code/health_detail/health_checked_at/health_fail_count/
health_broken_since` (Link-Gesundheit, 2026-09-26).

Postgres-Datenbank `go` (Träger, `hits`, Besucher, Mailings) und Volume `go_uploads` (hochgeladene
Bilder und Dateien) — beides im stackweiten Backup. Gespeichert werden bewusst auch die rohe
IP-Adresse und ein Besucher-Cookie `_gv` (400 Tage); das muss in der Datenschutzerklärung des
Absenders stehen. Die Seite `/datenschutz` von go lässt sich in den Einstellungen anpassen.

**Aufbewahrung** (Einstellungen; 30/90/365 Tage oder unbegrenzt; seit Re-Audit R3 G-R1 Vorgabe
**90 Tage** für neue Installationen — `schema.sql` setzt den Wert nur, wenn noch keiner steht): ein
täglicher Lauf (`lib/retention.js`) leert bei älteren Treffern die rohe IP, die IP-Koordinaten, die
GPS-Koordinaten, die Geräte-Merkmale des Browsers (`hits.client`), den User-Agent und den
Seitenverlauf (`hits.engagement`), kürzt `referrer`/`page_url` auf Adresse ohne Query/Fragment,
leert `first_ip`/`last_ip` der Besucher und löscht Besucher ohne Treffer. **Mailing-Empfänger**
werden nach der Frist pseudonymisiert (`email = 'entfernt-<id>@pseudonym.invalid'`, Name und Felder
leer, `mailing_recipients.pseudonymized_at`): Öffnungen/Klicks bleiben je Mailing zählbar, aber
nicht mehr je E-Mail-Adresse. Optional `hit_delete_days` (1/2/3 Jahre, Vorgabe nie): Treffer ganz
löschen. Land, Stadt, Provider, Browser und Betriebssystem bleiben. Bestand mit „unbegrenzt“ wird
nicht still umgeschaltet: solange niemand die Aufbewahrung bewusst gespeichert hat
(`ip_retention_confirmed`), zeigen die Einstellungen einen Hinweis mit „90 Tage übernehmen“. Einstellungen ändern darf nur, wer das Recht `go.einstellungen` hat (`PUT /api/settings` → 403
sonst, vorher fest `admins`); alle anderen sehen sie schreibgeschützt.

## Demo-Daten

`node seed-demo.js` (im Container, `--dry-run`, `--help`) legt drei Kampagnen mit Links, Pixeln und
Treffern für die drei fiktiven Demo-Kunden an; idempotent.

## Grenzen / nicht enthalten

- Kein Mailversand aus go: Mailings werden als HTML kopiert oder als ZIP exportiert und im eigenen
  Mailprogramm verschickt.
- Gmail-Bildproxy und Apple Mail Privacy Protection verbergen bei Pixel-Öffnungen echte IP und
  Gerät (als „proxied" gekennzeichnet); Safari begrenzt die Wiedererkennung von Besuchern.
- Kein A/B-Test (die Geräte-/Land-Weiterleitung wählt regelbasiert, nicht zufällig/gewichtet).
- Berichte werden nicht automatisch in doku am Kunden abgelegt (PDF entsteht im Browser).
  Link-Gesundheit prüft nur die Haupt-Ziel-URL, nicht die Ziele der Geräte-/Land-Regeln.
- Keine Massenbearbeitung von Trägern und kein CSV-Import (G-4 offen).
- Die Geo-Erkennung für Land-Regeln nutzt dieselbe lokale `geoip-lite`-Datenbank wie die übrige
  Auswertung — keine zusätzliche externe Abfrage, aber dieselben Genauigkeitsgrenzen (grob auf
  Länderebene, IPv6/CGNAT/VPN können abweichen).
