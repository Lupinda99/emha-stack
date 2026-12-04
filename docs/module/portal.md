# portal — Kundenportal

Status: **Schritt 1–4 von 4 fertig** (Datenbasis, Anmeldung, Ticketliste/-detail, Schreiben,
Verwaltung/DSGVO/Verzahnung), gebaut seit 2026-09-24. Go-Live-Gate (Re-Audit R2, R-P1): ZAP-Baseline
lokal und live (2026-09-26, 0 FAIL) und Playwright-Abnahme erledigt (Abschnitt „Go-Live-Gate“
unten); offen sind nur noch das überwachte Sicherheitspostfach und ein echter Magic-Link-Test mit
eigenem Testkontakt. Portal ist nach share die zweite öffentliche App mit Schreibrechten. Konzept:
`docs/superpowers/specs/2026-09-24-kundenportal-design.md`.

## Zweck

Ansprechpartner der betreuten Firmen sehen im Portal **ihre** Tickets, eröffnen neue und antworten —
angemeldet per Magic-Link je Kontakt aus dem zentralen Kundenstamm (customers), ohne eigenes
Passwort und ohne Authentik. Kein Konto beim Kunden anzulegen: wer einen freigeschalteten Kontakt
in der Kundenakte hat, kann sich anmelden.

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
3. Je Kontakt „Einladung senden" — verschickt eine Mail mit einem Magic-Link (derselbe Mechanismus
   wie die Selbstanmeldung, nur mit Einladungstext). Ein Kontakt kann sich auch **ohne** Einladung
   jederzeit selbst unter `https://portal.<Domain>` mit seiner hinterlegten Adresse anmelden.
4. Bei Bedarf „Sitzungen beenden" — löscht alle laufenden Portal-Sitzungen und offene
   Anmelde-Links dieses Kontakts sofort.

## Welche Tickets sind sichtbar? (Stichtag)

Schaltet ein Techniker das Portal für einen Kunden ein, gilt das **ab diesem Zeitpunkt** — Tickets,
die davor entstanden sind, tauchen im Portal nicht automatisch auf, nur solche, die danach neu
entstehen (auch neu **im Portal** angelegte Tickets, da sie ja erst jetzt entstehen). Das schützt
davor, dass mit einem Klick plötzlich der komplette alte Verlauf sichtbar wird. Jedes Ticket hat in
der Ticketakte (tickets) die Auswahl **„Im Kundenportal"** mit drei Zuständen (nur sichtbar, wenn
der Kunde überhaupt ein Portal hat; das Statuswort aktualisiert sich sofort):

- **Automatisch** (Vorgabe): sichtbar, wenn es nach dem Stichtag entstand.
- **Freigegeben**: auch ein älteres Ticket ist sichtbar (`tickets.portal_visible`).
- **Verborgen**: nie sichtbar, auch nicht nach dem Stichtag (`tickets.portal_hidden`, Migration 19
  in tickets, Tiefe-Audit A4). **Verbergen schlägt Stichtag und Freigabe** — in Liste, Detail,
  Anhang-Download, Antwort, Hinweismail und Portal-Link in Mails. Ein Folgevorgang eines verborgenen
  Tickets bleibt verborgen. Auch der öffentliche Statuslink `/t/` zeigt ein verborgenes Ticket
  nicht: nur Nummer und einen neutralen Hinweis, kein Antwortformular (Antwort → 404).

An nicht-internen Kommentaren eines sichtbaren Tickets steht ein Hinweis „für den Kunden im Portal
sichtbar". Wird das Portal
ausgeschaltet und später wieder eingeschaltet, bleibt der ursprüngliche Stichtag bestehen — er
rückt nicht nach vorn.

## Anmeldung

Magic-Link, kein Passwort:

1. Der Kontakt gibt seine E-Mail-Adresse ein. Die Antwort ist **immer** derselbe Text, egal ob die
   Adresse bekannt ist, gesperrt, gedrosselt oder der Mailversand gerade kaputt ist — so lässt sich
   von außen nicht erkennen, welche Adressen im Kundenstamm stehen.
2. Ist die Adresse bei einem oder mehreren Kunden mit Portalzugang hinterlegt, kommt eine Mail mit
   einem Anmeldelink je Firma (mehrere Firmen mit derselben Adresse → mehrere separate Mails,
   eine je Link).
3. Der Link ist **15 Minuten** gültig, funktioniert **genau einmal** und **nur in dem Browser, in
   dem er angefordert wurde** (Re-Audit R2, R-P1): `POST /api/login` setzt — für jede Adresse,
   auch unbekannte — die Nonce `__Host-portal_ln` (HttpOnly, Secure, SameSite=Lax, 15 min), der
   Token speichert ihren SHA-256 (`login_tokens.browser_hash`, Migration 3). Vorschau und
   Einlösen in einem anderen Browser: 401 `anderer-browser` mit Hinweis, der Link wird dabei
   nicht verbraucht und zeigt keinen Namen. Einladungslinks aus dem Kundenstamm (ohne Nonce)
   bleiben ungebunden. **Code für ein anderes Gerät** (Nahtstellen R3): Wer die Mail am Handy
   liest, die Anmeldung aber am PC angefordert hat, gibt am PC den 6-stelligen Code aus derselben
   Mail ein (Startseite „Link auf einem anderen Gerät geöffnet? Code eingeben", `POST
   /api/session/code`). Dieselbe Bindung (nur Token mit der Nonce dieses Browsers kommen in Frage)
   und dieselbe Einmaligkeit wie der Link — Link und Code verbrauchen sich gegenseitig. Gespeichert
   ist nur `login_tokens.code_hash` = SHA-256(Token-Hash + Code) (Migration 4). Bremse: 5 Versuche
   je Browser und 20 je Adresse in 15 min; danach 429 und alle offenen Links dieses Browsers
   verfallen. settings baut den Code in den Mailtext ein (`code` im Rumpf von
   `/api/internal/portal/login-mail`, streng genau 6 Ziffern). Ein Klick öffnet eine
   Bestätigungsseite („Anmelden als … für …"); erst der Knopf meldet an — ein bloßes Öffnen des
   Links (z. B. durch einen Mail-Sicherheitsscanner) verbraucht ihn nicht.
4. Fordert derselbe Kontakt einen neuen Link an, bevor der vorherige benutzt wurde, gilt **nur der
   jüngste** — ein älterer, noch nicht verbrauchter Link wird damit ungültig (gilt auch für eine
   Einladung, die auf eine schon laufende Selbstanmeldung trifft, und umgekehrt: derselbe
   Token-Mechanismus).
5. Die Sitzung gilt **3 Tage ohne Aktivität**, spätestens aber **14 Tage** nach der Anmeldung.
6. „Abmelden" beendet die aktuelle Sitzung, „Auf allen Geräten abmelden" alle Sitzungen dieses
   Kontakts sofort — ebenso ein Techniker über „Sitzungen beenden" in der Kundenakte.

Bei jeder Anfrage prüft das Portal den Kontakt **live** beim Kundenstamm — kein Zwischenspeicher.
Wird der Zugang entzogen, der Kontakt gelöscht, seine Adresse geändert, der Kunde deaktiviert, in
den Papierkorb gelegt oder zusammengeführt, oder das Portal für den Kunden abgeschaltet, greift das
**sofort**, auch innerhalb einer laufenden Sitzung. Ist der Kundenstamm gerade nicht erreichbar,
antwortet das Portal mit einem Hinweis zum späteren erneuten Versuch — es lässt eine Sitzung nie
„einfach durch".

## Funktionen

- Anmeldung per Magic-Link (siehe oben), auf Einladung oder selbst angefordert.
- Bereichsnavigation: **Vorgänge**, **Anleitungen**, **Berichte & Nachweise** und **IT-Notfall**
  (die beiden nur bei Zugang „alle Tickets"), **Mein Profil** (`public/common.js`).
- Ticketliste mit den Reitern „Offen"/„Erledigt"/„Alle", Suche in Titel und Nummer (auch „T-1234"),
  Statusfilter (Status des Reiters, Klartext von tickets), „Nur meine" (bei „alle Tickets"),
  Sortierung zuletzt geändert/angelegt (Tiefe-Runde portal-inhalte, A4 Paket 5).
- **Problem gelöst bestätigen / selbst schließen / Zufriedenheit** (A4 Paket 6): auf einem gelösten
  Ticket „Problem ist behoben" (→ geschlossen) oder „Besteht weiter" (= normale Antwort, öffnet
  wieder); ein offenes Ticket kann der Kontakt selbst schließen (Grund optional, als Nachricht im
  Verlauf). Danach einmal je Ticket 1–5 mit Kommentar; landet als interne Notiz im Ticket.
- **Anleitungen** (know): freigegebene Wissenseinträge (Liste mit Suche, Detail, PDF, einzeln
  freigegebene Anhänge) und freigeschaltete Handbuch-Kundenkapitel. Das Kapitel-HTML baut
  `anleitung.js` über eine Whitelist auf (Tags, `href` nur https/#/Kapitel, keine Attribute sonst).
- **IT-Notfall** (emergency): Anrufliste der jüngsten FREIGEGEBENEN Notfallkarte mit `tel:`-Links,
  beschriebene Notfälle, Notfallhandbuch als PDF (ohne Änderungsprotokoll).
- **Berichte & Nachweise**: freigegebene Monatsberichte (tickets, beim Freigeben festgeschriebenes
  PDF) und Wartungsnachweise (runbooks, Schritt/Status/Datum, PDF).
- **Geräte** (doku, RMM-Abgleich Nr. 50; Bereich `devices`, je Kunde in der Kundenakte schaltbar, Vorgabe
  aus): `GET /api/geraete` und `/api/geraete/:ref` (`g<Zahl>`). Den Kunden bestimmt allein die
  Sitzung (signierter Kontext), doku antwortet unter `/api/internal/portal/devices[/:ref]` nur dem
  Dienst-Token von portal UND mit Abschnitt `devices` im Kontext (sonst 404). Whitelist in doku
  (`doku/lib/portal-devices.js`) und noch einmal im Portal: Name, Typ, Hersteller/Modell, Betriebssystem,
  Standort, Zustand (Zeichen + Wort), letzter Kontakt, Zahl offener Alarme, Updatestand, Anschaffung/Alter,
  Garantie; nie Zugangsdaten, Notizen, Benutzer, IP/MAC, Seriennummer. Fremde Kennung 404; doku nicht
  angebunden oder nicht erreichbar: Liste mit `available:false` (Leerzustand), Detail 503. Doku braucht
  dafür `PORTAL_CONTEXT_SECRET`.
- **Mein Profil**: Name, Telefon, Mobil, Mail-Benachrichtigungen an/aus (Antwort- und „gelöst"-Mail);
  E-Mail-Adresse und Zugangsumfang nur zur Ansicht.
- Ticketdetail: Titel, Beschreibung, der öffentliche Nachrichtenverlauf (keine internen Notizen,
  keine Zeiten, keine Zuständigen), Anhänge, die ein Techniker für den Kunden freigegeben hat.
- **Neues Ticket anlegen**: Titel, Beschreibung, Kategorie (nur aus der vom Betreiber
  freigegebenen, kurzen Liste — Schalter „Im Kundenportal wählbar" je Kategorie in tickets,
  Verwaltung → Kategorien), Priorität „normal" oder „hoch" (dieselben Werte gelten intern 1:1 —
  kein Mapping nötig), optional Anhänge. Quelle `portal`, Ansprechpartner = anmeldender Kontakt,
  Kunde kommt ausschließlich aus der Sitzung. Neue Portal-Tickets sind automatisch im Portal
  sichtbar (der Stichtag deckt das ab).
- **Antworten** auf ein sichtbares Ticket, mit Anhängen. Es gilt dieselbe Regel wie bei einer
  Antwort per Mail oder Statuslink (tickets `onCustomerReply`, Tiefe-Audit A3 Paket 4): „Wartet auf
  Kunde" und „gelöst" gehen auf „offen"; ein geschlossenes Ticket wird bis N Tage nach dem Schließen
  (tickets-Verwaltung, Vorgabe 14) wieder geöffnet, danach entsteht ein verknüpfter
  **Folgevorgang**, an dem die Antwort hängt — das Portal wechselt dann zu ihm. Autor ist der
  Kontaktname, nie sichtbar als Mitarbeiterantwort.
- **Absender** je Nachricht: „Sie" nur für den lesenden Kontakt selbst, der Name eines Kollegen für
  dessen Portal-Antwort, der Firmenname für Mitarbeiter; eine Mail von einer anderen Adresse zeigt
  den Namen des passenden Kontakts des Kunden, sonst „Weitere Person" — nie eine Mailadresse.
- **Ticketliste**: 50 je Seite, „Weitere Vorgänge laden" hängt die nächste Seite an
  (`hasMore` von tickets).
- Anhänge: dieselbe Typliste/Größe/Anzahl wie intern (kein SVG/HTML, 10 MB je Datei, höchstens 5
  je Anfrage), zusätzlich eine Tagesgrenze von 50 MB je Kunde. Ein Kunden-Upload ist sofort für den
  Kunden sichtbar (`public=1`); Download weiterhin nur `attachment` + `octet-stream` + `nosniff`.
- Je Kontakt entweder „eigene Tickets" (nur was er selbst gemeldet hat) oder „alle Tickets" des
  Kunden.
- Eine Techniker-Antwort löst eine kurze Benachrichtigung ohne Inhalt an den Kontakt aus
  („Es gibt eine neue Antwort — im Portal ansehen"), ausgelöst von tickets, nur wenn der Kontakt
  Portalzugang hat — **und nur, wenn der Techniker NICHT gleichzeitig die klassische „An Melder
  senden"-Mail verschickt hat** (Bugfix „keine doppelte Mail", Nutzerentscheidung 2026-09-24):
  diese trägt in dem Fall selbst schon den Kundenportal-Link statt des öffentlichen Statuslinks
  (`tickets/server.js contactLinkFor()`), der separate Hinweis entfällt dann. Antwortet der
  Techniker nur im Portal/als Kommentar, bleibt der Hinweis der einzige Weg. Details und Tests:
  `docs/module/tickets.md`, `tickets/test/reply-dedupe.test.js`.
- Eigenes, IT-Betrieb- und Kunden-Logo, hell/dunkel wie überall im Stack.

### Freigabemuster für Inhalte (Tiefe-Runde portal-inhalte)

Für jede Inhaltsart gilt dasselbe: **Schalter je Datensatz „Im Kundenportal zeigen", Vorgabe
aus**; Zugriff nur über einen internen Endpunkt der besitzenden App unter
`/api/internal/portal/*` mit `PORTAL_API_SECRET` UND dem von customers signierten Kontext; der
Filter (Kunde aus dem Kontext, Freigabe, Zugangsumfang) steht **in SQL**; nach außen nur eine
Feldliste und opake Kennungen. Das Portal selbst entscheidet nichts, es reicht nur durch
(`lib/content-client.js`) und prüft Kennungen vorab auf ihr Format.

| Inhalt | App | Schalter | Wer | Test „Kunde A sieht nichts von B" |
|---|---|---|---|---|
| Anleitung (+ Anhang) | know | `entries.portal_visible` (+ `attachments.portal_visible`), nur `alle` oder `kunde` mit zentraler Kennung | alle Portal-Kontakte | `know/test/customer-portal-db.test.js` (Wegwerf-Postgres) |
| Handbuch-Kundenkapitel | know | Zeile in `handbook_portal`, nur `zielgruppe: kunde` | alle Portal-Kontakte | dito |
| Notfallkarte/-handbuch | emergency | `handbook_meta.portal_visible` + jüngste Freigabe | nur „alle Tickets" | `emergency/test/portal-content.test.js` |
| Wartungsnachweis | runbooks | `runs.portal_visible`, nur `erledigt` | nur „alle Tickets" | `runbooks/test/portal-nachweis.test.js` |
| Monatsbericht | tickets | Zeile in `portal_reports` (PDF festgeschrieben) | nur „alle Tickets" | `tickets/test/portal-inhalte.test.js` |

**Noch nicht enthalten:** zweiter Faktor (Passkey/TOTP), Virenscan der Uploads (strenge Typliste
wie in tickets genügt vorerst, siehe Spec §9/Entscheidungen), Bindung des Anmelde-Links an den
anfordernden Browser.

## Mengenbremsen (Spec §2.3, alle DB-gestützt — ein Neustart setzt sie nicht zurück)

| Was | Grenze | bei Überschreitung |
|---|---|---|
| Login-Anfragen je IP | 10 / 15 min | weiterhin `202`, aber nichts passiert |
| Login-Mails je Adresse | 3 / 15 min, 10 / Tag | weiterhin `202`, keine Mail |
| Token-Einlösungen je IP | 20 / 15 min | `429` |
| Neue Tickets je Kontakt | 10 / Stunde, 30 / Tag | `429` mit Klartext |
| Antworten je Kontakt | 30 / Stunde | `429` |
| Uploads je Kunde | 50 MB / Tag | `413` |

## Öffentliche Pfade und was sie preisgeben

portal ist die **zweite** komplett unauthentifizierte App im Stack (nach share) — jede Antwort
läuft über eine feste, von Hand gepflegte Feldliste, nie über eine ganze Datenbankzeile.

- `POST /api/login`: nimmt eine Adresse entgegen, antwortet **immer** gleich (202, fester Text).
  Kein Rückschluss auf bekannt/unbekannt möglich.
- `POST /api/session/preview`, `POST /api/session`: nehmen einen Anmelde-Token entgegen (nur im
  Rumpf, nie im Pfad oder in einer Adresszeile). `preview` zeigt Name und Firma, ohne den Token zu
  verbrauchen; `session` verbraucht ihn und setzt die Sitzung.
- `GET /.well-known/security.txt` (RFC 9116; Contact aus `SECURITY_CONTACT`, sonst
  `mailto:security@<DOMAIN>`, Expires ≤ 1 Jahr, Canonical) und `GET /robots.txt`
  („Disallow: /“) — ohne Sitzung.
- Alles andere (`/api/tickets*`, `/api/attachments/*`, `/api/me`, `/api/logout*`, `/api/meta`,
  `/logo/*`) braucht eine gültige Sitzung (Cookie `__Host-portal_sid`) und, für schreibende
  Anfragen, das CSRF-Token `X-Portal-CSRF` aus `/api/me` sowie eine passende Origin.
- `/api/internal/*` gibt es an diesem Host nicht — Caddy antwortet dort immer mit 404, bevor die
  Anfrage den Container erreicht (die gleichnamigen Pfade unter `/api/internal/contacts/*`, siehe
  unten, sind ausschließlich container-intern über ein eigenes Geheimnis (`PORTAL_ADMIN_SECRET`)
  erreichbar, nicht über Caddy/den öffentlichen Host).
- Uploads (`POST /api/tickets`, `POST /api/tickets/:ref/replies`): höchstens zwei gleichzeitige je
  Sitzung, `Content-Length` wird vor dem Lesen des Rumpfs geprüft, Caddy begrenzt den gesamten
  Anfragerumpf zusätzlich auf 55 MB (Sicherheitsreview 2026-09-24, §12 Befund 1).

Tickets/Anhänge werden über opake Kennungen angesprochen (`portal_ref`, UUIDv4), nie über die
fortlaufende Ticketnummer oder eine interne Datenbank-Id.

## Interne Endpunkte

**customers → tickets/portal** (`/api/internal/portal/*` in customers, Geheimnis
`PORTAL_API_SECRET`): Login-Kandidaten zu einer Adresse, Live-Check eines Kontakts (stellt dabei
den signierten Kontext aus, siehe unten), Kundenlogo.

**portal → tickets** (`/api/internal/portal/*` in tickets, dasselbe Geheimnis, gefiltert auf den
Kunden — und bei Zugang „eigene Tickets" zusätzlich auf den Kontakt — in SQL, sowie auf den
Stichtag):

| Endpunkt | Zweck |
|---|---|
| `GET /meta` | Kategorien (nur die freigegebenen), Prioritäten, Anhang-Grenzen |
| `GET /tickets`, `GET /tickets/:ref`, `GET /attachments/:ref` | Lesen (Schritt 1+2) |
| `POST /tickets` | neues Ticket, `source='portal'`, Kunde/Kontakt aus dem Kontext |
| `POST /tickets/:ref/replies` | Antwort (multipart, mit Anhängen), nie `internal`, öffnet „gelöst" |
| `GET /quotes`, `GET /quotes/:ref`, `GET /quotes/:ref/pdf` | Angebote des Kunden (Welle 4): nur versendete, nie Entwürfe; „eigene“ nur die an den Kontakt adressierten |
| `POST /quotes/:ref/decision` | `{action: annehmen\|ablehnen, name, confirm, optional[], version, reason?, ip}` — Annahme mit Name, Bestätigung, Zeitstempel und IP; legt bei Annahme den Auftrag an |
| `POST /tickets/:ref/resolution` | `{action: bestaetigen\|schliessen, reason?}` — gelöst → geschlossen bzw. offen → geschlossen |
| `POST /tickets/:ref/rating` | `{score 1–5, comment?}`, einmal je Ticket, interne Notiz |
| `GET /reports`, `GET /reports/:ref` | freigegebene Monatsberichte (nur Zugang „alle"), PDF |

**portal → know / emergency / runbooks** (Tiefe-Runde portal-inhalte, dasselbe Geheimnis und
derselbe signierte Kontext, je App vor deren eigener interner Sperre registriert):

| App | Endpunkte |
|---|---|
| know | `GET /entries?q=`, `GET /entries/:id`, `GET /entries/:id/pdf`, `GET /attachments/:id`, `GET /handbuch`, `GET /handbuch/:slug` |
| emergency | `GET /notfall`, `GET /notfall/handbuch.pdf` |
| runbooks | `GET /wartung`, `GET /wartung/:ref`, `GET /wartung/:ref/nachweis.pdf` |

**portal → customers** zusätzlich `PATCH /contacts/:id/profile` („Mein Profil"): der einzige
schreibende Portalweg dort, gebunden an `PORTAL_API_SECRET` UND einen Kontext genau dieses
Kontakts; nur Name, Telefon, Mobil, Benachrichtigungen; Protokoll in der Kundenakte.

**customers → portal** (`/api/internal/contacts/*` in portal, EIGENES Geheimnis
`PORTAL_ADMIN_SECRET` — seit dem Sicherheitsreview 2026-09-24 (§12, Befund 6) getrennt von
`PORTAL_API_SECRET`, damit ein kompromittiertes customers über dieses Geheimnis nicht auch die
lesenden Portal-Endpunkte in tickets/customers erreicht. Registriert vor dem allgemeinen App-Gate
wie die übrigen `/api/internal/portal/*`-Router — customers kennt `PORTAL_INTERNAL_SECRET` nicht):

| Endpunkt | Zweck |
|---|---|
| `POST /contacts/:id/invite-link` | mintet einen frischen Anmelde-Token, liefert nur den Link (kein Mailversand hier) |
| `POST /contacts/:id/revoke` | „Sitzungen beenden": alle Sitzungen + offenen Token sofort löschen |
| `GET /contacts/:id/activity` | `lastLoginAt` + Ereignisliste, für Anzeige und CSV-Export |
| `POST /contacts/:id/purge` | DSGVO: Sitzungen/Token löschen, Prüfprotokoll pseudonymisieren |

Wer der anfragende Kontakt ist, sagt tickets nicht ein vom Portal selbst gesetzter Header, sondern
eine kurzlebige, signierte Bestätigung, die customers beim Live-Check ausstellt (Geheimnis
`PORTAL_CONTEXT_SECRET`, kennt das Portal nicht) — so kann ein kompromittiertes Portal sich nicht
als ein anderer Kontakt oder Kunde ausgeben. Der Kontext trägt seit Schritt 3 zusätzlich den
Kontaktnamen (`name`), den tickets als Autor einer Portal-Antwort braucht.

`PORTAL_API_SECRET` ist bewusst **nicht** `CUSTOMERS_INTERNAL_SECRET`/`TICKETS_INTERNAL_SECRET`:
ein kompromittiertes Portal soll über dieses Geheimnis nie mehr können als diese schmalen Pfade
hergeben.

## Umgebungsvariablen

`INTERNAL_SECRET` (`PORTAL_INTERNAL_SECRET`, App-Gate hinter Caddy), `PORTAL_API_SECRET` (eigenes
Geheimnis für die internen, lesenden Portal-Endpunkte in customers/tickets UND für den einen engen
Mailversand-Pfad `login-mail` in settings, siehe unten), `PORTAL_ADMIN_SECRET` (eigenes Geheimnis
NUR für die eigenen `/api/internal/contacts/*`-Verwaltungspfade, die customers aufruft — seit dem
Sicherheitsreview 2026-09-24 §12 Befund 6 getrennt von `PORTAL_API_SECRET`), `CUSTOMERS_URL`,
`TICKETS_URL`, `SETTINGS_URL`, `PUBLIC_BASE_URL`, `DOMAIN`/`BRAND_NAME`, optional
`SECURITY_CONTACT` (security.txt). Portal bekommt **nie**
`CUSTOMERS_INTERNAL_SECRET`, `TICKETS_INTERNAL_SECRET`, `SETTINGS_INTERNAL_SECRET`,
`PORTAL_CONTEXT_SECRET`, `PORTAL_NOTIFY_SECRET`, `PORTAL_INVITE_SECRET` oder `ANTHROPIC_API_KEY`
(Sicherheitsreview 2026-09-24, Spec §10 Befund 2+3, §12 Befund 6).

Mails (Anmeldung, Einladung, Antwort-Benachrichtigung) verschickt portal selbst nur über den einen
engen Pfad in settings (`POST /api/internal/portal/login-mail`, Auth `PORTAL_API_SECRET`): settings
baut Betreff und Text selbst aus einem festen Text, das Portal liefert nur die Adresse und den
fertigen Link. Die Einladungsmail (`POST /api/internal/portal/invite-mail`) verschickt NICHT das
Portal, sondern `customers` selbst (Auth EIGENES Geheimnis `PORTAL_INVITE_SECRET`, seit §12 Befund
6 nicht mehr `CUSTOMERS_INTERNAL_SECRET`) — das Portal kennt dafür nur den Link-mintenden Pfad
oben, nie die Klartext-Adresse des Kontakts. Die Antwort-Benachrichtigung
(`POST /api/internal/portal/reply-notify`) verschickt `tickets` (Auth EIGENES Geheimnis
`PORTAL_NOTIFY_SECRET`, seit §12 Befund 6 nicht mehr `PORTAL_API_SECRET` — das kennt auch das
Portal selbst für `login-mail` und dürfte diesen Pfad sonst ebenfalls erreichen). Ein
kompromittierter Aufrufer kann über keinen dieser drei Pfade einen eigenen Betreff/Text oder eine
beliebige Adresse einschleusen — settings baut den Inhalt in jedem Fall selbst, und jeder Pfad
akzeptiert nur sein eigenes, enges Geheimnis.

`KNOW_URL`, `EMERGENCY_URL`, `RUNBOOKS_URL` (Tiefe-Runde portal-inhalte, Docker-interne Adressen,
Vorgabe `http://<app>:3000`).

`customers` und `tickets` (nicht portal) bekommen zusätzlich `PORTAL_CONTEXT_SECRET` — seit der
Tiefe-Runde portal-inhalte auch `know`, `runbooks` und `emergency` (jeweils mit `PORTAL_API_SECRET`,
keine neuen Geheimnisse): customers
stellt damit beim Live-Check eine kurzlebige, signierte Bestätigung von Kontakt/Kunde/
Zugriffsumfang/Stichtag/Kontaktname aus, die tickets prüft — das Portal reicht sie nur unverändert
durch und kann sie nicht selbst fälschen, weil es das Geheimnis nicht kennt.

`customers` bekommt zusätzlich `SETTINGS_URL` (für die Einladungsmail) und `PORTAL_URL` (für die
vier `/api/internal/contacts/*`-Verwaltungspfade oben) — beides Docker-interne Adressen, keine
neuen Geheimnisse.

## Go-Live-Gate (Re-Audit R2, R-P1)

ZAP-Baseline (`ghcr.io/zaproxy/zaproxy:stable`, `zap-baseline.py -a`) am 2026-09-26 gegen einen
lokalen portal-Container (Stand Branch feat/tickets-geld-sla) hinter einem Mini-Caddy, der wie der
Perimeter `X-Internal-Auth` setzt; customers/tickets/settings bewusst nicht erreichbar. 17 URLs,
**0 FAIL**. Behoben: `X-Powered-By` (10037), `Permissions-Policy` fehlte (10063), `robots.txt`
nur als 404. Begründet (bleiben WARN):

Live-Lauf am 2026-09-26 gegen `https://portal.<domain>` hinter dem echten Caddy (HSTS): **0 FAIL /
4 WARN / 63 PASS**, Bericht `/opt/work/tiefe-audit/zap-portal-live.html`. Die vier WARN sind die
begründeten unten.

| Befund | Begründung |
|---|---|
| Storable and Cacheable Content (10049) | Nur statische Dateien (CSS, SVG, robots.txt) und 404-Antworten ohne Personenbezug; alle `/api/*` tragen `no-store`, HTML `no-cache`. In Produktion liefert `/shared/*` der shared-Container mit denselben Headern. |
| Re-examine Cache-Control Directives (10015) | Gleiche Begründung wie 10049: betrifft statische Dateien ohne Personenbezug; `/api/*` trägt `no-store`, HTML `no-cache`. |
| Absence of Anti-CSRF Tokens (10202) | Das Anmeldeformular sendet per `fetch` JSON; jede schreibende Anfrage prüft Sec-Fetch-Site/Origin (403), angemeldete Schreibwege zusätzlich `X-Portal-CSRF`. Die Anmeldung selbst ist nicht CSRF-relevant (keine Sitzung, gleiche Antwort für jede Adresse). |
| Sec-Fetch-Dest Header is Missing (90005) | Betrifft ZAPs eigene Anfragen, nicht die Antworten des Portals. |
| Modern Web Application (10109) | Information. |

Checkliste vor dem ersten echten Kunden:
- [x] security.txt, robots.txt, Permissions-Policy, kein X-Powered-By
- [x] Anmeldelink an den Browser gebunden, dazu 6-stelliger Code für ein anderes Gerät (Nahtstellen R3)
- [x] ZAP-Baseline gegen Live (`https://portal.<domain>`, echter Caddy mit HSTS) — 2026-09-26, 0 FAIL / 4 WARN / 63 PASS
- [x] Playwright-Abnahme: Magic-Link, Ticket, Antwort, Bestätigen/Bewerten, Inhalte, Abmelden, hell/dunkel, Handy (2026-09-26)
- [ ] `security@<DOMAIN>` muss ein überwachtes Postfach sein — oder `SECURITY_CONTACT` setzen
- [ ] Echter Magic-Link-Test mit eigenem Testkontakt (Mail kommt an, Link und Code funktionieren)

## Datenhaltung und Backup

Volume `portal_data` (SQLite): Anmelde-Token (nur ihr Hash, Klartext nur in der Mail), Sitzungen
(nur ihr Hash), Mengenbremsen (Zähler überstehen einen Neustart, seit Schritt 3 auch gewichtet für
die Byte-Grenze der Uploads) und ein Prüfprotokoll (Anmeldung/Abmeldung/Ticketzugriff/neues
Ticket/Antwort mit Kontakt-Kennung, Kunde, Zeit, IP gekürzt auf /24 bzw. /48 — nie Adresse, Name
oder Inhalt). Im stackweiten Backup (`scripts/backup-scope.sh`).

Aufbewahrung: Anmelde-Token einen Tag nach Ablauf, Sitzungen bei Ablauf, Prüfprotokoll 180 Tage,
Mengenbremsen-Zähler 2 Tage — ein stündlicher Aufräumlauf im Portal-Prozess selbst räumt das auf.
Beim endgültigen Löschen eines Kontakts räumt `customers` zusätzlich sofort auf (siehe DSGVO
unten), unabhängig vom stündlichen Takt.

## DSGVO

- **Löschung eines Kontakts:** `customers` löst beim endgültigen Löschen eines Ansprechpartners
  automatisch `POST /api/internal/contacts/:id/purge` im Portal aus (best effort, im Hintergrund —
  ein gerade nicht erreichbares Portal verhindert das Löschen des Kontakts selbst nicht). Das
  entwertet sofort alle Sitzungen und offenen Anmelde-Token dieses Kontakts und pseudonymisiert
  sein Prüfprotokoll (Kontakt-Kennung → fester Marker `geloescht`) statt es zu löschen — das
  Protokoll zeigt weiterhin, DASS etwas geschah, nicht mehr WER es war.
- **Auskunft:** Kundenakte bietet je Ansprechpartner „Portal-Aktivität (CSV)" — was dieser Kontakt
  im Portal getan hat (Zeitpunkt + Ereignisart, keine IP im Klartext).
- Datenschutzhinweis-Link im Portal-Fuß (Text liefert der Betreiber, konfigurierbar in settings →
  Unternehmen — noch offen, siehe Spec §6.4).

## Verzahnung mit `/f/` und `/t/`

Kein Ersatz für das offene Meldeformular (`/f/<token>`, tickets) oder den Statuslink
(`/t/<token>`, tickets) — beide bleiben unverändert bestehen (siehe `docs/module/tickets.md`), sie
sind der Weg für alle, die (noch) keinen Portal-Zugang haben. `/t/<token>` zeigt zusätzlich einen
Hinweis „Sie haben Zugang zum Kundenportal", wenn der **Kunde** ein Portal hat — unabhängig davon,
ob ausgerechnet dieser Melder selbst Zugang hat (kein Leak über einen einzelnen Kontakt). Eine
Vorlagenmail (neues Ticket angelegt/gelöst) verlinkt für einen Ticket-Ansprechpartner mit
Portalzugang aufs Portal statt auf den Statuslink; ohne Ansprechpartner oder ohne Portal bleibt der
Statuslink wie bisher.

## Grenzen / nicht enthalten

- Keine eigenen Stammdaten: das Portal-„Konto" ist der Kontakt im Kundenstamm.
- Kein zweiter Faktor (Passkey/TOTP) in dieser Version — vorgesehen als nächste Ausbaustufe.
- Kein Virenscan der Uploads (v1 bewusst ohne ClamAV, strenge Typliste stattdessen, siehe Spec
  „Entscheidungen des Betreibers").
- Kein Ersatz für das offene Meldeformular (`/f/<token>`, tickets) oder den Statuslink
  (`/t/<token>`, tickets) — siehe „Verzahnung" oben.
