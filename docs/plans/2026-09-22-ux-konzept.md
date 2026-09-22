# UX-Konzept: EMHA Operations Console (Analysephase)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-analyse-ux.md`. Rahmen: `docs/superpowers/plans/
2026-09-22-ops-console-agent-rahmen.md`. Nur Code gelesen, nichts verändert. Bleibt innerhalb des
bestehenden Designsystems (`shared/tokens.css`, `shared/design.html`) — keine neuen Farben, keine
neue Schrift, kein neuer Grundaufbau.

Legende in den Tabellen: **bestehend** = Klasse/Komponente existiert schon in `tokens.css` oder
`design.html` und wird nur neu zusammengesetzt. **neu** = Komponente gibt es noch nicht, muss von
Frontend/A11y-Engineer bzw. Umsetzungsphase gebaut werden.

---

## 0. Ausgangsbefunde bestätigt (mit Zeilenangaben)

| Befund aus dem Nutzerauftrag | Bestätigung im Code |
|---|---|
| Dashboard: 15 gleichgewichtete Kacheln | `dashboard/index.html:135-240` — 15× `<a class="module">` (customers…emergency), alle mit derselben `.module`-Klasse, keine Gruppierung, keine Größen-/Farbunterschiede. Fußzeile bestätigt die Zahl: `dashboard/index.html:243` „15 Module aktiv“. `dashboard/app.js:1-5` begründet die flache Anordnung sogar explizit gegen eine fachliche Gruppierung. |
| Kein Kundenkontext auf der Startseite | `dashboard/app.js` (91 Zeilen komplett) kennt keinen Kunden — nur Modul-Suche und „Zuletzt verwendet“ (lokal, `localStorage`). `dashboard/index.html` hat keinen Kundenchip. |
| Know-Überladung: Erfassung dominiert die Suche | `know/public/index.html:44-109` — Composer-Karte „+ Neuen Eintrag erfassen“ (`<h2>` Zeile 46) steht **vor** dem Such-Abschnitt (`know/public/index.html:111-133`) im DOM und ist eine volle `.composer.card` mit Textarea, Vorlage, Werkzeuge-Menü. Kein `<details>` mehr im Markup — passt zur Notiz, dass ein Einklappen am 2026-09-14 zurückgenommen wurde. |
| 8 Ticket-Tabs | `tickets/public/app.js:341` `const TABS = ["overview","tickets","board","customers","contracts","report","stats","admin"]` (8 Einträge). Beschriftungen in `tickets/public/index.html:51-60`: Übersicht, Tickets, Board, Kunden, Verträge, Leistungsnachweis, Berichte, Verwaltung (Verwaltung per `class="tab-btn hidden"`, Zeile 60, nur für Admins sichtbar). |
| Kleine Touch-Ziele | `shared/tokens.css:932-950` `.chip` hat **keine** `min-height` (nur `padding: 0.25rem 0.7rem`, `font-size: var(--fs-xs)`) — im Gegensatz zu `.btn` mit explizitem `min-height: 44px` (`shared/tokens.css:661`, Kommentar „WCAG 2.5.8“). Dieselbe Lücke bei `know/public/styles.css:88-98` `.tag-chip` (`padding: 2px 8px`, `font-size: var(--fs-2xs)`) — deutlich unter 44×44. Filter-Chips, Tag-Wolken und Tag-Zeilen sind stackweit betroffen (auch `tickets/public/app.js` `.tag-chips` in der Ticketleiste, Zeile 1024-1032). |
| Backup-Heartbeat versteckt | `status/public/app.js:237-298` `renderOverview()`: Reihenfolge ist Stack-Dienste (Zeile 252) → Zertifikate (268) → **Backup & Speicher** (284, Backup als eine einzelne `.fact`-Zeile neben der Festplattenbelegung, Zeile 286) → Verfügbarkeit 7 Tage (292). Ein fehlgeschlagenes Backup erzeugt keinen eigenen Callout — nur „offene Störungen“ oben (Zeile 250) ist unabhängig davon gekoppelt an `/api/incidents/manual`, nicht an den Heartbeat-Zustand. |
| Assistent mit falschem Beispiel | `shared/assistant-widget.js:182`: Platzhalter fest verdrahtet: `placeholder="z.B. Kunde Musterbau, Port 8 im EG mit Switch Port 20 verbinden"`. Das ist ein doku-Schrank/Port-Beispiel, erscheint aber in **jeder** App, die den gemeinsamen Assistenten einbindet (z. B. `doku/public/index.html:61`) — in Apps ohne Schrank-Konzept (Tickets, Monitoring, Convert …) ergibt es keinen Sinn. Bestätigt die in Architektur-Hypothese Punkt 7 vorgesehene Lösung (`/api/assistant/profile` je Modul). |

---

## 1. App-Shell

### Kopfzeile Desktop (≥ 880px)

Bestehende Basis: `.app-header` (`shared/tokens.css:1247-1263`, `height: 56px`, `justify-content:
space-between`, sticky). Heute: Marke links, `nav` rechts mit Theme-Toggle + Kontomenü. Neu
eingefügt wird ein mittlerer Navigationsblock zwischen Marke und der bestehenden `nav`.

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│ emha   Übersicht  Kunden  Service Desk  Dokumentation  Monitoring  Runbooks  Wissen   ⋯ Toolbox ▾  │
│                                                     [👤 Musterbau GmbH · K-1042 ▾] [🔍 Suche  ⌘K] [☾] [👤▾] │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

(In einer Zeile, wenn Platz reicht — die 7 Kernbereiche sind kurze Wörter, Toolbox ist ein
Menü-Knopf, kein eigener Reiter.)

- **Marke**: bleibt `.brand` (`shared/tokens.css:1264-1282`) — unverändert.
- **Nav, 7 Kernbereiche** (bestehend `.app-header nav`-Container, neue `<a>`-Liste darin):
  Übersicht (→ dashboard), Kunden (→ customers), Service Desk (→ tickets), Dokumentation (→ doku,
  Bezeichnung bewusst „Dokumentation“ statt „doku/RMM“ — Fachbegriff, kein Produktname),
  Monitoring (→ status), Runbooks (→ runbooks), Wissen (→ know). Aktiver Bereich: das `<html
  data-app="…">`-Attribut jeder Seite bestimmt, welcher Link `aria-current="page"` bekommt —
  gleiches Muster wie `.brand [aria-current="page"]` (`shared/tokens.css:1282`), neu auf die
  Kernbereichs-Links angewendet.
- **Toolbox-Menü**: `.account-dropdown` wiederverwendet (`shared/tokens.css:1301-1332`, ist schon
  das Muster für Kontomenü) für lookup, pass, share, speak, convert, labels, go, sites, profile (9
  Einträge, sekundäre Werkzeuge). Label „Werkzeuge“ mit demselben Drei-Punkte-Icon wie know's
  Werkzeuge-Menü (`know/public/index.html:48-50`, bereits `.account-menu`/`.account-dropdown`) —
  **bestehend**, nur der Aufhänger im Shell-Header ist neu.
- **Kundenchip**: **neu**, aber baut auf `.chip[aria-pressed]` (`shared/tokens.css:932-949`) auf.
  Drei Zustände:
  - *Kein Kunde aktiv*: Ghost-Chip „Kunde wählen“ (Lupe/Personen-Icon, `border: 1px dashed
    var(--border)` ähnlich `.module.placeholder`, `dashboard/index.html`-Stil).
  - *Kunde aktiv*: gefüllter Chip wie `.chip[aria-pressed="true"]` mit Name + Kundennummer
    („Musterbau GmbH · K-1042“), Pfeil für Menü.
  - *Kunde nicht im Modul* (z. B. auf pass/convert/speak, die keinen Kundenbezug kennen): Chip
    bleibt sichtbar, aber `opacity: 0.6`, `cursor: default`, `title="In diesem Werkzeug ohne
    Kundenbezug"` — er verschwindet nicht, weil der Kunde sonst unbemerkt „verloren“ wirkt.
- **Suche/⌘K**: Icon-Button (`.icon-btn`, bestehend) öffnet die Command Palette (Abschnitt 2).
  Text „Suche  Ctrl+K“ ab Tablet-Breite sichtbar, darunter nur Icon.
- **Theme, Konto**: unverändert (`#theme-toggle`, `.account-menu`).
- **Skip-Link**: **neu**, `<a class="sr-only-focusable" href="#main">Zum Hauptinhalt</a>` als
  erstes Element im `<body>`, vor `.app-header` — `.sr-only` gibt es (Designvorlage nennt es unter
  „Barrierefreiheit“, `shared/design.html:514`), die Fokus-sichtbar-Variante (`sr-only` + zeigt sich
  bei `:focus`) ist **neu** in `tokens.css` zu ergänzen.

### Tablet (≈ 640–880px)

Nav-Beschriftungen weichen Icons mit `aria-label` + Tooltip (7 Icons bleiben in der Kopfzeile,
sparen Platz); Kundenchip zeigt nur die Kundennummer statt vollem Namen; Toolbox/Suche/Theme/Konto
bleiben wie Desktop. Fällt die Zeile trotzdem um, greift dieselbe Wrap-Regel wie heute
(`shared/tokens.css:1339-1346`, `@media (max-width: 640px)`).

### Mobil (< 640px)

```
┌───────────────────────────────┐
│ emha              ☰   [👤▾]    │
├───────────────────────────────┤
│ 👤 Musterbau GmbH · K-1042  ▾  │   ← Kundenchip, volle Breite, unter der Kopfzeile
└───────────────────────────────┘
```

Hamburger (`.icon-btn`) öffnet ein Sheet von unten (**neu**, ähnliche Mechanik wie
`.account-dropdown`, aber `position: fixed; bottom:0; width:100%; max-height:80vh` mit
Fokusfalle) mit der Nav als vertikale Liste (7 Kernbereiche + Toolbox als eigener Abschnitt mit
den 9 Werkzeugen darunter, keine zweite Ebene). Suche/⌘K wird im Sheet zum ersten Eintrag
(„Suchen…“), da Ctrl+K auf Touch nicht greift. Der Kundenchip liegt **außerhalb** des Sheets, direkt
unter dem `.app-header`, damit er sichtbar bleibt, während man durchs Menü blättert.

### Kundenchip-Menü (Schnellaktionen)

`.account-dropdown` wiederverwendet, geöffnet vom Kundenchip:

```
Musterbau GmbH · K-1042
──────────────────────────
Ticket anlegen
Geräte
Dokumentation
Runbook starten
Monitoring
Zugangsdaten                (nur mit Berechtigung sichtbar)
──────────────────────────
Kunde wechseln
Kunde entfernen
```

Jeder Eintrag ist ein Deep-Link nach dem bestehenden Muster `?customer=<centralId>` (Rahmen Punkt
4) auf die jeweilige App; „Zugangsdaten“ öffnet doku direkt auf den entsprechenden Bereich und wird
serverseitig weggelassen (nicht nur versteckt), wenn der Nutzer dort keine Berechtigung hat — sonst
verrät die bloße Sichtbarkeit des Menüpunkts, dass es Zugangsdaten gibt.

---

## 2. Command Palette

Dialog nach dem bestehenden `.dialog-card`-Muster (`shared/tokens.css:1148-1160`,
`role="dialog" aria-modal="true"`), aber **neu** in der Größe (breiter, oben mittig statt zentriert)
und mit Ergebnisliste. Fokusfalle wie in `know/public/app.js:630-658`
(`getFocusable`/`makeDialogKeydownHandler`) — dieses Muster existiert schon exakt einmal im Code
und sollte als gemeinsame Funktion nach `shared/` wandern statt ein drittes Mal geschrieben zu
werden (Wunsch an Frontend/A11y-Engineer, siehe eigener Abschnitt unten).

```
┌──────────────────────────────────────────────────────────┐
│ 🔍  Suchen: Kunde, Ticket, Gerät, Dokument, Runbook …     │
├──────────────────────────────────────────────────────────┤
│ KUNDEN                                                    │
│   Musterbau GmbH · K-1042                                 │
│ TICKETS                                                    │
│   T-1024  Drucker im EG druckt nicht         Musterbau     │
│ GERÄTE                                                     │
│   sw-core-01  192.168.10.2                    Musterbau    │
│ DOKUMENTATION                                               │
│   VLAN-Übersicht Musterbau                                 │
│ RUNBOOKS                                                    │
│   Onboarding — Max Mustermann (läuft)                      │
│ WISSEN                                                      │
│   3CX SIP-Trunk registriert sich nicht                     │
│ MONITORE                                                     │
│   sw-core-01 offline seit 4 Min.                            │
│ AKTIONEN                                                     │
│   + Neues Ticket für Musterbau GmbH                         │
│   + Neuer Kunde                                              │
│ MODULE                                                        │
│   → lookup   → pass   → convert                              │
├──────────────────────────────────────────────────────────┤
│ ↑↓ navigieren   ↵ öffnen   Esc schließen                    │
└──────────────────────────────────────────────────────────┘
```

- **Gruppen** in fester Reihenfolge, wie im Auftrag genannt: Kunden, Tickets, Geräte, Doku,
  Runbooks, Wissen, Monitore, Aktionen, Module. Eine Gruppe erscheint nur, wenn sie Treffer hat;
  „Aktionen“ und „Module“ erscheinen auch ohne Eingabe (Schnellzugriff), alle anderen erst ab 2
  Zeichen.
- **Tastatur**: `Ctrl+K`/`⌘K` öffnet von überall (wie das bestehende `/`-Muster auf dem Dashboard,
  `dashboard/app.js:83-90`, das dieselbe „nicht während man tippt“-Prüfung braucht), `↑↓` bewegt
  die Auswahl gruppenübergreifend, `Enter` öffnet, `Esc` schließt und gibt den Fokus zurück (wie
  `openDialog`, `customers/public/app.js:85-89`, das `opener.focus()` nach dem Schließen aufruft —
  dasselbe Muster hier verbindlich).
- **Aktiver Kunde**: ist ein Kunde im Kontext aktiv, sind Kunden-/Ticket-/Geräte-/Doku-Treffer
  standardmäßig auf ihn vorgefiltert, mit einer sichtbaren Zeile „Nur Musterbau GmbH — alle Kunden
  durchsuchen“ zum Aufheben.
- **Leerzustand**: „Noch nichts eingegeben — zuletzt geöffnet:“ + bis zu 5 Einträge aus
  `GET /api/console/prefs` (Rahmen Punkt 1).
- **Ladezustand**: `.skeleton-line` × 3 (bestehend, `shared/tokens.css:1203-1211`) statt der Liste,
  solange `/api/console/search` läuft.
- **Fehlerzustand**: eine Gruppe, deren App nicht erreichbar war, zeigt eine gedämpfte Zeile „Doku
  nicht erreichbar“ statt zu verschwinden — konsistent mit dem Cockpit-Verhalten
  (`customers/public/app.js:386` `is-down`).
- **Beispiele** (Auftrag nennt „Beispiele wie im Auftrag“ — aus den bestätigten Assistenten-Belegen
  oben abgeleitet, damit sie fachlich stimmen statt generisch zu sein): „Musterbau Drucker“,
  „T-1024“, „192.168.10.2“, „VLAN Musterbau“, „SIP-Trunk registriert sich nicht“.

---

## 3. Dashboard = Operations Console

Ersetzt die reine Kachelwand (`dashboard/index.html:118-240`) nicht komplett — die Toolbox-Module
bleiben erreichbar, aber die Attention Queue wird der neue Einstieg **oberhalb** des Rasters.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 42 Systeme gesund · 3 brauchen Aufmerksamkeit          [🔍 Suche]  [+Neu ▾]│
├──────────────────────────────────────────────────────────────────────────┤
│ MEINE ARBEIT (3)                                                          │
│ ● kritisch  Musterbau GmbH   sw-core-01        offline seit 4 Min.   →   │
│             Auswirkung: 12 Arbeitsplätze ohne Netz   Ticket anlegen      │
│ ! warnung   Beispiel-KG      Backup                seit 26 h kein Signal │
│             Auswirkung: kein aktuelles Restore möglich   Ansehen         │
│ i info      —                Zertifikat auth.emha.app  läuft in 9 Tagen ab│
├──────────────────────────────────────────────────────────────────────────┤
│ ZULETZT GEÖFFNETE KUNDEN            FAVORITEN                             │
│ Musterbau GmbH · Beispiel-KG · …    Service Desk · Dokumentation · …      │
├──────────────────────────────────────────────────────────────────────────┤
│ Kunden & Dokumentation   │ Service & Prozesse   │ Infrastruktur & Sicherh.│ Toolbox & Marketing │
│ Kunden  Dokumentation    │ Service Desk         │ Monitoring              │ lookup  pass  share  │
│                          │ Runbooks  Wissen     │ Emergency               │ speak convert labels │
│                          │                      │                         │ go  sites  profile   │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Attention Queue** — Kartenfelder je Zeile: `Priorität` (Zeichen + Wort, nicht nur Farbe —
  ●kritisch/!warnung/i info, analog zu `status-ok/status-warn/status-fail`,
  `shared/design.html:378-383`), `Kunde` (Link, leer bei internen Themen), `Objekt` (Typ + Name,
  verlinkt), `Problem` (Kurztext), `Alter` („seit 4 Min.“), `Auswirkung` (freier Text aus dem
  liefernden Modul, z. B. „12 Arbeitsplätze ohne Netz“), `Zuständig` (Name oder „nicht zugewiesen“),
  `Aktion` (ein Primärknopf, `.btn btn-primary btn-sm`, Text = Verb: „Ticket anlegen“, „Ansehen“,
  „Quittieren“). Baustein: **neu** `.attention-row` — ähnlich `.list-row` (`shared/tokens.css:
  803-819`) plus Prioritäts-Streifen links wie `.callout`/`.cockpit-tile`
  (`shared/tokens.css:825-834`, `customers/public/styles.css:37`), aber mit den zusätzlichen Feldern
  einer Tabellenzeile.
- **Zusammenfassung** „n Systeme gesund“ / „n brauchen Aufmerksamkeit“: eine Zeile über der Queue,
  kein KPI-Kachel-Grid — die Zahl selbst ist schon die Aussage, eine eigene Kachel dafür wäre
  Redundanz.
- **Meine Arbeit**: Teilmenge der Attention Queue, gefiltert auf `owner = ich`, eigener
  Abschnitts-Titel mit Zähler.
- **Zuletzt geöffnete Kunden**: `.chip`-Reihe wie das bestehende „Zuletzt verwendet“
  (`dashboard/index.html:130-133`, `.recent-list .chip`) — **bestehend**, nur der Inhalt wechselt
  von Modulen zu Kunden (Quelle: `GET /api/console/prefs`).
- **Favoriten**: gleiche Chip-Reihe, Module statt Kunden, vom Nutzer über einen Stern am Modul
  gepflegt (**neu**: Stern-Icon auf `.module`/Nav-Eintrag).
- **Modulgruppen**: die vier Gruppen aus dem Rahmen. Innerhalb jeder Gruppe bleibt `.module`
  (`dashboard/index.html:54-90`) unverändert — nur das Grid bekommt vier benannte Abschnitte
  (`.section-label`, bestehend, `dashboard/index.html:131` bereits als Muster für „Zuletzt
  verwendet“) statt eines einzigen `.module-grid`.
- **Toolbox kompakt**: die 9 Werkzeuge (lookup, pass, share, speak, convert, labels, go, sites,
  profile) als vierte Gruppe, kleiner dargestellt (`.module` mit reduziertem Padding oder direkt als
  `.chip`-Reihe — Entscheidungsvorschlag: Chip-Reihe, weil diese Werkzeuge selten der Einstiegspunkt
  sind und die Kachelgröße hier keine Zusatzinformation trägt).
- **Leerzustand** „Nichts wartet“: `.empty-state` (bestehend, `shared/tokens.css:1219-1230`) anstelle
  der Attention Queue, mit Haken-Icon statt des sonst genutzten „leer“-Symbols — positiv formuliert:
  „Nichts wartet auf Sie. Alle Module melden sich fehlerfrei.“
- **Fehlerzustand** „App nicht erreichbar“: einzelne Zeilen in der Queue fallen nicht weg, sondern
  ein Hinweis-Callout (`.callout callout-warn`, bestehend) über der Queue „Dokumentation antwortet
  nicht — Ergebnisse können unvollständig sein“, damit ein Ausfall nicht als „alles gut“
  missverstanden wird (Timeout-Verhalten aus Architektur-Hypothese Punkt 1: 3 s, Ausfall =
  degradiert, nie Gesamtfehler).

---

## 4. Kunden-Cockpit (`customers` `#/kunden/:id`)

### Heute

`customers/public/app.js:321-326` zeigt eine Karte „In den Werkzeugen“ mit `#cockpit-body`, gefüllt
von `loadCockpit()` (Zeile 370-390) über `GET /api/customers/:id/cockpit`. Ergebnis ist ein flaches
`.cockpit-grid` (`customers/public/styles.css:34-42`): eine Kachel pro App (`.cockpit-tile`) mit
einer eigenen, undifferenzierten `<ul>` aus `{label, value, url}`-Zeilen — keine Kategorien, keine
Priorisierung, ein nicht erreichbares Modul zeigt nur „✕ nicht erreichbar“
(`customers/public/app.js:386`). Der Rest der Kundenakte (Stammdaten, Ansprechpartner,
Änderungsprotokoll) ist bereits gut strukturiert (`.facts`, `.list-row`, `.timeline`,
`customers/public/app.js:290-334`).

### Zielaufteilung

```
┌─ Musterbau GmbH · K-1042 ──────────────────────────────────── Bearbeiten │ ⋯ ─┐
│ Stammdaten │ Ansprechpartner │  ⚠ 1 Risiko: Backup seit 26 h ohne Signal      │
├──────────────────────────────────────────────────────────────────────────────┤
│ TICKETS (2 offen)        │ GERÄTE (18, 1 offline)   │ ALARME (1 aktiv)       │
│  T-1024 Drucker EG  hoch │  sw-core-01  ✕ offline    │  Backup: 26h kein Sig.│
│  T-1019 VPN wartet       │  17 weitere ✓             │  → Monitoring         │
│  → Service Desk          │  → Dokumentation          │                       │
├──────────────────────────────────────────────────────────────────────────────┤
│ BACKUP                   │ LIZENZEN (Ablauf)         │ RUNBOOKS               │
│  ✕ seit 26h kein Signal  │  M365 · 12 läuft in 9 Tg. │  Onboarding läuft (3/7)│
│  → Monitoring            │  → Dokumentation          │  → Runbooks            │
├──────────────────────────────────────────────────────────────────────────────┤
│ ÄNDERUNGEN (Protokoll)   │ TECHNIKER                 │ VERTRÄGE               │
│  … (bestehend, .timeline)│  M. Häberle zuständig      │  Wartungsvertrag 8h/Mo │
├──────────────────────────────────────────────────────────────────────────────┤
│ TIMELINE (Phase C — Ereignisbasis)                                            │
│  09:14  Ticket T-1024 angelegt · Service Desk                                 │
│  gestern  Backup-Alarm ausgelöst · Monitoring                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

| Kachel | Heute schon Daten? | Quelle | Neuer Endpunkt nötig? |
|---|---|---|---|
| Risiken (Kopfzeile-Callout) | nein, muss aus mehreren Quellen aggregiert werden | Tickets kritisch, Alarme, Backup, Lizenzablauf | ja — Ableitung aus den unten stehenden Summaries, kein eigener Endpunkt |
| Tickets | ja, indirekt über Cockpit-Tile | `tickets` `/api/internal/customers/:id/summary` (Rahmen Zeile 66) | Feldschema erweitern: `kind:"ticket"`, `priority`, `status` statt generischem `{label,value}` |
| Geräte | ja | `doku` Summary | gleiche Erweiterung nötig (Gerät online/offline als eigenes Feld statt Fließtext) |
| Alarme | teilweise (Cockpit-Tile „status“) | `status` Summary | ja — heute liefert `status` vermutlich nur Zahl „X Monitore“, kein einzelner aktiver Alarm mit Titel |
| Backup | nein, im heutigen Cockpit nicht sichtbar (nur in status/public/app.js:284-289 sichtbar, nicht im Kundenkontext) | `status` (Heartbeat je Kunde, falls je Kunde vergeben) | ja, sofern Backups pro Kunde und nicht nur stackweit laufen — zu klären mit Lead Architect |
| Lizenzen | ja (doku „Abläufe“, `doku/public/app.js:661` Nav-Eintrag „Abläufe (Assets, Lizenzen, Zugangsdaten)“) | `doku` Summary | Feld `kind:"license"` mit Ablaufdatum statt Fließtext |
| Runbooks | ja (`runbooks` hat eigene Kunden-Zuordnung, `renderCustomers`, `runbooks/public/app.js:1067`) | `runbooks` Summary | ja — Summary-Endpunkt existiert vermutlich noch nicht für Runbooks (in Rahmen-Apps-Liste steht `runbooks` unter neuen Modulen mit Policy `return True`, aber Cockpit-Integration nicht explizit erwähnt) |
| Änderungen | ja, vollständig | `customers` selbst, `data.changes` (`customers/public/app.js:330-332`) | nein, bestehend |
| Techniker | teilweise (`assigneeName` in Tickets, kein eigenes Feld „zuständiger Techniker je Kunde“) | neu zu definieren | ja, sofern gewünscht — sonst aus Tickets/Runbooks abgeleitet anzeigen |
| Verträge | ja (`tickets` `renderContracts`, `tickets/public/app.js:1614`) | `tickets` Summary | Feld `kind:"contract"` |
| Timeline | nein, erst mit Rahmen Punkt 6 (Ereignisbasis) möglich | `customers` `events`-Tabelle (Phase C) | ja, komplett neu — **Phase C**, siehe Priorisierung |

Baustein-Empfehlung: `.cockpit-tile` bleibt die äußere Karte (bestehend), aber der Inhalt pro
Kachel wechselt von generischer `<ul>` auf ein typisiertes Mini-Format — pro `kind` ein passendes
bestehendes Element (`.badge` für Status, `.mono` für IP/Seriennummer, `.status-fail`/`.status-ok`
für Alarme) statt reinem Text. Das ist **kein** neuer CSS-Baustein, nur eine Konvention im
JSON-Schema der Summary-Antworten (Wunsch an Lead Architect/Backend).

---

## 5. Know

### Ziel: Suche+Ergebnisse zuerst, Erfassung sichtbar aber sekundär

```
┌──────────────────────────────────────────────────────────────────┐
│ 🔍 Suche nach Fehlercode, Gerät, Symptom …      [Kategorie ▾][Kunde▾]│
│ Mit KI fragen                                                       │
│ #3CX (42)  #VPN (18)  #Drucker (11)  … Weitere Tags ▾                │
│ Aktive Filter: [Kategorie: Netzwerk ✕] [Kunde: Musterbau ✕]         │
│ Gespeicherte Suchen: [Meine offenen Lücken ▾]                       │
├──────────────────────────────────────────────────────────────────┤
│ Ergebnisse (24)                                                     │
│ 3CX SIP-Trunk registriert sich nicht        Netzwerk · vor 3 Tagen  │
│ „…der Trunk meldet REGISTER failed, meistens liegt es an…“         │
│ #3CX #SIP  · 2 Verknüpfungen · ⚠ Prüfung fällig                    │
│ 👍 12 hilfreich                                                     │
├──────────────────────────────────────────────────────────────────┤
│ ＋ Neuen Eintrag erfassen                                    ▾      │  ← schmale Zeile, siehe unten
└──────────────────────────────────────────────────────────────────┘
```

**Composer-Lösung** (Auftrag verlangt ausdrücklich: sichtbar, nicht dominant, kein `<details>`,
weil das am 2026-09-14 zurückgenommen wurde — vermutlich weil `<details>` beim Tippen mitten im
Formular unerwartet zuklappt oder sich für Screenreader schlecht ankündigt): eine schmale,
**immer sichtbare** Zeile („＋ Neuen Eintrag erfassen“) unterhalb der Ergebnisliste, gebaut aus
`.card` + `.toolbar` (beide bestehend) statt `<details>`. Klick/Fokus **ersetzt den Inhalt der
Zeile durch den vollen Composer** (heutiges `.composer.card`-Markup, `know/public/index.html:
44-109`, unverändert übernommen) — kein Ein-/Ausklappen einer verschachtelten Struktur, sondern ein
Umschalten des Panels, damit ein Screenreader nichts „zuklappt“, während man mittendrin schreibt.
Der Composer bleibt offen, solange `raw-input` nicht leer ist (dieselbe Prüfung wie der bestehende
`beforeunload`/Navigationsschutz, falls vorhanden — sonst **neu** zu ergänzen) und schließt sich
erst nach „Speichern“ oder explizitem „Abbrechen“ (bestehende Knöpfe, `know/public/index.html:
104-107`) wieder zur schmalen Zeile.

- **Tag-Chips**: häufige Tags direkt sichtbar (`renderTagCloud`, `know/public/app.js:250-262`,
  bestehend, `TAG_CLOUD_LIMIT`), „Weitere“ öffnet den Rest in einem Overlay/Popover (**neu** —
  heute ist die Wolke schlicht auf die ersten N begrenzt, ohne Zugriff auf den Rest).
- **Filtergruppen**: Kategorie/Kunde bleiben Selects (bestehend, `know/public/index.html:116-123`);
  „Aktive Filter als Chips“ mit ✕ zum Entfernen ist **neu** (heute nur in den Selects sichtbar, kein
  Rückkanal als Chip-Zeile).
- **Gespeicherte Suchen**: **neu**, Speicherort `GET/PUT /api/console/prefs` (Rahmen Punkt 1) oder
  ein know-eigener Endpunkt, je nach Architekturentscheid.
- **Treffer-Snippets**: bestehend, `renderSnippet()` (`know/public/app.js:518`, aufgerufen in
  `renderResults`, Zeile 615).
- **Verknüpfungen**: bestehend, `renderLinkRows()` (`know/public/app.js:526`).
- **Veraltet-Kennzeichen**: bestehend, `reviewOverdue`-Banner (`know/public/app.js:683-694`,
  „Prüfung überfällig“) — in der Ergebniszeile heute vermutlich nicht sichtbar, nur im Detail;
  Vorschlag: kleines `⚠ Prüfung fällig` (`.badge badge-warn`, bestehend) auch in `renderResults()`
  ergänzen, statt es erst beim Öffnen zu zeigen.
- **Hilfreich-Feedback**: existiert als „Kritisches Feedback“-Werkzeug
  (`know/public/index.html:57`, `renderResults` zeigt es heute nicht pro Treffer) — ein
  Daumen-Zähler in der Ergebniszeile ist **neu** in der Listendarstellung (Datenmodell vermutlich
  schon da, da „Kritisches Feedback“ als Sammelansicht existiert).

---

## 6. Tickets

### Tab-Reduktion

Heute 8 (`tickets/public/app.js:341`, Labels `tickets/public/index.html:51-60`): Übersicht,
Tickets, Board, Kunden, Verträge, Leistungsnachweis, Berichte, Verwaltung (admin-only).

**Bleiben sichtbar (4)**: Übersicht, Tickets, Board, Verträge. Begründung: Übersicht/Tickets/Board
sind die täglichen Arbeitsansichten; Verträge bleiben sichtbar, weil SLA und Kontingent (`t.contract`
in der Ticketakte, `tickets/public/app.js:1149-1150`) laufend gegen sie geprüft werden und ein Klick
dorthin ein häufiger Nebenpfad ist, kein Verwaltungsvorgang.

**Wandert unter „Verwaltung“ (Sammelreiter, Pillen-Unternavigation `.tabs.is-pills`, bestehend,
`shared/tokens.css:891-906`)**: Kunden (redundant zum globalen Shell-Nav-Punkt „Kunden“, der jetzt
auf die zentrale `customers`-App zeigt — die lokale Ticket-Kundenliste bleibt als Pflegeansicht
bestehen, ist aber kein täglicher Weg mehr), Leistungsnachweis (monatlicher, kein täglicher
Vorgang), Berichte (Auswertung, kein täglicher Vorgang), die bisherige Admin-Ansicht (Kategorien,
Tags, Vorlagen, Wartungspläne, Automatisierung, SLA-Standardwerte, E-Mail-Konto, Signatur —
`tickets/public/app.js:2074-2228`, acht Unterabschnitte, passt inhaltlich zu „Verwaltung“).

Ergebnis: 4 primäre Reiter + 1 Sammelreiter „Verwaltung“ = 5 sichtbare Top-Level-Reiter, exakt im
vom Auftrag genannten Zielkorridor 4–5.

### Filterleiste

Heute in einer Zeile: Status, Kunde, Zuständig, Priorität, Tag, Suche, Sortierung, Richtung,
Zurücksetzen — 9 Bedienelemente (`tickets/public/app.js:534-553`). Ziel:

```
[Status ▾] [Kunde ▾] [Zuständig ▾] [🔍 Suche]                    Weitere Filter ▾   ⟳ Zurücksetzen
```

„Weitere Filter“ (`.btn btn-ghost btn-sm`, bestehend) klappt Priorität, Tag, Sortierung und
Richtung in ein Popover/Panel darunter — dieselbe vier Felder bleiben erhalten, nur nicht mehr alle
permanent in der ersten Zeile. Baustein für das Panel: **neu** (ein `.filter-bar` mit
ausklappbarem zweiten Bereich existiert noch nicht).

### Gespeicherte Ansichten

**Neu**, 6 Einträge (aus dem Nutzerauftrag übernommen — dort nicht im gelesenen Rahmen-Dokument
enthalten, deshalb hier aus den bereits vorhandenen Dashboard-Kennzahlen abgeleitet, die exakt
diese Fälle schon zählen, `tickets/public/app.js:496-503` `dash.slaViolated`, `dash.mine`,
`dash.overdue`):

1. Meine offenen
2. Unzugewiesen
3. SLA verletzt
4. Heute fällig
5. Wartet auf Kundenantwort
6. Kritisch (Priorität „kritisch“, offen)

Als Chip-Reihe über der Filterleiste (`.chips`, bestehend) — ein Klick setzt `ticketFilter` direkt
(dieselbe Variable, `tickets/public/app.js:558-570`, nur mit vordefinierten Werten statt
Formulareingabe).

### Mobil-Karten, Spaltenwahl, Dichte

- **Mobil-Karten**: `ticketTableHtml()` (`tickets/public/app.js:432-451`) unter ~640px durch eine
  Kartenliste ersetzen (`.list-row`-Variante mit Nr./Titel/Kunde/Status/Priorität/SLA-Rest
  gestapelt statt nebeneinander) — **neu**, da `.data-table` heute nur horizontal scrollt
  (`.table-wrap`, bestehend, aber kein Kartenmodus).
- **Spaltenwahl**: **neu** — ein „Spalten ▾“-Menü (`.account-dropdown`-Muster) mit Checkboxen für
  optionale Spalten (z. B. Kategorie, Tags ein/ausblendbar, Kern-Spalten Nr./Titel/Status fest).
- **Dichte**: **neu** — Umschalter „Kompakt/Komfortabel“ ändert `padding` in `.data-table td`
  (`shared/tokens.css:1033-1040`) über eine Modifier-Klasse `.data-table.is-compact`.

### Ticketdetail-Aufteilung & Aktionshierarchie

Bestehende Zwei-Spalten-Aufteilung bleibt (`.ticket-layout`, Hauptspalte mit Beschreibung, Status,
Checkliste, Verknüpfungen, Anhänge, Kommentare, Arbeitszeit; Seitenspalte `.facts` mit Kunde,
Vertrag, Kategorie, Quelle, Melder, `tickets/public/app.js:1034-1154`). Heute sind fast alle
Kopf-Aktionen `.btn-ghost` mit Umschaltzustand (`tickets/public/app.js:1019-1022`: Zeit messen,
Beobachten, Zusammenführen, Bearbeiten) — keine erkennbare Rangfolge.

**Neue Regel für dieses Modul**: primär = der nächste Schritt im Ticket-Lebenszyklus. Vorschlag: ein
`.btn-primary`-Knopf „Lösen“ (setzt Status auf `geloest`) erscheint im Kopf, solange das Ticket
offen ist, und ersetzt einen der heutigen `.status-btn`-Schaltflächen als hervorgehobene
Kurzform; sekundär bleiben Zeit messen/Beobachten/Bearbeiten als `.btn-ghost`; kritisch =
Zusammenführen (verändert Zuordnung dauerhaft) bekommt `.btn-danger`-artige Zurückhaltung oder
wandert in ein „⋯“-Overflow-Menü, weil es selten und riskant ist. „Kommentar speichern“ bleibt
`.btn-primary` innerhalb seines eigenen Formulars (bereits korrekt, Zeile 1118).

---

## 7. Monitoring

### Neue Reihenfolge

Heute (`status/public/app.js:249-298`): Stack-Dienste → Zertifikate → Backup & Speicher →
Verfügbarkeit. Ziel gemäß Auftrag:

```
1. ⚠ Offene Störungen (bestehend, Callout ganz oben — status/public/app.js:250, bleibt an erster Stelle)
2. Störungen → betroffene Kunden      (neu: Verknüpfung Alarm ↔ Kunde, heute nicht vorhanden)
3. Backup & Heartbeat                  (neu: eigener Abschnitt statt eine Zeile unter „Backup & Speicher“)
4. Zertifikate & Domains                (bestehend, Zeile 268 + Domain-Monitoring aus status-Feature)
5. Gesund zusammengefasst               (neu: "N Dienste ohne Befund" statt Aufzählung aller gesunden Zeilen)
6. Details (Stack-Dienste, Verfügbarkeit 7 Tage)  (bestehend, Zeile 252 + 292, nach hinten verschoben)
```

Backup bekommt einen eigenen `.card`-Abschnitt mit Alarmkarte statt einer `.fact`-Zeile
(`status/public/app.js:284-289`), weil ein 26 Stunden altes Backup-Signal ein eigenständiges,
kritisches Ereignis ist und nicht neben der Festplattenbelegung mitläuft.

### Alarmkarte-Felder

```
┌─ ✕ sw-core-01 offline ──────────────────────────────────────────┐
│ Alter: seit 4 Min.        Letzte erfolgreiche Prüfung: 08:41    │
│ Abhängig von: Backbone-Switch EG (auch offline)                 │
│ Wartungsfenster: keins aktiv                                     │
│ Zuständig: nicht zugewiesen                    [Übernehmen]      │
│ [Quittieren]  [Eskalieren]  [Ticket anlegen]                     │
└────────────────────────────────────────────────────────────────┘
```

Baustein: **neu**, `.alert-card` — Kombination aus `.card` (bestehend) + `.facts` (bestehend) für
Alter/letzte Prüfung/Wartungsfenster/Zuständig, plus einer neuen Aktionsreihe. Felder im Detail:

- **Alter**: seit wann der Zustand `down`/`warn` anhält (heute nur `lastDetail`-Text, kein
  strukturiertes Alter — `status/public/app.js:260`).
- **Letzte erfolgreiche Prüfung**: **neu** — heute zeigt `state.lastDetail` nur den aktuellen
  Zustand, kein Zeitstempel des letzten guten Werts.
- **Abhängigkeiten**: **neu** — heute keine Modellierung „dieser Alarm hängt von jenem ab“ (die
  Rahmen-Architektur nennt das nicht explizit; ohne sie erzeugt ein Stromausfall an einem Standort
  eine Flut unabhängig wirkender Alarme statt eines gebündelten).
- **Wartungsfenster**: bestehend als Datenmodell (`renderMaintenance`, `status/public/app.js:1137`),
  aber heute nicht mit einem einzelnen Alarm verknüpft angezeigt — **neu** ist nur die Verknüpfung
  in der Alarmkarte.
- **Zuständig, Quittieren, Eskalation, Ticket**: **neu** — heute hat `status` kein
  Zuweisungs-/Quittierungs-Konzept; „Ticket anlegen“ wäre ein Deep-Link in `tickets` mit
  vorausgefüllten Feldern (Kunde, Titel, Quelle=Monitoring).

---

## 8. Runbook-Arbeitsmodus

Die bestehende Struktur ist schon nah am Ziel: `runbooks/public/app.js:590-618` (`stepItemHtml`)
zeigt pro Schritt Checkbox, Titel, Nummer, Beschreibung (`<details>`, bewusst hier passend, weil es
eine optionale Zusatzinfo ist, kein Formular mitten im Schreiben), Nachweis
(`stepProofHtml`, Zeile 578-582: „✓ Erledigt von … am …“ bzw. „→ Übersprungen … Grund: …“),
Notizfeld mit Auto-Save-Status (`step-note-status`, Zeile 609-612), Überspringen mit Pflicht-Grund
bei Pflichtschritten (`openSkipDialog`, Zeile 747-777). Fortschrittsbalken bestehend
(`progressHtml`, Zeile 76-79, mit `role="progressbar"`).

**Was für einen echten „Arbeitsmodus“ fehlt** (heute zeigt `renderRunDetail`, Zeile 494-570, alle
Schritte auf einmal als Liste):

```
┌─ Onboarding — Max Mustermann · Musterbau GmbH ───────────────── 3 von 7 ─┐
│ ████████████░░░░░░░░░░░░░░  43 %                                         │
├───────────────────────────────────────────────────────────────────────┤
│ Schritt 4 von 7                                                          │
│ AD-Konto anlegen                                                          │
│ Vorlage: E-Mail-Adresse nach Schema vorname.nachname@musterbau.de         │
│ [Notiz …]                                                                 │
│ Auto-gespeichert 12:04                                                    │
│                                                                            │
│ [← Zurück]         [✓ Erledigt]  [Überspringen …]         [Weiter →]     │
└───────────────────────────────────────────────────────────────────────┘
```

- **Aktueller Schritt** groß, isoliert, statt in einer langen `<ol>` (`step-list`,
  `runbooks/public/app.js:553`) — **neu**: ein Einzelschritt-Modus als Alternative zur bestehenden
  Listenansicht, keine Ersetzung (auf Desktop bleibt die Liste sinnvoll für Übersicht/Sprung
  zwischen Schritten; der Arbeitsmodus ist vor allem für Mobil/„eine Aufgabe jetzt“ gedacht).
- **Vor/zurück**: **neu** — heute springt man nur über Checkbox-Klicks in der Liste, keine explizite
  Schritt-Navigation.
- **Fortschritt**: bestehend (`progressHtml`, s. o.), im Arbeitsmodus prominenter oben share.
- **Kunde/Objekt**: bestehend im Kopf des Durchlaufs (`renderRunDetail`, Titel-Zeile enthält
  vermutlich schon Kunde — zu verifizieren im Frontend/A11y-Befund, hier nicht im Detail gelesen).
- **Nachweis**: bestehend (`stepProofHtml`).
- **Skip-Begründung**: bestehend (`openSkipDialog`).
- **Auto-Save-Anzeige**: bestehend (`step-note-status`), im Arbeitsmodus näher am Notizfeld
  platzieren statt am Zeilenrand.
- **Mobil „eine Aufgabe jetzt“**: der Einzelschritt-Modus wird auf Mobil (< 640px) zur
  Standardansicht für laufende Durchläufe, die Listenansicht bleibt über einen Link „Alle Schritte“
  erreichbar.

---

## 9. Gemeinsame Zustandsmuster

| Zustand | Komponente | Textvorgabe (Beispiel) |
|---|---|---|
| Laden | `.loading-state` + `.skeleton-line`/`.skeleton-block` (**bestehend**, `shared/tokens.css:1203-1211`, überall schon im Einsatz) | `<span class="sr-only">Lädt {Objekt} …</span>` — Objekt immer benennen, nie nur „Lädt …“ |
| Leer (nichts angelegt) | `.empty-state` (**bestehend**, `shared/tokens.css:1219-1230`) | Titel sagt was fehlt, Text sagt wozu es gut ist, Knopf legt das erste Objekt an — Muster schon konsistent in customers/tickets/runbooks/status/know umgesetzt |
| Leer (Filter ohne Treffer) | `.empty-state` ohne Knopf | „Keine {Objekte} für diesen Filter“ + „Filter anpassen oder zurücksetzen“ |
| Fehler (App/Netz nicht erreichbar) | `.callout callout-warn` (**bestehend**) im Fließtext, nie ein leerer Bildschirm | „{Modul} antwortet nicht — Daten können unvollständig sein“ |
| Fehler (Formular) | `.field-error` + `aria-invalid` (**bestehend**, `shared/design.html:283-286`) | sagt was falsch ist und wie es zu beheben ist, nie „Fehler“ allein |
| Kritischer Zustand (Alarm, SLA verletzt) | `.badge badge-danger`/`.status-fail` (**bestehend**) + Zeichen `✕` | nie Farbe allein — vgl. Rahmen-Regel und `shared/design.html:148-153` |
| Warnung | `.badge badge-warn`/`.status-warn` (**bestehend**) + Zeichen `!` | |
| Nicht erreichbar/unbekannt | `.status-unknown`/`.dot.is-never` (**bestehend**) + Zeichen `–` | „nicht erreichbar“, nie leeres Feld |
| Degradiert (Teilausfall, Fan-out) | **neu** — es gibt noch kein Muster für „diese Ansicht zeigt nur 4 von 5 Quellen“ | Vorschlag: `.callout` ohne `-warn`/`-danger` (neutral) direkt unter dem Seitentitel |
| Erfolg nach Aktion | Toast/Statuszeile — heute uneinheitlich (`structure-status`, `char-count` u. ä. als freistehende `<span class="muted">`) | **neu zu vereinheitlichen**: eine gemeinsame `announce()`-Funktion (know hat sie schon, `know/public/app.js`, an `#live-status` gebunden, `know/public/index.html:42`) — Wunsch an Frontend/A11y-Engineer, das Muster als Shared-Helfer bereitzustellen |
| Massenauswahl aktiv | `.bulk-bar` (**bestehend**, nur in tickets, `tickets/public/app.js:601-607`) | „{n} {Objekte} ausgewählt“ |

---

## 10. Aktionshierarchie

**Regel**: pro Ansicht genau eine `.btn-primary` (bereits Designvorlagen-Regel,
`shared/design.html:264-269`) — die Console-Runde führt das konsequent auf Modulebene fort:

- **Primär** = der Schritt, der die Aufgabe voranbringt, für die die Ansicht existiert. Beispiele:
  Kunden anlegen (`new-customer-btn`, bereits primär), Ticket lösen (neu, s. Abschnitt 6), Schritt
  erledigen im Runbook-Arbeitsmodus (neu), Speichern in jedem Formular (bereits durchgehend
  `.btn-primary`).
- **Sekundär** = unterstützt die Aufgabe, ist aber nicht ihr Ziel: Bearbeiten, Filtern,
  Exportieren, Zeit messen, Beobachten — bleibt `.btn-ghost`.
- **Kritisch** = destruktiv oder schwer rückgängig zu machen: Löschen/Deaktivieren
  (bereits korrekt `.btn-danger`, z. B. `customers/public/app.js:286-287` „Deaktivieren“/„Jetzt
  endgültig löschen“), Zusammenführen (heute `.btn-ghost` trotz dauerhafter Wirkung — Wunsch:
  auf `.btn-danger`-artige Zurückhaltung oder Bestätigungsdialog wie `confirmDialog` konsequent
  vor jeder solchen Aktion, bereits Muster in customers/tickets vorhanden).

| Modul | Primär | Sekundär | Kritisch |
|---|---|---|---|
| customers | Kunde anlegen / Speichern | Bearbeiten, Tags ändern, CSV-Export | Deaktivieren, endgültig löschen, Zusammenführen |
| tickets (Liste) | Ticket anlegen | Filtern, Spaltenwahl, CSV | Massenlöschen (falls vorhanden) |
| tickets (Detail) | Lösen (neu) / Kommentar speichern | Zeit messen, Beobachten, Bearbeiten | Zusammenführen |
| know | Speichern (im Composer) | Strukturieren lassen, Suche, Export | Eintrag löschen |
| status | Quittieren (in Alarmkarte, neu) | Ansehen, Ticket anlegen | Monitor löschen |
| runbooks | Schritt erledigen | Notiz speichern, zurück/vor | Durchlauf abbrechen |
| doku | Speichern (Formular) | Export, Verknüpfen | Gerät/Schrank löschen |

---

## 11. Priorisierung

| Bereich | Phase | Aufwand | Abhängigkeiten |
|---|---|---|---|
| App-Shell (Nav, Kundenchip statisch, Toolbox-Menü) — läuft ohne API (Rahmen Punkt 3) | **A** | M | `shared/app-shell.js/.css`, keine Backend-Abhängigkeit für die Grundfunktion |
| Command Palette — Grundgerüst mit Modul-/Aktions-Gruppen ohne Live-Suche | **A** | M | App-Shell (Ctrl+K-Aufhänger) |
| Dashboard: 4 Modulgruppen statt flaches Raster (rein clientseitig) | **A** | S | keine |
| Know: Composer-Umschaltzeile statt permanenter Vollkarte | **A** | S | keine |
| Tickets: Tab-Reduktion (Kunden/Leistungsnachweis/Berichte/Admin unter „Verwaltung“) | **A** | S | keine |
| Tickets: Filterleiste „Weitere Filter“-Panel | **A** | S–M | neuer Baustein |
| Berührungsziele: `.chip`/`.tag-chip` auf 44px Höhe (stackweite CSS-Änderung) | **A** | S | Frontend/A11y-Befund bestätigt genaue Stellen |
| Assistent: `shared/assistant-widget.js` Platzhalter generisch statt doku-Beispiel | **A** | S | keine, reiner Fix vor der großen Profil-Lösung |
| Monitoring: Reihenfolge tauschen, Backup als eigener Abschnitt (ohne neue Alarmkarten-Felder) | **A** | S | keine |
| Runbook-Arbeitsmodus (Einzelschritt-Ansicht, Mobil zuerst) | **A/B** | M | bestehendes Datenmodell reicht, nur neue Ansicht |
| Console-API (`/api/console/nav`, `/attention`, `/search`, `/customers/:id/quick`, `/prefs`) | **B** | L | Lead Architect, Caddy-Snippet `console_api`, jede App braucht `/api/internal/attention` + `/api/internal/search` |
| Dashboard: echte Attention Queue (mit Live-Daten) | **B** | M | Console-API |
| Command Palette: Live-Suche über alle Module | **B** | M | Console-API `/search` |
| Kundenchip: aktiver Zustand, Cookie, Deep-Links aus jeder App | **B** | M | Console-API `/prefs`, jede App muss `?customer=`-Deep-Links konsequent unterstützen (heute nur teilweise) |
| Kunden-Cockpit: typisiertes Summary-Schema (`kind`-Feld je Kachel) | **B** | M | jede liefernde App passt ihre `/api/internal/customers/:id/summary` an |
| Assistent je Modul (`/api/assistant/profile`) | **B** | M | jedes Backend definiert eigenes Profil; know müsste dafür auf den gemeinsamen Widget-Mechanismus umgestellt werden (heute eigener FAB) |
| Monitoring: Alarmkarte mit Zuständig/Quittieren/Eskalation/Ticket-Verknüpfung | **B** | L | neues Datenmodell (Zuweisung, Quittierung), evtl. Abhängig von Ereignisbasis |
| Tickets: Mobil-Karten, Spaltenwahl, Dichte | **B** | M | keine harte Abhängigkeit, aber sinnvoll nach der Tab-/Filter-Reduktion |
| Ereignisbasis + Timeline im Cockpit | **C** | L | Rahmen Punkt 6, eigene Tabelle `events`, `stack-events.js`-Client in jeder App |
| Gespeicherte Ansichten/Suchen (Tickets + Know) | **B/C** | M | Console-API `/prefs` oder modul-eigene Tabelle |
| Alarm-Abhängigkeiten (Monitoring) | **C** | L | eigenes Datenmodell, in Rahmen nicht vorgesehen — erst nach Rückfrage an Lead Architect aufnehmen |

---

## Wünsche an andere Bereiche

- **Lead Architect**: Kunden-Cockpit-Summary-Schema um ein `kind`-Feld erweitern
  (`ticket|device|alarm|backup|license|runbook|contract|change`), damit die Cockpit-Kacheln nicht
  mehr generischen Text, sondern typisierte, mit bestehenden Komponenten (`.badge`, `.status-*`,
  `.mono`) darstellbare Zeilen bekommen. Betrifft `customers/public/app.js:385-389` und die
  liefernden `/api/internal/customers/:id/summary`-Endpunkte aller Apps.
- **Lead Architect**: prüfen, ob Backups/Heartbeats pro Kunde zuordenbar sind (für die
  Cockpit-Kachel „Backup“) — aus `status/public/app.js:241` (`m.kind === "heartbeat"`) ist nicht
  ersichtlich, ob ein Heartbeat-Monitor heute einem Kunden zugeordnet werden kann.
- **Frontend/A11y-Engineer**: `getFocusable`/`makeDialogKeydownHandler`
  (`know/public/app.js:632-659`) als gemeinsamen Shared-Helfer bereitstellen — wird für Command
  Palette, Kundenchip-Menü und jeden künftigen Dialog erneut gebraucht und existiert heute nur in
  know.
- **Frontend/A11y-Engineer**: `.chip` (`shared/tokens.css:932-950`) und `.tag-chip`
  (`know/public/styles.css:88-98`) auf `min-height: 44px` prüfen bzw. per Touch-Target-Wrapper
  lösen, ohne die kompakte optische Größe auf Desktop zu verlieren (z. B. größere Klickfläche via
  Pseudo-Element statt visueller Vergrößerung).
- **Security/RMM Reviewer**: Kundenchip-Menüpunkt „Zugangsdaten“ darf laut diesem Konzept nur
  erscheinen, wenn der Nutzer in doku dafür berechtigt ist — bitte bestätigen, dass die
  Console-API das serverseitig filtert und nicht nur die Sichtbarkeit im Frontend steuert.
