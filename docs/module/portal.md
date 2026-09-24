# portal — Kundenportal

Status: **Schritt 1+2 (Datenbasis, Anmeldung, Ticketliste/-detail nur lesend)**, live seit
2026-09-24, danach ein Sicherheitsreview mit Nachbesserungen (Spec §10). Schritt 3 (neues Ticket
anlegen, antworten, Anhänge hochladen) ist noch nicht gebaut — das Portal kann bislang nur zeigen,
nicht schreiben. Konzept: `docs/superpowers/specs/2026-09-24-kundenportal-design.md`.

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

1. Kundenakte öffnen, in der Karte „Kundenportal" den Schalter „Portal für diesen Kunden"
   einschalten (nur Administratoren). Die Bestätigung weist auf den Stichtag hin (siehe unten). Der
   Hauptansprechpartner bekommt automatisch „alle Tickets".
2. Bei Bedarf weiteren Kontakten in derselben Karte „eigene Tickets" oder „alle Tickets" geben.
3. Der Kontakt meldet sich selbst unter `https://portal.<Domain>` mit seiner hinterlegten Adresse
   an — kein Einladungsschritt in dieser Version nötig (folgt in Schritt 4).

## Welche Tickets sind sichtbar? (Stichtag)

Schaltet ein Techniker das Portal für einen Kunden ein, gilt das **ab diesem Zeitpunkt** — Tickets,
die davor entstanden sind, tauchen im Portal nicht automatisch auf, nur solche, die danach neu
entstehen. Das schützt davor, dass mit einem Klick plötzlich der komplette alte Verlauf sichtbar
wird. Ein einzelnes älteres Ticket lässt sich trotzdem freigeben: in der Ticketakte (tickets) steht
dafür der Schalter „Im Kundenportal sichtbar" (nur sichtbar, wenn der Kunde überhaupt ein Portal
hat). An nicht-internen Kommentaren eines so freigegebenen Tickets steht ein Hinweis „für den
Kunden im Portal sichtbar". Wird das Portal ausgeschaltet und später wieder eingeschaltet, bleibt
der ursprüngliche Stichtag bestehen — er rückt nicht nach vorn.

## Anmeldung

Magic-Link, kein Passwort:

1. Der Kontakt gibt seine E-Mail-Adresse ein. Die Antwort ist **immer** derselbe Text, egal ob die
   Adresse bekannt ist, gesperrt, gedrosselt oder der Mailversand gerade kaputt ist — so lässt sich
   von außen nicht erkennen, welche Adressen im Kundenstamm stehen.
2. Ist die Adresse bei einem oder mehreren Kunden mit Portalzugang hinterlegt, kommt eine Mail mit
   einem Anmeldelink je Firma (mehrere Firmen mit derselben Adresse → mehrere separate Mails,
   eine je Link).
3. Der Link ist **15 Minuten** gültig und funktioniert **genau einmal**. Ein Klick öffnet eine
   Bestätigungsseite („Anmelden als … für …"); erst der Knopf meldet an — ein bloßes Öffnen des
   Links (z. B. durch einen Mail-Sicherheitsscanner) verbraucht ihn nicht.
4. Fordert derselbe Kontakt einen neuen Link an, bevor der vorherige benutzt wurde, gilt **nur der
   jüngste** — ein älterer, noch nicht verbrauchter Link wird damit ungültig. Das ist gewollt (wer
   zuletzt fragt, meint es ernst), kann aber überraschen, wenn jemand die Anmeldemail zweimal
   anfordert und dann den ersten (falschen) Link anklickt.
5. Die Sitzung gilt **3 Tage ohne Aktivität**, spätestens aber **14 Tage** nach der Anmeldung.
6. „Abmelden" beendet die aktuelle Sitzung, „Auf allen Geräten abmelden" alle Sitzungen dieses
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
Kunden (und bei Zugang „eigene Tickets" zusätzlich auf den Kontakt) in SQL, sowie auf den Stichtag
(nur Tickets ab dem Einschalten des Portals, oder einzeln freigegebene, siehe oben).

Wer der anfragende Kontakt ist, sagt tickets nicht ein vom Portal selbst gesetzter Header, sondern
eine kurzlebige, signierte Bestätigung, die customers beim Live-Check ausstellt (Geheimnis
`PORTAL_CONTEXT_SECRET`, kennt das Portal nicht) — so kann ein kompromittiertes Portal sich nicht
als ein anderer Kontakt oder Kunde ausgeben.

`PORTAL_API_SECRET` ist bewusst **nicht** `CUSTOMERS_INTERNAL_SECRET`/`TICKETS_INTERNAL_SECRET`:
ein kompromittiertes Portal soll über dieses Geheimnis nie mehr können als diese schmalen,
nur lesenden Pfade hergeben.

## Umgebungsvariablen

`INTERNAL_SECRET` (`PORTAL_INTERNAL_SECRET`, App-Gate hinter Caddy), `PORTAL_API_SECRET` (eigenes
Geheimnis für die internen Portal-Endpunkte in customers/tickets UND für den einen engen
Mailversand-Pfad in settings, siehe unten), `CUSTOMERS_URL`, `TICKETS_URL`, `SETTINGS_URL`,
`PUBLIC_BASE_URL`, `DOMAIN`/`BRAND_NAME`. Portal bekommt **nie** `CUSTOMERS_INTERNAL_SECRET`,
`TICKETS_INTERNAL_SECRET`, `SETTINGS_INTERNAL_SECRET`, `PORTAL_CONTEXT_SECRET` oder
`ANTHROPIC_API_KEY` (Sicherheitsreview 2026-09-24, Spec §10, Befund 2 und 3).

Anmeldemails verschickt portal nicht mehr selbst über den allgemeinen Mail-Konnektor, sondern über
einen einzigen engen Pfad in settings (`POST /api/internal/portal/login-mail`, Auth
`PORTAL_API_SECRET`): settings baut Betreff und Text selbst aus einem festen Text, das Portal
liefert nur die Adresse und den fertigen Link. Ein kompromittiertes Portal kann darüber also nie
eine Mail mit eigenem Betreff/Text an eine beliebige Adresse verschicken.

`customers` und `tickets` (nicht portal) bekommen zusätzlich `PORTAL_CONTEXT_SECRET`: customers
stellt damit beim Live-Check eine kurzlebige, signierte Bestätigung von Kontakt/Kunde/
Zugriffsumfang/Stichtag aus, die tickets prüft — das Portal reicht sie nur unverändert durch und
kann sie nicht selbst fälschen, weil es das Geheimnis nicht kennt.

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
