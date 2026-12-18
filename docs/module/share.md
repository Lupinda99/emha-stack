# share — Dateien sicher senden und empfangen

## Zweck

share ersetzt große E-Mail-Anhänge in beide Richtungen: Mitarbeiter legen Dateien ab und schicken
dem Kunden einen Link (**Freigabe**), oder sie schicken einen Link, über den der Kunde Dateien
hochlädt (**Datei-Anfrage**). Beide Links funktionieren ohne Konto beim Empfänger, laufen
automatisch ab und lassen sich jederzeit sperren.

## Für wen

Mitglieder der Authentik-Gruppe `tool-share` (Superuser immer) legen Freigaben und Anfragen an und
verwalten sie. Empfänger brauchen kein Konto. Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `share.anlegen` (anlegen, eigene ändern),
`share.alle-sehen` (sonst nur eigene in Liste und Speicher-Aufschlüsselung), `share.loeschen` (eigene)
— ohne Rolle erlaubt — und `share.fremde-verwalten` (Freigaben anderer ändern/löschen, vorher nur
`admins`; ohne Rolle aus).

## Erste Schritte

1. **Neue Freigabe**: Dateien hineinziehen (auch sehr große; das Hochladen läuft in Teilstücken und
   setzt nach Abbruch fort), Titel, Gültigkeit (1 Stunde, 24 Stunden, 7 oder 30 Tage), optional
   Passwort, Download-Obergrenze oder „nach dem ersten Download löschen".
2. Link kopieren oder QR-Code zeigen und an den Kunden schicken.
3. **Neue Datei-Anfrage**: Titel und Hinweistext für den Kunden, Gültigkeit, optional Passwort.
   Der Kunde lädt über den Link hoch; eingegangene Dateien erscheinen in „Heute" und im Posteingang
   des Erstellers (mit „Bei Upload benachrichtigen" zusätzlich per E-Mail).
4. In der Liste: Status, Downloads, eingegangene Dateien; verlängern, sperren, löschen oder
   endgültig entfernen.

## Funktionen

- Freigabe mit Vorschau für gängige Bild- und PDF-Dateien, Einzeldownload oder alles als ZIP.
- Passwortschutz mit Sperre nach zu vielen Fehlversuchen (der Link gilt danach als ungültig).
- Download-Obergrenze, Einmal-Links, Sperren ohne Löschen, Verlängern.
- Eigenes Branding je Freigabe (Logo) auf der Empfängerseite.
- Datei-Anfragen mit Fortschrittsanzeige beim Kunden; auch eine einfache Variante ohne JavaScript.
- Benachrichtigung des Erstellers über den zentralen Mail-Konnektor (Einstellungen) oder ein
  eigenes SMTP (`SHARE_SMTP_*`).
- Abgelaufene Freigaben werden regelmäßig entfernt; nach 30 Tagen auch ihr Listeneintrag.
- **Dateien intern herunterladen** (Härtung Welle 2): jede Datei, auch vom Kunden eingegangene,
  hat in der Liste einen Download-Knopf (`GET /api/shares/<id>/files/<fileId>`). Sichtbar wie die
  Liste (eigene, sonst `share.alle-sehen`/`share.fremde-verwalten`), immer als Anhang mit
  `application/octet-stream`, `nosniff` und CSP-`sandbox`; zählt nicht gegen das
  Download-Limit des Kunden-Links und markiert die Datei als gesehen.
- **Protokoll je Freigabe** (Härtung Welle 2): Downloads (einzeln/ZIP, vor dem Start abgebrochene),
  Eingänge, interne Downloads/Uploads, falsche Passwörter und die Sperre danach — mit Zeit,
  Dateiname, IP gekürzt auf /24 (IPv6 /48) und nur der Browserfamilie. Höchstens 200 Einträge je
  Freigabe (Feld `events` im Index, additiv), eingeklappt unter „Protokoll" in der Detailzeile.
  Nur in der Mitarbeiter-API, nie auf `/d`/`/u`.
- **Operations Console (Re-Audit S4)**: `GET /api/internal/attention` meldet ungesehene
  Kunden-Uploads als `kind: "eingang"` (fällig 4 Stunden nach dem ersten ungesehenen Upload) und
  Datei-Anfragen, die binnen 24 Stunden ablaufen und noch leer sind, als `kind: "frist"`;
  `GET /api/internal/search` findet Freigaben über Titel, Dateinamen, Kunde und Ticketnummer.
  Beide mit derselben Sichtbarkeit wie die Liste (`share.alle-sehen`, sonst nur eigene) und nur mit
  `CUSTOMERS_INTERNAL_SECRET`. Jeder Kunden-Upload schickt ausserdem das Ereignis
  `share.upload.received` an settings (Werkseinstellung: nur Posteingang); mit „Bei Upload
  benachrichtigen" bleibt es bei `share.activity` (Mail + Posteingang). `?share=<id>` in der
  Adresse zeigt genau diese eine Freigabe (Sprungziel aus Heute, Posteingang und Palette).
- **Zuordnung zu Kunde/Ticket (Ausbau-Runde 2026-09-24 "Rückverweise")**: eine Freigabe lässt sich
  beim Anlegen (oder später per PATCH) optional einem Kunden zuordnen (Vorschlagsfeld aus dem
  Kundenstamm, Freitext bleibt möglich — nur bei exaktem Treffer wird die central_id mitgeschickt)
  und/oder einem Ticket (Ticketnummer, optional dessen URL). tickets' Ticketakte zeigt "Freigaben
  zu diesem Ticket" und "Datei sicher teilen" (öffnet share mit vorbelegtem Kunden/Ticket über
  `?prefillCustomer=…&prefillCustomerName=…&prefillTicketNumber=…&prefillTicketUrl=…`); die
  Kundenakte (customers) zeigt die Zahl aktiver Freigaben. `?customer=<centralId>`/`?ticket=<Nr>`
  in der Adresse filtern share's eigene Liste (Deep-Link aus beiden Apps). Die Zuordnung ist reiner
  Text + optionale central_id (kein eigener Datensatztyp) und taucht **nirgends** auf den
  öffentlichen `/d`/`/u`-Pfaden auf — deren Antworten bauen ihre eigenen, festen Feldlisten
  (`renderEntry` in server.js), die Zuordnungsfelder werden dort nie gelesen (per Integrationstest
  geprüft, `test/integration.js`). Dieser Integrationstest läuft bewusst nur von Hand
  (`docker exec stack-share-1 node test/integration.js`), nicht in der CI: er braucht den laufenden
  Server samt `/data/shares`, beide Geheimnisse und den Kundenstamm und legt echte Freigaben
  (`__itest__`) an; die CI führt je App nur die Unit-Tests in einem Wegwerf-Container aus.

## Öffentliche Pfade und was sie preisgeben

- `/d/<token>` (+ `/files/…`, `/preview/…`, `/zip`, `/logo`, `/qr.png`, `/unlock`): genau die eine
  Freigabe, nur lesend. Keine Liste, kein Aufzählen anderer Freigaben.
- `/u/<token>` (+ Hochlade-Pfade): genau die eine Anfrage, nur Hinzufügen von Dateien — kein
  Lesen, Auflisten oder Löschen.

Tokens sind 192 Bit zufällig. Öffentliche Aufrufe sind je IP begrenzt (außer den
Teilstück-Uploads, damit große Dateien nicht abbrechen). Als Proxy vertraut share nur localhost und
privaten Adressen (Caddy im Docker-Netz, `trust proxy "loopback, uniquelocal"`): ein vom Client
mitgeschicktes `X-Forwarded-For` verschafft keinen neuen Rate-Limit-Topf.

Härtung Welle 2 (2026-09-26):
- Teilstück- und Abschluss-Aufrufe einer Anfrage prüfen bei jedem Aufruf, ob die Anfrage noch
  offen ist (nicht gesperrt, abgelaufen, gelöscht oder nach Passwort-Fehlversuchen gesperrt) —
  sonst 410 und die Teildatei wird verworfen.
- Kontingente zählen offene Sitzungen mit: `maxFiles`/`maxTotalSize` einer Anfrage und der
  Gesamtspeicher rechnen laufende Uploads mit ihrer angekündigten Größe; beim Abschluss wird auf dem
  frischen Index noch einmal geprüft. Sitzungen ohne Fortschritt verfallen nach 30 Minuten samt
  Reservierung; ein Anfrage-Link ohne eigenes `maxTotalSize` darf gleichzeitig höchstens ein
  Viertel des Gesamtspeichers (mindestens eine Maximaldatei) reservieren.
- Interner Download nach derselben Regel wie die Liste (`canViewShare`: eigene oder
  `share.alle-sehen`; „fremde verwalten" allein reicht nicht).
- Vorschau (`/d/<token>/preview/…`) nur, wenn die Kopfbytes den Typ bestätigen (PNG/JPEG/GIF/WebP,
  `%PDF-`); Text immer als `text/plain`. Bilder und Text mit CSP-`sandbox`.
- Ticket-URLs der Zuordnung nur mit `http(s)://`.
- Verwaiste Teildateien in `tmp/` werden beim Start und danach stündlich (älter als 24 Stunden)
  entfernt.

## Umgebungsvariablen

`INTERNAL_SECRET` (`SHARE_INTERNAL_SECRET`), `PUBLIC_BASE_URL`, `SETTINGS_INTERNAL_SECRET`/
`SETTINGS_URL` (zentraler Mail-Konnektor), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL` (Kundenstamm
— Vorschlagsfeld beim Zuordnen, Cockpit-Kachel, seit Ausbau-Runde 2026-09-24 "Rückverweise"),
optional `SHARE_SMTP_HOST`/`_PORT`/`_SECURE`/`_USER`/`_PASS`/`_FROM` (eigener Versand, hat
Vorrang), `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Volume `share_files` (Dateien und Index). Im stackweiten Backup. Dateien abgelaufener oder
gelöschter Freigaben werden physisch entfernt, nicht nur markiert.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt je Demo-Kunde eine Freigabe und eine
Datei-Anfrage mit Platzhalterdateien an; idempotent über den Titel.

## Grenzen / nicht enthalten

- Keine Virenprüfung hochgeladener Dateien — eingegangene Dateien vor dem Öffnen prüfen.
- Keine Ende-zu-Ende-Verschlüsselung: der Server kann Dateien lesen (für Passwörter und Geheimnisse
  → pass).
- Die Zuordnung zu Kunde/Ticket ist optional und reiner Verweis (central_id + Name bzw.
  Ticketnummer), kein eigener Datensatz im Kundenstamm; eine Freigabe ohne Zuordnung bleibt gültig.
