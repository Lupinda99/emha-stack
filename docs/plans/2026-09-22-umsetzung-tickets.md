# Umsetzung: Service Desk (`tickets/`) — Ops-Console-Runde 2026-09-22

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-tickets.md`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md` (1.1, 2.2–2.5).
Dateihoheit eingehalten: geändert wurden ausschließlich `tickets/*` (außer `lib/customers-sync.js`
und `lib/stack-events.js` — beide nur gelesen), dazu `docs/module/tickets.md`, dieser Bericht und
die Screenshots unter `docs/plans/qa/tickets/` (beides im Auftrag ausdrücklich genannt).

**Tests: 239 von 239 grün** (`<node22> --test "test/*.test.js"`), davon 212 bestehende unverändert
grün, 27 neu. Eine bestehende Zusicherung musste angepasst werden, siehe Abschnitt 11.

---

## 1. Interne Endpunkte (Vertrag 2.2)

Neue Datei **`tickets/lib/console.js`** (Logik ohne Express, damit ohne laufenden Server prüfbar),
verdrahtet in `tickets/server.js` vor der App-eigenen Internal-Auth-Sperre.

| Endpunkt | Inhalt |
|---|---|
| `GET /api/internal/attention` | offene Tickets mit Handlungsbedarf, **höchstens ein Element je Ticket** |
| `GET /api/internal/search?q=&limit=` | Tickets (`type:"ticket"`) und Verträge (`type:"contract"`), `q` ≥ 2 Zeichen, `limit` ≤ 20 |
| `GET /api/internal/customers/:centralId/summary` | erweitert um `kind` je Element |

**Regeln der Attention Queue** (Rangfolge = Reihenfolge, die dringlichste gewinnt):

| Regel | severity | `since` |
|---|---|---|
| SLA-Frist überschritten | `critical` | überschrittene Frist |
| laufende SLA-Frist < 2 h | `warning` | Anlage |
| seit > 1 h niemandem zugewiesen | `warning` | Anlage |
| wartet > 3 Tage auf den Kunden | `info` | letzte Änderung |
| heute fällig (`due_at`) | `info` | Fälligkeit |

`owner` = Anzeigename des Zuständigen (aus `users_seen`), `action` = „Ticket öffnen".
Bewusste Abweichung vom wörtlichen Auftragstext: statt fünf möglicher Elemente je Ticket gibt es
**eins**. Ein überfälliges, unzugewiesenes, heute fälliges Ticket stünde sonst dreimal
untereinander in derselben Warteschlange — die Queue soll Arbeit zeigen, nicht Regeln.

**`summary` mit `kind`**: bis zu fünf offene Tickets einzeln (`ticket`, Status als Wort, `severity`
bei verletzter/bald fälliger Frist), die drei Zähler als `count`, jeder aktive Vertrag mit
Restkontingent als `contract` („8,8 h übrig" bzw. „2,0 h über Kontingent").

**Fehlersemantik**: alle drei antworten **404** bei falschem Header, fehlendem Header, fehlendem
`CUSTOMERS_INTERNAL_SECRET` und unbekannter `central_id` — nie 403, nie unterscheidbar. Getestet
ist außerdem, dass gesetzte `X-Authentik-*`-Header allein nicht durchkommen.

**Aufrufer-Kontext**: `X-Console-Actor`/`X-Console-Groups` werden gelesen und protokolliert, mehr
nicht — tickets hat keine feinere Sichtbarkeit als „darf die App sehen" (so im Auftrag vorgegeben).

**Kein Datenabfluss**: in `attention`/`search`/`summary` stehen keine Beschreibungen, keine
Melder-Adressen, keine Kommentare. Zwei Tests prüfen das gegen einen Beschreibungstext und eine
Kontaktadresse im Bestand.

**URLs** sind absolut (`PUBLIC_BASE_URL`) und tragen `?customer=<centralId>` als uuid. Ein Kunde
ohne zentrale Kennung bekommt **keinen** Parameter statt einer lokalen Zahl.

## 2. Deep-Links (Architektur Z5)

`tickets/public/app.js`: `customerParamRaw()` liest `?customer=` **aus beiden Quellen** — dem
Query-Teil hinter dem Hash (Cockpit-Kacheln) und `location.search` (so hängt die App-Shell ihn an).
`resolveCustomerParam()` erkennt eine uuid (36 Zeichen, Bindestrich-Muster) und löst sie über
`central_id` aus der bereits vorhandenen Kundenliste auf (`customerRow.centralId`, also **kein**
neuer Endpunkt `/api/customers/by-central/:id` nötig); eine reine Zahl bleibt die lokale Kennung.
Eine uuid ohne lokalen Treffer setzt **keinen** Filter statt eines falschen.

Wirkt in `#/tickets`, `#/contracts`, `#/report` und `#/new`. Die `summary`-URLs liefern nur noch
uuid. Auf `stack:customer` setzt die Liste den Kundenfilter; steht derselbe Kunde schon drin,
passiert nichts.

**Zusatz aus dem Auftrag — `#/new`**: `customer=<uuid|id>`, `title=<Text>`, `source=<…>` belegen das
Anlegen-Formular vor. Die Adresse wird danach auf `#/tickets` zurückgesetzt, damit ein Neuladen
nicht erneut den Dialog öffnet; darunter steht bereits die auf den Kunden gefilterte Liste, die
nach „Abbrechen" stehen bleibt. `source` zeigt eine Herkunftszeile („Vorbelegt aus Monitoring …
angelegt wird das Ticket erst mit ‚Ticket anlegen'") und setzt bei `monitoring`/`status` die
Kategorie „Störung".
**Bewusste Grenze**: die Spalte `tickets.source` bleibt `intern`. Sie beschreibt, wie das Ticket
technisch entstand (Oberfläche, Formular, E-Mail, Wartungsplan) — es *ist* ein internes Ticket,
das ein Mensch in dieser Oberfläche abgeschickt hat. Wer den Link geschickt hat, steht in der
Herkunftszeile, nicht in einer Datenspalte, die sonst ihre Bedeutung verlöre.

Live geprüft (alle vier Formen, isolierter Browser): uuid im Hash, uuid vor dem Rautezeichen,
unbekannte uuid → „Alle Kunden", lokale Zahl → derselbe Kunde; `stack:customer` ebenfalls.

## 3. Reiter

Sichtbar sind jetzt **fünf**: Übersicht, Tickets, Board, Verträge und der Sammelreiter
**Verwaltung** mit Pillen-Unternavigation (`.tabs.is-pills`): Kunden, Leistungsnachweis, Berichte,
Einstellungen. „Einstellungen" (der bisherige Admin-Bereich) erscheint nur für Administratoren —
der Sammelreiter selbst aber für alle, denn Kundenpflege und Leistungsnachweis sind keine
Admin-Aufgaben. Vorher war der ganze Reiter admin-only und wurde für alle anderen aus dem Markup
entfernt.

Die alten Adressen `#/customers`, `#/report`, `#/stats`, `#/admin` **bleiben gültig** und öffnen den
Sammelreiter mit der passenden Pille (keine Weiterleitung, keine kaputten Lesezeichen).
`#/verwaltung` öffnet den zuletzt benutzten Unterpunkt.

**Mobil < 640 px**: eine Lösung, konsequent — die Reiterleiste wird zum waagerechten Scroller
(`.tabs-scroll`, `scroll-snap`) mit sichtbarem Rand rechts (Verlauf aus der Hintergrundfarbe), kein
`<select>`. Begründung: die Reiter bleiben als Reiter bedienbar und behalten ihre
Pfeiltastennavigation; ein Auswahlmenü hätte beides gegen einen zweiten Bedienschritt getauscht.

## 4. Filterleiste und gespeicherte Ansichten

Sichtbar: **Status, Kunde, Zuständig, Suche**. „Weitere Filter" (`aria-expanded`) klappt ein Panel
mit **Priorität, Tag, Kategorie, Vertrag, Quelle, Zeitraum (angelegt ab/bis), Sortierung und
Richtung** auf; der Knopf trägt die Zahl der aktiven weiteren Filter. Jeder davon erscheint als
entfernbarer Chip unter der Leiste. „Zurücksetzen" räumt alles ab.

Serverseitig ergänzt (`GET /api/tickets`): `contractId`, `source`, `from`/`to` (Anlagezeitraum als
Tag) sowie die vier Filter der gespeicherten Ansichten: `unassigned=1`, `sla=verletzt|bald_faellig`,
`dueToday=1`, `unbilled=1`. Sie mussten in SQL, weil die Liste seitenweise blättert — nachträglich
im Browser zu filtern hätte die Seitenzahlen gebrochen. `sla=` spiegelt `lib/sla.js` für offene
Tickets (`verletzt`: eine Frist ohne Erledigung in der Vergangenheit; `bald_faellig`: Restzeit der
laufenden Frist unter 25 % der Gesamtzeit).

**Gespeicherte Ansichten** als Chip-Reihe über der Leiste: Meine offenen · Nicht zugewiesen · SLA
kritisch · Wartet auf Kunde · Heute fällig · Gelöst, nicht abgerechnet.
„Gelöst, nicht abgerechnet" = gelöst **und** mit abrechenbarer Zeitbuchung daran: eine
Rechnungsexport-Marke gibt es an `time_entries` nicht (Spalten: `billable`, `worked_on`,
`contract_id` — keine Export-/Rechnungskennung), also gilt der im Auftrag vorgesehene Ersatz. Kommt
die Marke später, ändert sich genau eine Bedingung in `server.js`.

Eigene Ansichten (Name + Filter) gehen an `PUT /api/console/prefs` → `savedFilters.tickets`. Ist
die Console-API auf dem Host nicht da (404 oder kein Netz), fällt die Ansicht auf den lokalen
Browserspeicher zurück **und sagt das** („nur in diesem Browser gespeichert" neben der Chip-Reihe,
und in der Rückmeldung nach dem Speichern). Live geprüft: ohne Kundenstamm greift der Fallback,
der Hinweis steht da, der Chip erscheint.

Die Kennzahl-Kacheln der Übersicht sind jetzt echte Filter (`#/tickets?sla=verletzt`,
`?open=1&unassigned=1`, …) statt eines ungefilterten Sprungs in die Liste.

## 5. Tabelle (Frontend-Befund 5)

- `<caption class="sr-only">` und `scope="col"` in **allen 16 Tabellen** der App (Ticketliste,
  Arbeitszeit, Kunden, Verträge, Leistungsnachweis ×2, Berichte ×5, Einstellungen ×5). Leere
  Aktionsspalten-Köpfe haben jetzt `<span class="sr-only">Aktionen</span>` — axe meldete sie als
  `empty-table-header`.
- Erste Zelle ist ein nativer Link (`.row-link`); `tabindex` und der eigene Enter/Leertaste-Handler
  auf der `<tr>` sind **weg**. Strg-Klick, mittlere Maustaste und „In neuem Tab öffnen"
  funktionieren jetzt; ein Screenreader liest einen benannten Link statt einer namenlosen Zeile.
  Der Zeilenklick bleibt als Delegation an den Link erhalten (auch für Browser ohne `:has()`).
- **Spaltenwahl**: Menü „Spalten & Dichte" mit Kästchen. Kernspalten (Nr., Titel, Status) sind fest;
  Kategorie und Quelle sind neu und standardmäßig aus. **Dichte**: Umschalter „Kompakte
  Darstellung" → `.data-table.is-compact`. Beides je Browser im lokalen Speicher, jeder Zugriff in
  try/catch (privates Fenster darf die Liste nicht zerlegen).
- **Mobil < 640 px**: `.data-table.is-cards` aus `shared/tokens.css` mit `data-label` je Zelle. In
  der Karte stehen sechs Felder (Nr., Titel, Kunde, Status, Priorität, SLA-Rest), die übrigen
  tragen `col-desk` und sind dort ausgeblendet. Der Titel bricht in der Karte vollständig um statt
  mit „…" zu enden. Kein zweites Markup, keine doppelten Links, kein Neuzeichnen beim Drehen.
- **Bulk-Bar**: vor jeder Massenaktion ein Bestätigungsdialog, der die Zahl **und** die genaue
  Änderung nennt („3 Tickets sind betroffen: Status → Offen. Die Änderung wird sofort wirksam.").
  Die Obergrenze von 200 (`LIMITS.bulkTickets`) war serverseitig schon da; der Client prüft sie
  jetzt vorher und sagt es, statt in eine Serverfehlermeldung zu laufen.

## 6. Ticketakte

- **Kopf zusammengeführt** (`.facts-grid`): Kunde (Link in die Kundenakte von `customers`, sobald
  es eine `central_id` gibt, sonst in die lokale Pflegeliste), Gerät, Vertrag mit Restkontingent,
  SLA-Rest — vorher an drei Stellen verteilt.
- **Aktionshierarchie**: genau eine `.btn-primary` („Lösen", solange offen); sekundär Zeit messen /
  Beobachten / Bearbeiten als `.btn-ghost`; kritisch im „⋯"-Menü mit Trennlinie: „Aus Ticket
  dokumentieren", „Runbook empfehlen", darunter abgesetzt „Zusammenführen …" (in Rot).
- **Zusammenführen**: neuer Endpunkt `GET /api/tickets/:id/merge-preview?targetId=` zählt ohne
  jede Änderung, was wandern würde (Kommentare, Zeiteinträge samt Minuten, Anhänge, Tags,
  Beobachter, Kundenwechsel ja/nein). Die Vorschau erscheint im Dialog, sobald die Zielnummer
  steht; danach folgt eine Bestätigung, die Objekt und Auswirkung benennt und sagt, dass es nicht
  rückgängig zu machen ist.
- **Auto-Save-Anzeige** (`.autosave-status`) am Status-Kasten: „Speichert …" / „Gespeichert hh:mm" /
  „Nicht gespeichert" für Statuswechsel, Zuständigkeit und Priorität.
- **Kommentarentwurf** je Ticket im lokalen Speicher, 800 ms nach der letzten Eingabe. Beim Öffnen
  wird er mit sichtbarem Hinweis wiederhergestellt („Entwurf verwerfen" räumt ihn weg); nach dem
  Speichern des Kommentars verschwindet er. Live geprüft inklusive Navigation dazwischen.
- **Verlauf getrennt**: Chip-Reihe „Alles / Technische Aktivität / Kundenkommunikation". Der
  Verlauf mischt jetzt Ereignisse **und** Kommentare: öffentliche Kommentare und E-Mails zählen zur
  Kundenkommunikation, interne Notizen und alle technischen Ereignisse zur Aktivität.
- **Karte „Passendes Wissen"** bleibt stehen (sie trägt auch die beiden Übergaben) und sagt, ob
  nichts gefunden wurde bzw. `know` nicht angebunden ist, statt stumm zu verschwinden.
- **Übergaben mit genau den vereinbarten Parametern** (live geprüft):
  `https://know.<domain>/?customer=<uuid>&title=<Titel>&fromTicket=<Nummer>` und
  `https://runbooks.<domain>/#/runs?customer=<uuid>`. Der Hostname kommt immer aus
  `window.stack.url()` (Bauregel 1), ohne links.js gibt es schlicht keinen Link.

## 7. Assistent (Vertrag 2.4)

`GET /api/assistant/profile` liefert Titel „Service-Desk-Assistent", Einleitung, Platzhalter, die
fünf geforderten Beispiele und acht `capabilities` mit `risk`. Ein Test hält Profil und Umsetzung
zusammen: jede Fähigkeit im Profil ist umgesetzt, jede umgesetzte steht im Profil.

Neu umgesetzt (alle lesend, Antwort sofort als Text, keine Bestätigungskarte):

| Fähigkeit | Umsetzung |
|---|---|
| `summarize_ticket` | zweiter Modellaufruf mit eigener Systemanweisung, Kontext = **nur dieses Ticket** |
| `draft_reply` | Antwortentwurf; die Antwort sagt ausdrücklich „gesendet wurde nichts" |
| `draft_knowledge` | Entwurf mit „Titel:"-Zeile + fertiger `know`-Link (`title`/`fromTicket`/`customer`) |
| `suggest_runbook` | **kein Modellaufruf** — tickets kennt keinen Runbook-Katalog und rät nicht, sondern verweist auf die Runbooks des Kunden |
| `find_similar` | Datenbanksuche, ohne Modell |

Die drei schreibenden Aktionen (Ticket anlegen, Status setzen, Zeit erfassen) bleiben
propose-then-confirm über die feste Aktionstabelle.

**Keine Kundendaten außerhalb des Tickets**: bei den lesenden Fähigkeiten geht nur das eine Ticket
an die API (Nummer, Titel, Beschreibung, Status, Priorität, Kategorie, Kundenname, Melder-Name,
Kommentare) — **ohne** Melder-Adresse, ohne Kundenverzeichnis, ohne Fremdtickets. Ein Test prüft
die tatsächlich gesendete Nachricht gegen `customerId=` und `ticketId=` (die Marker des
Routing-Kontexts).

**Audit**: das Widget sendet beim Bestätigen `X-Via-Assistant`; tickets schreibt das in den Verlauf
(Statuswechsel als eigener Eintrag `assistant`, Zeitbuchung als Feld im `time_added`-Eintrag).

Nebenbefund und behoben: die vorhandene Textnormalisierung (`text()`) entfernt Steuerzeichen
**inklusive Zeilenumbrüchen** — für einen Antwortentwurf mit Absätzen unbrauchbar. Für Fließtext
gibt es jetzt `plain()`, das nur die übrigen Steuerzeichen entfernt.

## 8. Ereignisse (Vertrag 2.3)

`tickets/lib/stack-events.js` lag beim Abschluss vor (Customers-Agent, 08:18). Der Emitter wird
trotzdem über `try { require(…) } catch {}` geladen: fehlt die Datei oder das Secret, läuft tickets
unverändert weiter und meldet nichts.

| Ereignis | Auslöser |
|---|---|
| `ticket.created` | jede Anlage (Oberfläche, Formular, E-Mail, Wartungsplan) |
| `ticket.closed` | Statuswechsel auf **geschlossen** |
| `ticket.sla_at_risk` | laufende Frist unter 2 h oder überschritten — **einmal je Ticket** |

`ticket.closed` bewusst nur beim Schließen: „gelöst" ist im Service Desk noch ein offener Zustand —
eine Antwort des Melders per E-Mail öffnet das Ticket automatisch wieder (`lib/mail-inbound.js`).
Ein Ereignis „geschlossen", das sich Minuten später widerruft, wäre in einer Zeitleiste falsch.

`customer_id` = `central_id`; `data` trägt nur Nummer, Titel (auf 120 Zeichen gekürzt), Priorität
und Status — keine Beschreibung, keine Melderdaten (getestet).

**Neu: SLA-Wache** im bestehenden Minutenjob (`runSlaWatch`). Als Sperre gegen Wiederholung dient
der Verlauf selbst — ein Eintrag `sla_at_risk` je Ticket. Damit braucht es weder eine neue Spalte
noch eine Migration, und der Grund steht sichtbar am Ticket. `start()` des Emitters legt die
Outbox-Tabelle an und läuft fire-and-forget: ein nicht erreichbarer Kundenstamm darf den Start des
Dienstes nicht aufhalten, die Ereignisse warten in der Outbox.

## 9. Sicherheit und Aktionen (Sicherheitsbericht 4)

| Befund | Umsetzung |
|---|---|
| „Zeitbuchung löschen ist abrechnungsrelevant, kein Papierkorb" | Bestätigung nennt **Minuten, Tag und Mitarbeiter**; das Löschen steht danach als `time_deleted` im Verlauf (mit Minuten, abrechenbar, Tag, ursprünglicher Autor). Auch das **Anlegen** wird jetzt als `time_added` protokolliert — vorher stand eine Zeitbuchung nirgends im Verlauf. |
| „Massenaktion: keine Mengenobergrenze erkennbar" | Die Grenze von 200 war in `LIMITS.bulkTickets` vorhanden und greift serverseitig; der Client prüft sie jetzt vorher und nennt sie. |
| „Kein Modul zeigt vor einer Massenaktion, wie viele Objekte betroffen sind" | Bestätigungsdialog mit Anzahl **und** konkreter Änderung. |
| „Zusammenführen: nicht umkehrbar" | Vorschau-Endpunkt + Bestätigung mit Objekt und Auswirkung. |
| Shell-Markup (Vertrag 2.5) | Skip-Link als erstes Element, `<main id="main">`, `<nav aria-label="Kontoaktionen">`, `/shared/app-shell.css` nach `links.js`, `/shared/app-shell.js` vor dem Assistenten-Widget. |
| Hart codierte Farben `styles.css:183,199,303` | `#fff` → `var(--accent-contrast)`; zweimal `var(--shadow-2, 0 8px 24px rgb(0 0 0 / 18%))` → `var(--shadow-lg)`. Keine hart codierte Farbe mehr in `tickets/public/styles.css`. |

**Nicht umgesetzt, weil es die Aktion nicht gibt**: „Ticket löschen". `tickets/server.js` hat keine
Route `DELETE /api/tickets/:id` — Tickets werden geschlossen oder zusammengeführt, nie gelöscht.
Das „⋯"-Menü enthält deshalb kein „Löschen". (Der Sicherheitsbericht führt „Ticket löschen /
Zeit löschen" in einer Zeile; belegt ist nur das Löschen von Zeitbuchungen, `server.js:1896`.)

## 10. Prüfung

Der geteilte Playwright-MCP-Browser wurde parallel von anderen Agenten benutzt und wechselte
mitten in der Prüfung die Registerkarte (belegbar: Auswertungen kamen von `:9000`/`:8601` zurück).
Geprüft wurde deshalb in einem **eigenen, isolierten Browser** (puppeteer-core aus der globalen
pa11y-Installation, Chromium aus dem Playwright-Cache), Dev-Proxy auf 8902 → tickets auf 3900 mit
Demo-Seed.

**Funktional geprüft** (jeweils gegen die laufende Oberfläche):
Reiterleiste und Pillen für alle fünf Adressen · Pfeiltastennavigation der Reiter (roving
tabindex, ArrowRight wechselt) · Skip-Link ist das erste fokussierbare Element und zeigt auf ein
vorhandenes `#main` · gespeicherte Ansicht setzt Filter und Chip · Chip entfernen · „Weitere
Filter" mit `aria-expanded` · Spaltenwahl und Dichte samt Speicherung · Massenaktion-Bestätigung ·
Ansicht speichern mit localStorage-Fallback und Hinweis · `#/new` mit allen drei Parametern ·
Kommentarentwurf über eine Navigation hinweg · Verlaufsfilter · Deep-Links in vier Varianten ·
`stack:customer` · Übergabelinks zu know und runbooks.

**Themen und Breiten**: hell und dunkel × 390/768/1366 für Liste, Ticketakte, Verwaltung und Board.
Screenshots (28 Stück) unter **`docs/plans/qa/tickets/`**, zusätzlich `karten-*-390.png`
(Kartenansicht) und `filter-offen-*-390.png` (aufgeklapptes Panel). Kein waagerechtes Scrollen der
Seite bei 390 px.

**axe-core 4.13** auf Liste, Ticketakte, Verwaltung (1366) und Liste mobil (390), je hell und
dunkel: **0 Verstöße** in allen acht Kombinationen nach den Korrekturen.

## 11. Angepasste bestehende Zusicherung

`tickets/test/customers-sync.test.js`, Test „summary: unbekannte central_id liefert 404, bekannte
liefert Zahlen mit Deep-Links": die Zusicherungen `typeof item.value === "number"` und
`item.url ~ /\?customer=\d+/` beschreiben den **alten** Vertrag. Beide widersprechen dem neuen
(Vertrag 2.2: `kind` je Element, `value` auch als Text, Deep-Link mit uuid). Der Test prüft jetzt
`kind`, einen vorhandenen `value` und die zentrale Kennung im Deep-Link. Das ist die einzige
Änderung an einem bestehenden Test; die übrigen 211 liefen unverändert durch.

## 12. Neue Tests (27)

- `test/console.test.js` (14): Auth/404-Semantik aller drei Endpunkte, keine Auswertung von
  `X-Authentik-*`, Attention-Regeln und Rangfolge, ein Element je Ticket, keine Beschreibungstexte
  und keine Kontaktadressen in der Antwort, `owner` als Anzeigename, Suche über Tickets und
  Verträge mit Limit, `summary` mit `kind` und uuid-Deep-Links, Assistenten-Profil, die sechs neuen
  Listenfilter, Merge-Vorschau (und dass sie nichts ändert), Audit beim Löschen und Anlegen einer
  Zeitbuchung, `X-Via-Assistant` im Verlauf, SLA-Wache genau einmal je Ticket.
- `test/assistant-read.test.js` (7): jede lesende Fähigkeit, der eingeschränkte Modellkontext,
  Absätze im Antwortentwurf, Ablehnung erfundener Ticketnummern, Profil ↔ Umsetzung.
  Eigene Datei, weil sich die Bremse des Assistenten-Endpunkts (15 Aufrufe je Minute) sonst mit
  `test/assistant.test.js` teilt und die Tests am Limit gescheitert wären.
- `test/events.test.js` (6): Outbox-Tabelle, `ticket.created` mit zentraler Kennung und ohne
  Beschreibung, Titelkürzung auf 120 Zeichen, `ticket.closed` nur beim Schließen, `sla_at_risk`
  einmal je Ticket, und dass ein nicht erreichbarer Kundenstamm nichts blockiert.

## 13. Geänderte Dateien

```
tickets/lib/console.js              NEU  interne Endpunkte (attention/search/summary)
tickets/lib/assistant.js            Profil, fünf lesende Fähigkeiten, ticketbezogener Kontext, plain()
tickets/server.js                   Endpunkte, Listenfilter, Merge-Vorschau, Audit, Events, SLA-Wache
tickets/public/index.html           Skip-Link, main#main, nav aria-label, app-shell, fünf Reiter
tickets/public/app.js               Routing/Deep-Links, Filterleiste, Ansichten, Tabelle, Ticketakte
tickets/public/styles.css           Tokens statt Farben, Reiter-Scroller, Panel, Menüs, Kopf-Fakten
tickets/test/console.test.js        NEU
tickets/test/assistant-read.test.js NEU
tickets/test/events.test.js         NEU
tickets/test/customers-sync.test.js summary-Zusicherung an Vertrag 2.2 angepasst
docs/module/tickets.md              Ansichten, Adressen, Filter, Endpunkte, Assistent, Ereignisse
docs/plans/qa/tickets/*.png         28 Screenshots
```

`tickets/Dockerfile` brauchte keine Änderung: `COPY lib ./lib` nimmt `lib/console.js` mit, neue
Top-Level-Dateien gibt es nicht.

---

## Korrekturrunde 1 (nach Review 1)

Quellen: `docs/plans/2026-09-22-review1-fachlogik.md`, `…-review1-frontend.md`,
`…-review1-sicherheit.md`. **Tests danach: 243 von 243 grün** (239 + 4 neue), axe-core weiterhin
0 Verstöße in allen acht Theme/Breiten-Kombinationen, Screenshots neu erzeugt.

| Befund | Schwere | Umsetzung |
|---|---|---|
| **Fachlogik 2** | P1 | `owner` ist jetzt der **Benutzername** (oder `null`), der Anzeigename steht in `ownerName`. Vorher stand „Anna Schmidt" in `owner`, die Console verglich es mit `a.schmidt` — „Meine Arbeit" war im Betrieb immer leer. `tickets/lib/console.js`; Test umgestellt und um den Null-Fall erweitert. |
| **Fachlogik 7** | P2 | `emitTicketEvent("ticket.created", …)` liegt jetzt **in** der `db.transaction`-Hülle der Ticketanlage (`tickets/server.js`, `createTicket`). `ticket.closed` war über `setStatus` bereits transaktional — alle drei Aufrufer (PATCH, Massenaktion, Zusammenführen) laufen in einer Transaktion, nachgeprüft. Neuer Test misst `db.inTransaction` zum Zeitpunkt des Emits für beide Ereignisse. |
| **Fachlogik 10** | P2 | `summaryItems` pusht jetzt **erst die drei Zähler**, dann bis zu **drei** (statt fünf) Tickets, dann die Verträge. Das Cockpit kappt bei acht Elementen (`customers/lib/cockpit.js`); vorher fiel „Aktive Verträge" immer heraus und von den Verträgen blieb höchstens einer. Neuer Test mit drei Verträgen prüft, was in den ersten acht Elementen ankommt. |
| **Fachlogik 11** | P2 | Neue Regel `faellig_ueberfaellig` (`warning`), eingehängt vor `wartet_kunde`. Ein Ticket mit überschrittenem Fälligkeitsdatum, aber gesetzten und eingehaltenen SLA-Fristen, fiel vorher komplett aus der Attention Queue — „heute fällig" war sichtbar, „seit drei Tagen überfällig" nicht. `since` ist die Fälligkeit. Eigener Test. |
| **Fachlogik 17** | P3 | `%`, `_` und `\` aus der Sucheingabe werden maskiert, alle LIKE-Klauseln haben `ESCAPE '\'`. Vorher lieferte die Eingabe `%%` die gesamte Trefferliste. Test prüft `%%`, `D_ucker` und einen Titel, der die Zeichen wörtlich enthält. |
| **Frontend B10** | P2 | Die eigene Fokusbehandlung in `openDialog` ist durch `window.stackDialog.trap/release` ersetzt, `<script src="/shared/dialog.js" data-stack-dialog>` ergänzt. `shared/dialog.js` kennt bewusst nur eine Ebene — diese App öffnet an einer Stelle zwei (Zusammenführen → Bestätigung), deshalb führt `openDialog` einen kleinen Stapel und hängt die Falle beim Schließen der oberen Ebene wieder an die darunter. Der App-eigene Escape-Zuhörer bleibt nur als Notbehelf, falls `dialog.js` nicht geladen ist. |
| **Frontend B19** | P3 | „← Dashboard" aus `tickets/public/index.html` entfernt — die Shell bringt „Übersicht" mit `aria-current` mit, und der Knopf kostete genau den Platz, um den `fitNav()` kämpft. |
| **Frontend B20** | P3 | Der Zeilenklick-Zuhörer samt `wireTicketRows` ist entfernt: `.row-link::after` spannt die Fläche, das Klickziel ist immer schon der `<a>`. **Vorher empirisch geprüft, nicht nur geglaubt** — `document.elementFromPoint` auf der Kundenspalte liefert `a.row-link`, und der Klick navigiert bei 1366 px wie bei 390 px (Kartenansicht); ein Klick auf das Auswahlkästchen wählt aus, ohne zu navigieren. |

**Geprüft und nicht betroffen**: Frontend B1 (`.row-link` ohne Bezugsrahmen) betrifft `status`, das
den Link in ein `<th>` setzt — tickets setzt ihn in ein `<td>`, `tr` ist nachweislich
`position: relative`. Der Sicherheitsbericht führt `tickets/lib/console.js` und die internen Routen
ausschließlich unter „Geprüft und in Ordnung" (timing-sichere Vergleiche, 404-Semantik, keine
Geheimnisse); kein Befund mit tickets-Pfad.

**Live nachgeprüft** (isolierter Browser, Dev-Proxy 8903): Fokusfalle aktiv beim Öffnen, Fokus im
Dialog, Escape schließt und gibt den Fokus an den Öffner zurück; zwei Ebenen (Merge-Vorschau →
Bestätigung) mit Falle auf der oberen, erstes Escape kehrt in die untere zurück, zweites schließt
alles und löst die Falle; Zeilenklick und Auswahlkästchen in beiden Breiten; keine Seitenfehler
außer den erwarteten `/api/console/*`-404 ohne laufenden Kundenstamm.

---

## Fix-Pass 2 (nach Review 2)

**Tests: 244 von 244 grün** (243 + 1 neuer).

| Befund | Umsetzung |
|---|---|
| **D7** (`…-review2-backend.md`) | `runAnlageAutomations(ticketId, now)` läuft jetzt **innerhalb** der Anlage-Transaktion, der Emit steht danach ganz am Ende. Vorher trug `ticket.created` Priorität und Status von **vor** der Regel. Die Regeln sind rein synchron (nur Schreibzugriffe auf dieselbe Datenbank, eigenes try/catch, Benachrichtigungen werden als `notices` zurückgegeben und erst danach versendet) — das Hineinziehen ändert weder Reihenfolge noch Fehlerverhalten. Neuer Test: eine `anlage`-Regel hebt die Priorität auf „kritisch", das Ereignis muss „kritisch" melden. |
| **E3** (`…-review2-frontend.md`) | `.data-table .select-cell` bekommt `position: relative; z-index: 1` (`tickets/public/styles.css`). Die Anhebung in `shared/tokens.css` fasst nur `:where(button, input, select, a:not(.row-link))`, also das Kästchen — das Zellenpolster ringsum lag nach dem Wegfall des Zeilen-Zuhörers (B20) unter `.row-link::after` und navigierte beim Danebentippen. Live geprüft bei 1366 und 390 px: Klick ins Zellenpolster liefert `elementFromPoint` = `select-cell` und navigiert nicht, das Kästchen wählt weiterhin aus, eine normale Zelle öffnet weiterhin das Ticket. |

## Wünsche an andere Bereiche

**1. Shell/Design — Kontrast der Zustands-Badges im hellen Thema** (`shared/tokens.css`).
axe misst bei 12 px:

| Klasse | Vordergrund | Hintergrund | Verhältnis | Soll |
|---|---|---|---|---|
| `.badge-ok` | `#3f7d4e` | `#e6ece4` | **4,1 : 1** | 4,5 : 1 |
| `.badge-warn` | `#8a6400` | `#ede9dd` | **4,43 : 1** | 4,5 : 1 |
| `.badge-danger` | `#dc2626` | `#f5e3e0` | **3,89 : 1** | 4,5 : 1 |

Das ist kein tickets-Problem (dieselben Badges stehen in jeder App) und kein Informationsverlust —
jeder Badge trägt ein Zeichen und ein Wort (`✓`, `!`, `✕`, `↓`, `↑`). Es fällt nur knapp durch und
tauchte in meinen Läufen **datenabhängig** auf: solange eine SLA-Restzeit gerade so einen
`badge-ok` erzeugt, meldet axe den Verstoß, sonst nicht. Vorschlag: die drei Vordergrundwerte im
hellen Thema um eine Stufe abdunkeln (bei 12 px reicht Fettschrift nicht — die Schwelle für „großen
Text" liegt bei 18,66 px fett). Im dunklen Thema ist alles sauber.

**2. Orchestrator/Shell — `/shared/app-shell.css` und `/shared/app-shell.js`** sind laut Vertrag 2.5
eingebunden und lagen beim Abschluss vor. Falls ein Host sie nicht ausliefert, entstehen zwei 404
je Seitenaufruf; die App läuft dann trotzdem (die Shell ist optional, die Reiter der App sind
unabhängig davon).

**3. Customers — `/api/console/prefs`.** Die gespeicherten Ansichten schreiben
`{ savedFilters: { tickets: [{ name, query }] } }`; `query` ist die Abfragezeichenkette der
Ticketliste (z. B. `status=wartet_kunde&sort=updated&dir=desc`), also ein reiner Textwert ohne
Struktur, die der Kundenstamm kennen müsste. Ein `PUT` mit Teilobjekt muss `savedFilters` mergen,
nicht ersetzen — sonst löschen sich die Module gegenseitig die Ansichten.

**4. Know — Composer-Parameter.** tickets ruft
`https://know.<domain>/?customer=<uuid>&title=<Titel>&fromTicket=<Ticketnummer>` auf (Nummer, nicht
lokale ID, weil sie im Text auftaucht: „aus T-1003"). Live geprüft, der Link steht an zwei Stellen
(„⋯"-Menü und Wissens-Karte).

**5. Runbooks — Kundenfilter.** tickets verlinkt `https://runbooks.<domain>/#/runs?customer=<uuid>`.
Der Architekturbericht notiert für runbooks den abweichenden Parameternamen `customerId`; der Link
folgt der neuen Konvention `customer=` (Z5), runbooks muss sie also akzeptieren.

**6. Status — Ticket aus einem Alarm anlegen.** Die im UX-Konzept vorgesehene Alarmkarte kann
`https://tickets.<domain>/#/new?customer=<uuid>&title=<Alarmtext>&source=monitoring` öffnen; das
Formular ist dann vorbelegt und nennt die Herkunft. Angelegt wird erst nach dem Absenden durch
einen Menschen — status braucht kein Schreibrecht in tickets.

**7. Customers/Console — Vertrag 2.1 um `ownerName` ergänzen.** `AttentionItem` trägt jetzt
`owner` (Benutzername oder `null`) **und** `ownerName` (Anzeigename oder `null`). `mine=1` muss
gegen `owner` filtern; die Oberfläche zeigt `ownerName`, ersatzweise `owner`. Der Review-Vorschlag
lautete umgekehrt (`ownerUsername` neu, `owner` bleibt Anzeigename) — die hier umgesetzte Fassung
kommt vom Orchestrator und ist die, die `customers/lib/console/attention.js:77` heute schon
erwartet. **status liefert weiterhin den Anzeigenamen in `owner`** (`status/lib/attention.js:280`)
und muss dieselbe Umstellung machen, sonst bleibt „Meine Arbeit" dort leer.

**8. Shell — `measureHeader is not defined`.** Während der Korrekturrunde warf
`shared/app-shell.js` auf jeder tickets-Seite einmal diesen Fehler (Funktionsdeklaration bei
`:803`, Aufruf in `fitNav()` bei `:819`). Beim Nachmessen kurz darauf war er weg — vermutlich ein
Zwischenstand der Datei. Nur zur Sicherheit vermerkt, damit es jemand gegenprüft.

**9. Shell/Design — E3 besser zentral lösen.** Der Fix liegt bei mir in `tickets/public/styles.css`,
weil `shared/*` nicht meine Dateihoheit ist. Der Vorschlag aus Review 2 deckt jede Liste mit
Auswahlspalte auf einmal ab und wäre der bessere Ort — `shared/tokens.css:1800`:
`… :where(.select-cell, button, input, select, a:not(.row-link)) { position: relative; z-index: 1; }`.
Kommt er, kann die lokale Regel in tickets wieder entfallen.

**10. QA — Prüfumgebung.** Der geteilte Playwright-MCP-Browser ist bei parallel laufenden Agenten
nicht verlässlich (Registerkarten werden gegenseitig übernommen). Ein isolierter Browser je Agent
(puppeteer-core + Chromium aus dem Playwright-Cache) hat hier zuverlässig funktioniert; das Skript
liegt unter dem Scratchpad und kann bei Bedarf in `scripts/dev/` wandern.

## Offen

- **Eigene gespeicherte Ansichten serverseitig**: der Weg über `/api/console/prefs` ist gebaut und
  wird benutzt, konnte aber nur gegen die 404-Antwort geprüft werden (lokal läuft kein
  Kundenstamm). Der Fallback greift und meldet sich; der Erfolgspfad braucht einen Test auf
  Staging, sobald das Caddy-Snippet `console_api` steht.
- **`attention`/`search` im Zusammenspiel**: beide sind mit Unit-Tests gegen die echte Datenbank
  geprüft, aber noch nie vom Kundenstamm-Fan-out aufgerufen worden. Das Zeitbudget von 3 s je App
  liegt auf der Aufruferseite.
- **Ereignisversand**: die Outbox füllt sich nachweislich, der Versand an
  `POST /api/internal/events` konnte lokal nicht geprüft werden (kein Kundenstamm). Auf Staging
  einmal `status()` des Emitters ansehen (`pending`/`dead`/`lastError`).
- **`code-simplifier`** wurde nicht laufen gelassen: der Rahmen verbietet Agentenketten
  („Keine weiteren Agenten starten").
