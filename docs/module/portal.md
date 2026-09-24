# portal — Kundenportal

Status: **Schritt 1+2 (Datenbasis, Anmeldung, Ticketliste/-detail nur lesend)**, live seit
2026-09-24. Schritt 3 (neues Ticket anlegen, antworten, Anhänge hochladen) ist noch nicht gebaut —
das Portal kann bislang nur zeigen, nicht schreiben. Konzept:
`docs/superpowers/specs/2026-09-24-kundenportal-design.md`.

## Zweck

Ansprechpartner der betreuten Firmen sehen im Portal **ihre** Tickets — angemeldet per Magic-Link
je Kontakt aus dem zentralen Kundenstamm (customers), ohne eigenes Passwort und ohne Authentik.
Kein Konto beim Kunden anzulegen: wer einen freigeschalteten Kontakt in der Kundenakte hat, kann
sich anmelden.

## Für wen

Freigeschaltete Kontakte von Kunden mit eingeschaltetem Kundenportal. **Portal ist je Kunde
standardmäßig aus**, und jeder Kontakt hat standardmäßig **keinen** Zugang — beides schaltet ein
Techniker gezielt in der Kundenakte (customers) ein: Schalter „Kundenportal" am Kunden, Auswahl
„Portalzugang: kein / eigene Tickets / alle Tickets" je Kontakt. Beim Einschalten des Portals
bekommt der Hauptansprechpartner automatisch „alle Tickets", alle anderen bleiben bei „kein
Zugang".

## Erste Schritte (aus Sicht des Technikers)

1. Kundenakte öffnen, Schalter „Kundenportal" einschalten. Der Hauptansprechpartner bekommt
   automatisch „alle Tickets".
2. Bei Bedarf weiteren Kontakten „eigene Tickets" oder „alle Tickets" geben (Auswahl am Kontakt).
3. Der Kontakt meldet sich selbst unter `https://portal.<Domain>` mit seiner hinterlegten Adresse
   an — kein Einladungsschritt in dieser Version nötig (folgt in Schritt 4).

## Anmeldung

Magic-Link, kein Passwort:

1. Der Kontakt gibt seine E-Mail-Adresse ein. Die Antwort ist **immer** derselbe Text, egal ob die
   Adresse bekannt ist, gesperrt, gedrosselt oder der Mailversand gerade kaputt ist — so lässt sich
   von außen nicht erkennen, welche Adressen im Kundenstamm stehen.
2. Ist die Adresse bei einem oder mehreren Kunden mit Portalzugang hinterlegt, kommt eine Mail mit
   einem Anmeldelink je Firma (mehrere Firmen mit derselben Adresse → mehrere Links in einer Mail).
3. Der Link ist **15 Minuten** gültig und funktioniert **genau einmal**. Ein Klick öffnet eine
   Bestätigungsseite („Anmelden als … für …"); erst der Knopf meldet an — ein bloßes Öffnen des
   Links (z. B. durch einen Mail-Sicherheitsscanner) verbraucht ihn nicht.
4. Die Sitzung gilt **3 Tage ohne Aktivität**, spätestens aber **14 Tage** nach der Anmeldung.
5. „Abmelden" beendet die aktuelle Sitzung, „Auf allen Geräten abmelden" alle Sitzungen dieses
   Kontakts sofort.

Bei jeder Anfrage prüft das Portal den Kontakt **live** beim Kundenstamm — kein Zwischenspeicher.
Wird der Zugang entzogen, der Kontakt gelöscht, seine Adresse geändert, der Kunde deaktiviert, in
den Papierkorb gelegt oder zusammengeführt, oder das Portal für den Kunden abgeschaltet, greift das
**sofort**, auch innerhalb einer laufenden Sitzung. Ist der Kundenstamm gerade nicht erreichbar,
antwortet das Portal mit einem Hinweis zum späteren erneuten Versuch — es lässt eine Sitzung nie
„einfach durch".

## Funktionen

- Anmeldung per Magic-Link (siehe oben).
- Ticketliste mit den Reitern „Offen"/„Erledigt", Suche nach Ticketnummer.
- Ticketdetail: Titel, Beschreibung, der öffentliche Nachrichtenverlauf (keine internen Notizen,
  keine Zeiten, keine Zuständigen), Anhänge, die ein Techniker für den Kunden freigegeben hat.
- Je Kontakt entweder „eigene Tickets" (nur was er selbst gemeldet hat) oder „alle Tickets" des
  Kunden.
- Eigenes, IT-Betrieb- und Kunden-Logo, hell/dunkel wie überall im Stack.

**Noch nicht enthalten (Schritt 3/4):** neues Ticket anlegen, auf ein Ticket antworten, Anhänge
hochladen, Einladungsmail, „Portal-Aktivität" in der Kundenakte, Auskunfts-Export.

## Öffentliche Pfade und was sie preisgeben

portal ist die **zweite** komplett unauthentifizierte App im Stack (nach share) — jede Antwort
läuft über eine feste, von Hand gepflegte Feldliste, nie über eine ganze Datenbankzeile.

- `POST /api/login`: nimmt eine Adresse entgegen, antwortet **immer** gleich (202, fester Text).
  Kein Rückschluss auf bekannt/unbekannt möglich.
- `POST /api/session/preview`, `POST /api/session`: nehmen einen Anmelde-Token entgegen (nur im
  Rumpf, nie im Pfad oder in einer Adresszeile). `preview` zeigt Name und Firma, ohne den Token zu
  verbrauchen; `session` verbraucht ihn und setzt die Sitzung.
- Alles andere (`/api/tickets*`, `/api/attachments/*`, `/api/me`, `/api/logout*`, `/logo/*`) braucht
  eine gültige Sitzung (Cookie `__Host-portal_sid`).
- `/api/internal/*` gibt es an diesem Host nicht — Caddy antwortet dort immer mit 404, bevor die
  Anfrage den Container erreicht.

Tickets/Anhänge werden über opake Kennungen angesprochen (`portal_ref`, UUIDv4), nie über die
fortlaufende Ticketnummer oder eine interne Datenbank-Id.

## Interne Endpunkte (Gegenstück in customers/tickets)

customers (`/api/internal/portal/*`, Geheimnis `PORTAL_API_SECRET`): Login-Kandidaten zu einer
Adresse, Live-Check eines Kontakts, Kundenlogo.

tickets (`/api/internal/portal/*`, dasselbe Geheimnis, **nur lesend** in dieser Version):
Ticketliste, Ticketdetail, Anhang-Download — jeweils mit fester Feldliste, gefiltert auf den
Kunden (und bei Zugang „eigene Tickets" zusätzlich auf den Kontakt) in SQL.

`PORTAL_API_SECRET` ist bewusst **nicht** `CUSTOMERS_INTERNAL_SECRET`/`TICKETS_INTERNAL_SECRET`:
ein kompromittiertes Portal soll über dieses Geheimnis nie mehr können als diese schmalen,
nur lesenden Pfade hergeben.

## Umgebungsvariablen

`INTERNAL_SECRET` (`PORTAL_INTERNAL_SECRET`, App-Gate hinter Caddy), `PORTAL_API_SECRET` (eigenes
Geheimnis für die internen Portal-Endpunkte in customers/tickets), `CUSTOMERS_URL`, `TICKETS_URL`,
`SETTINGS_INTERNAL_SECRET`/`SETTINGS_URL` (zentraler Mail-Konnektor, Versand der Anmeldemails),
`PUBLIC_BASE_URL`, `DOMAIN`/`BRAND_NAME`. Portal bekommt **nie** `CUSTOMERS_INTERNAL_SECRET`,
`TICKETS_INTERNAL_SECRET` oder `ANTHROPIC_API_KEY`.

## Datenhaltung und Backup

Volume `portal_data` (SQLite): Anmelde-Token (nur ihr Hash, Klartext nur in der Mail), Sitzungen
(nur ihr Hash), Mengenbremsen (Zähler überstehen einen Neustart) und ein Prüfprotokoll
(Anmeldung/Abmeldung/Ticketzugriff mit Kontakt-Kennung, Kunde, Zeit, IP gekürzt auf /24 bzw. /48 —
nie Adresse, Name oder Inhalt). Im stackweiten Backup (`scripts/backup-scope.sh`).

Aufbewahrung: Anmelde-Token einen Tag nach Ablauf, Sitzungen bei Ablauf, Prüfprotokoll 180 Tage,
Mengenbremsen-Zähler 2 Tage — ein stündlicher Aufräumlauf im Portal-Prozess selbst räumt das auf.

## Grenzen / nicht enthalten

- Keine eigenen Stammdaten: das Portal-„Konto" ist der Kontakt im Kundenstamm.
- Kein zweiter Faktor (Passkey/TOTP) in dieser Version — vorgesehen als nächste Ausbaustufe.
- Kein Schreiben (Ticket anlegen/antworten/Anhänge hochladen) — Schritt 3.
- Kein Ersatz für das offene Meldeformular (`/f/<token>`, tickets) oder den Statuslink
  (`/t/<token>`, tickets) — beide bleiben unverändert bestehen (siehe `docs/module/tickets.md`).
