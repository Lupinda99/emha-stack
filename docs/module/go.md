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

Zugang über die Authentik-Gruppe `tool-go` (Superuser immer). Innerhalb von go gibt es keine
feinere Rechtestufe.

## Erste Schritte

1. **Kampagne** anlegen (Reiter „Kampagnen" → „+ Neue Kampagne") — optional, aber sinnvoll, sobald
   mehrere Träger zu einer Aktion gehören.
2. **Link** anlegen (Reiter „Links" → „+ Neu"): Ziel-URL, optional Titel, UTM-Parameter, Kampagne,
   Kunde, Ablaufdatum und Erfassungsmodus. Der Kurzlink lautet `https://go.<domain>/<code>`; der
   QR-Code steht in der Detailansicht zum Herunterladen bereit.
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
- Listen mit Suche, Sortierung (Neueste, Meiste Treffer, Name), Archiv und dem Schalter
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
- CSV-Export der Treffer.

## Öffentliche Pfade und was sie preisgeben

Ohne Anmeldung erreichbar, weil Empfänger keinen Zugang haben:
`/<code>` (Kurzlink → Weiterleitung), `/px/<token>.png` (Pixel), `/i/<token>.<ext>` (Bild),
`/f/<token>/<name>` (Datei), `/t.js`, `/pixel.js`, `/interstitial.js`, `/gps-redirect.js`,
`POST /api/beacon`, `/api/hits/<token>/client|gps`, `/api/conversions`, `/datenschutz`.
Sie liefern nur das angefragte Objekt bzw. nehmen einen Treffer an — keine Liste, keine Auswertung.
Träger von Kunden im Papierkorb antworten mit 404 und erfassen nichts.

`/api/internal/*` (nur mit `CUSTOMERS_INTERNAL_SECRET`): Kunden-Cockpit-Zähler, Console-Suche,
Hinweise (fehlgeschlagene Mailings, abgelaufene Links).

## Umgebungsvariablen

`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, `INTERNAL_SECRET` (Caddy↔App, `GO_INTERNAL_SECRET`),
`BASE_URL` (öffentliche Adresse für Snippets), `UPLOAD_ROOT` (Bilder/Dateien),
`CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL` (Kundenstamm), `DOMAIN`/`BRAND_NAME` (Whitelabel).

## Datenhaltung und Backup

Postgres-Datenbank `go` (Träger, `hits`, Besucher, Mailings) und Volume `go_uploads` (hochgeladene
Bilder und Dateien) — beides im stackweiten Backup. Gespeichert werden bewusst auch die rohe
IP-Adresse und ein Besucher-Cookie `_gv` (400 Tage); das muss in der Datenschutzerklärung des
Absenders stehen. Die Seite `/datenschutz` von go lässt sich in den Einstellungen anpassen.

## Demo-Daten

`node seed-demo.js` (im Container, `--dry-run`, `--help`) legt drei Kampagnen mit Links, Pixeln und
Treffern für die drei fiktiven Demo-Kunden an; idempotent.

## Grenzen / nicht enthalten

- Kein Mailversand aus go: Mailings werden als HTML kopiert oder als ZIP exportiert und im eigenen
  Mailprogramm verschickt.
- Gmail-Bildproxy und Apple Mail Privacy Protection verbergen bei Pixel-Öffnungen echte IP und
  Gerät (als „proxied" gekennzeichnet); Safari begrenzt die Wiedererkennung von Besuchern.
- Keine Geräte-/Geo-Weiterleitung, kein A/B-Test, keine passwortgeschützten Links.
