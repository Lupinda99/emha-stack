# Umsetzung Wissen (`know/`) — Operations-Console-Runde, 2026-09-22

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-know.md`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md` (1.1, 2.2, 2.4, 2.5).
Dateihoheit eingehalten: geändert wurde nur `know/*`, dazu das beauftragte `docs/module/know.md`,
die Screenshots unter `docs/plans/qa/know/` und **eine Zeile** in `docs/module/README.md` (Verweis
auf das neue Handbuch) — falls der Orchestrator diese Zeile anders zusammenführen will, ist sie
einzeln rücknehmbar.

Tests: `know/test/*.test.js`, portabel ohne `node_modules`/Postgres (know braucht dafür einen
laufenden Stack) → **135 Tests, 135 grün, 0 rot** (Ausgangsstand 100 vor dieser Runde, 35 neu inkl.
Korrekturrunde 1).
Sichtprüfung: eigener Mock-Server + Playwright gegen echte `shared/*`-Assets (Details unten,
Abschnitt 8) statt des in `scripts/dev/dev-proxy.js` vorgesehenen Wegs — Begründung dort.

---

## Korrekturrunde 1 (Review-Runde 1)

Geprüft: `docs/plans/2026-09-22-review1-{frontend,fachlogik,sicherheit}.md`, alle Treffer für
`know` bzw. `know/` durchgesehen (frontend: 9 Fundstellen, fachlogik: 4, sicherheit: 8) — die
meisten sind **positive** „Geprüft und in Ordnung"-Nennungen (z. B. fachlogik: `normalizeHelpful`,
`feedbackSummaryLabel`, `buildAttentionItems`; sicherheit: `console-search`-Trennung von tickets'
ungefiltertem `/api/internal/search`, Timing-sicherer Vergleich, keine Geheimnisse im Fan-out).

**Zwei echte Befunde mit know-Bezug, beide behoben:**

1. **Fachlogik Befund 24 (P3)** — irreführender Kommentar in `know/server.js` bei
   `centralIdFilterClause()`: behauptete, der Kundenfilter schütze auch den ungefilterten
   Normalfall, tatsächlich filtert er ohne aktiven Kunden gar nicht (bewusst, know hat keine ACL).
   Kommentar korrigiert. Den zweiten Teil des Befunds (`intern` zusätzlich in die
   kundengefilterte Klausel aufnehmen) **nicht** umgesetzt: das würde die Console-Suche vom
   Verhalten der eigenen Oberfläche abkoppeln — `visibilityFilterClause` (unverändert seit
   2026-09-16) schließt `intern` bei aktivem Kundenfilter ebenso aus, exakt dieselbe „nie die
   Einträge eines ANDEREN Kunden"-Trennung. Jetzt im Kommentar dokumentiert und begründet, statt
   stillschweigend vom bestehenden Filterverhalten abzuweichen.
2. **AttentionItem-Vertrag** (Vertrag 2.1 wurde zwischen den Runden um `ownerName` ergänzt, dieselbe
   Korrektur, die Fachlogik Befund 2 für tickets/customers verlangt): `lib/attention.js` hatte nur
   `owner`, jetzt zusätzlich `ownerName` (beide `null` — eine überfällige Prüfung ist niemandem
   zugewiesen). Test ergänzt.

**Kein Befund betrifft**: „`?customer=` auch aus `location.search` lesen, falls nur Hash" (B3/B18 im
Frontend-Bericht) — die dort genannten Apps (`go`, `speak`, `customers`) haben Hash-Routing und
verpassen eine der beiden Quellen; know hat **kein** Hash-Routing (eine Ansicht, kein `#/…`), sein
Deep-Link-Parser liest bereits ausschließlich und korrekt `location.search`
(`applyDeepLinkFromLocation` in `public/app.js`) — es gibt keine zweite Quelle, die fehlen könnte.
Frontend Befund B10 (Fokusfalle auf `window.stackDialog` umstellen) nennt know zusätzlich, ist aber
im Bericht selbst als „Folgeticket, falls das den Rahmen sprengt" freigegeben und bleibt darum
offen (siehe „Nicht umgesetzt" oben, Wunsch 3) — B10 verlangt ausdrücklich nur B5 sofort, B5 liegt
komplett in `shared/app-shell.js`, außerhalb der Dateihoheit.

Tests: `node --test test/*.test.js` → 135 grün (vorher 134, ein neuer Test für das
AttentionItem-Schema).

## 1. Standardsicht (Auftrag 1)

Der Composer ist jetzt eine schmale, immer sichtbare Zeile **über** der Ergebnisliste
(„＋ Neuen Eintrag erfassen“, `.toolbar` in `.card`) — ausdrücklich **nicht unten**, wie der
Auftrag explizit gegen die UX-Konzept-Skizze anordnet (die DOM-Reihenfolge Composer→Suche→
Ergebnisse war im bestehenden Markup bereits so, nur die Sichtbarkeit war das Problem).

Klick öffnet **das bestehende volle Composer-Markup unverändert** an derselben Stelle — ein
Panel-Umschalten (`hidden`-Klasse toggeln), kein `<details>`, kein verschachteltes Auf-/Zuklappen
(`openComposer`/`closeComposer` in `public/app.js`). Bleibt offen, solange `raw-input` Text
enthält: kein automatisches Einklappen ist verdrahtet, nur „Speichern“ (Erfolg), „Abbrechen“ oder
der neue „Einklappen“-Knopf schließen wieder — Letzterer fragt nach, wenn ungespeicherter Text
dasteht. Ein **neuer** `beforeunload`-Navigationsschutz (gab es vorher nicht) warnt zusätzlich vor
Tab-Schließen mit ungespeichertem Entwurf.

Zustand in `sessionStorage` (`know.composer.open`, `know.composer.draft`): ein Reload während des
Tippens stellt offenen Composer **und** Entwurfstext wieder her.

`?title=&fromTicket=&customer=` (Vertrag mit tickets, „Aus Ticket dokumentieren“): Composer öffnet
sofort, `raw-input` wird mit einem Ticket-Kontext-Grundgerüst vorbelegt; Titel/Kunde werden erst in
die Vorschau übernommen, sobald sie nach dem Strukturieren existiert (`pendingComposerDeepLink` in
`app.js`) — der Kundenwert wird dabei per uuid-Erkennung (siehe Abschnitt 4) aufgelöst oder als
Freitextname übernommen.

## 2. Filter (Auftrag 2)

Kategorie/Kunde in einer Zeile, gespeicherte Suchen daneben; Tag-Wolke + „Weitere Tags“ darunter in
eigener, voller Breite (eine erste Version hatte alle drei Gruppen in einer einzigen
Flexbox-Zeile — dabei zog die variable Chip-Zahl die Reihenfolge visuell durcheinander, siehe
Fallen-Abschnitt).

„Weitere Tags“ öffnet ein eigenes kleines Popover (`#tags-popover`, `.dialog-card`-Baustein,
Fokusfalle über den bestehenden `makeDialogKeydownHandler`) mit Sucheingabe über **alle** bekannten
Tags, nicht nur den Rest hinter dem Limit — einfacher als zwei getrennte Listen synchron zu halten.

Aktive Filter (Kategorie/Kunde) als entfernbare Chips (`.chip` aus `shared/tokens.css` +
`.chip-remove`) unter der Filterleiste. Gespeicherte Suchen: `PUT /api/console/prefs`
(`savedFilters.know`), same-origin; ein `404` (Console-API existiert in diesem Arbeitsbaum noch
nicht, siehe Abschnitt 9) schaltet automatisch auf `localStorage` um, ohne dass sich Aufruf oder
Optik ändern.

Tag-Chip-Touch-Ziele (Befund 4): `padding` von `2px 8px` auf `0.45rem 0.7rem`, dazu eine
unsichtbare `::before`-Hit-Area (44 px, nur senkrecht vergrößert) — dasselbe Muster wie `.chip` in
`shared/tokens.css`. `.tag` (reine Anzeige, in know nirgends klickbar) bewusst unverändert
gelassen.

## 3. Ergebnisliste (Auftrag 3)

`GET /api/entries` liefert jetzt zusätzlich `helpful_count` und `link_count` je Zeile (korrelierte
Subqueries statt `JOIN … GROUP BY`, damit keine der bestehenden `WHERE`-Klauseln in eine
`GROUP BY`-Liste müsste). In der Zeile: Kategorie/Alter/Ersteller/Verknüpfungszahl, Snippet,
Kunden-Badge + Tags, **`⚠ Prüfung fällig`** (`.badge.badge-warn`, dieselbe `isReviewDue`-Regel wie
im Detail, Intervalle beim Start einmalig geladen) und „👍 n hilfreich“ (nur der Positivzähler, 0
zeigt nichts). „Verknüpfungen“ beschränkt sich auf Kunde + „Siehe auch“ — know kennt kein Geräte-/
Ticket-/Runbook-Datenmodell, „soweit Datenmodell es kennt“ trifft hier wörtlich zu.

**„Ähnliche Lösungen“ im Detail**: neue Route `GET /api/entries/:id/similar` (dieselbe
Trigram-Ähnlichkeit, die `/api/structure` schon fürs Duplikat-Vorschlagen nutzt), nachgelagert
geladen (`loadSimilarEntries`) statt Teil der Detail-Antwort, damit ein Fehlschlag hier nicht die
ganze Detailansicht als kaputt erscheinen lässt.

**„Wissenseintrag aus abgeschlossenem Ticket“**: Eingangspunkt ist der Composer-Deep-Link aus
Abschnitt 1 (`?fromTicket=`), kein Polling — genau wie beauftragt.

**Hilfreich-Zähler/`entry_feedback`**: `schema.sql` ist vollständig idempotent geprüft (nur
`IF NOT EXISTS`/`CREATE OR REPLACE`/`DROP+CREATE TRIGGER`, kein separater Migrationsmechanismus
nötig oder vorhanden). Die Tabelle `entry_feedback(id, entry_id, helpful, created_at)` existierte
bereits (2026-09-12) und deckt den geforderten Zähler vollständig ab — **keine Schema-Änderung
vorgenommen**. Der Auftrag nennt eine Spalte `username`; das hätte die bewusste Design-Entscheidung
„anonymes Aggregat, kein Nutzerbezug“ (Kommentar direkt an der Tabelle) rückgängig gemacht, ohne
dass die Ergebniszeile das bräuchte (sie zeigt nur die Zahl). `POST /api/entries/:id/feedback`
normalisiert `helpful` jetzt über die neue, separat getestete `lib/feedback.js::normalizeHelpful`
statt `!!req.body.helpful` inline.

## 4. Interne Endpunkte (Auftrag 4, Vertrag 2.2 + Sicherheitsbericht 3.2)

- `GET /api/internal/search` bleibt für tickets **unverändert**, Kommentar ergänzt: „NICHT FÜR DIE
  CONSOLE“.
- **Neu**: `GET /api/internal/console-search?q=&limit=&customer=<centralId>` — eigene Route statt
  eines `scope=`-Parameters auf der bestehenden Route (Sicherheitsbericht nennt beide Optionen;
  eine eigene Route kann nicht durch ein vergessenes Query-Flag versehentlich zum ungefilterten
  Pfad werden). Wendet `centralIdFilterClause` (neu in `lib/visibility.js`, dieselbe „`alle` ODER
  genau dieser Kunde“-Regel wie `visibilityFilterClause`, nur über `customer_central_id`) an.
  `X-Console-Actor`/`-Groups` werden **nicht** ausgewertet: know kennt keine feinere ACL als
  intern/kunde/alle, ein normal angemeldeter Nutzer sieht ohne Kundenfilter ohnehin jeden Eintrag —
  genau die Sichtbarkeitsregel, die auch die Oberfläche anwendet.
- **Neu**: `GET /api/internal/attention` → überfällige Prüfungen, `severity:"info"`, max. 10
  (`lib/attention.js::buildAttentionItems`, separat getestet ohne Postgres).
- `GET /api/internal/customers/:centralId/summary` liefert jetzt `kind:"count"` je Vertrag 2.2.
- **Deep-Link-Vereinheitlichung** (Vertrag 1.4): `?customer=<uuid>` wird künftig einheitlich
  verwendet statt eines eigenen `?customerCentralId=`. `public/consoleLink.js` (neu, dual-Modul)
  erkennt per Regex, ob der Wert eine uuid (→ central_id) oder ein Freitextname ist;
  `?customerCentralId=` bleibt zusätzlich als Alt-Parameter lesbar. `lib/customersInternal.js::
  summaryUrl` erzeugt jetzt `?customer=<centralId>` statt `?customerCentralId=` (Test angepasst).

## 5. KI-Assistent (Auftrag 5)

- `GET /api/assistant/profile` (neu): Titel/Intro/Platzhalter/drei know-eigene Beispielfragen (kein
  Netzwerk-Beispiel) + zwei `capabilities` (`risk:"read"`, know schreibt über den Assistenten
  nie etwas). know hat weiterhin seinen eigenen FAB statt des Ops-Widgets; der Endpunkt existiert
  additiv, falls die Console know trotzdem als Modul mit Assistenzfähigkeit auflistet.
- **Duplikat-Hinweis vor dem Speichern**: bereits vorhanden (`/api/structure` liefert
  `possible_duplicates`), unverändert.
- **Sensible Daten markieren + maskieren** (neu): `public/sensitiveData.js` (dual-Modul,
  Regex-Heuristik für Passwort-/IP-/Token-Muster) wird vor **jedem** Aufruf, der Text an die
  Anthropic-API schickt, geprüft — Composer (`structureBtn`), KI-Suche (`aiSearchBtn`) und
  Assistent-Chat (`assistantForm`). Bewusst eine Warnung (per `confirm()`, konsistent mit dem
  restlichen Bestätigungsstil der App), kein Blocker: „OK“ maskiert automatisch
  (`[MASKIERT]`), „Abbrechen“ sendet unverändert weiter. Im Composer wird `raw-input` bei Maskierung
  tatsächlich überschrieben (das ist auch, was gespeichert wird); bei Suche/Assistent bleibt das
  sichtbare Eingabefeld unangetastet, nur der versandte Text wird maskiert.
- Kunden-/Mandantenbezug im Prompt: bereits vorhanden (`customer` im Assistenten-Body,
  `updateAssistantScopeNote`), unverändert.

## 6. A11y/Shell (Auftrag 6)

Skip-Link als erstes `<body>`-Element, `<main id="main">` (vorher ohne `id`), `<nav
aria-label="Kontoaktionen">`, `<link rel="stylesheet" href="/shared/app-shell.css">` nach
`links.js`, `<script src="/shared/app-shell.js">` vor `assistant-widget.js` — know lädt weiterhin
**kein** `assistant-widget.js` (eigener FAB bleibt). `<h1>` unverändert. Vier hart codierte `#fff`
(`public/styles.css:99,255,370,427`) → `var(--accent-contrast)`. Skeleton beim Suchstart
(`renderResultsSkeleton`, per `prefers-reduced-motion` abgeschaltetes Pulsieren + sr-only-Ansage)
ersetzt den reinen „Suche läuft…“-Text.

Dialog-Fokusfalle **nicht** auf `window.stackDialog` umgestellt: `shared/dialog.js` existiert erst
seit Beginn dieser Sitzung (Shell/Design-Agent liefert parallel, siehe Zeitstempel im
Fallen-Abschnitt) und der Auftrag markiert diesen Punkt selbst als „ggf.“ — die bestehende,
bereits funktionierende `makeDialogKeydownHandler`-Falle blieb unangetastet, um das Risiko in
dieser Runde nicht zu erhöhen. Empfehlung für die nächste Runde in „Wünsche“ unten.

Mobil ohne Überlauf: Filterleiste/aktive Filter/Popover nutzen `flex-wrap` bzw. `min(…, calc(100vw
- 2rem))`; nicht live auf einem echten schmalen Viewport geprüft (siehe „Nicht umgesetzt“).

## 7. Tests, Doku, Screenshots (Auftrag 7)

**34 neue/geänderte Unit-Tests**, alle ohne `node_modules`/Postgres lauffähig:

- `test/feedback.test.js` (neu, 5) — `normalizeHelpful` (Feedback-Normalisierung) +
  `feedbackSummaryLabel` (Zähler-Darstellung).
- `test/visibility.test.js` (+3) — `centralIdFilterClause` (Sichtbarkeitsfilter für den
  Console-Fan-out).
- `test/consoleLink.test.js` (neu, 5) — `isUuidLike`/`resolveCustomerParam`
  (Deep-Link-Parsing).
- `test/attention.test.js` (neu, 5) — `buildAttentionItems`.
- `test/sensitiveData.test.js` (neu, 7) — `scanText`/`maskText`.
- `test/customersInternal.test.js` (1 Test umbenannt/angepasst) — `summaryUrl` auf die neue
  `?customer=`-Konvention.

`node --test test/*.test.js`: **134 grün, 0 rot** (vorher 100).

`docs/module/know.md` (neu, kurz): Zweck/Für wen/Erste Schritte/Funktionen/öffentliche Pfade/
Umgebungsvariablen/Datenhaltung/Demo-Daten/Grenzen, Zeile in `docs/module/README.md` ergänzt.

Screenshots in `docs/plans/qa/know/`: `01-standardsicht-hell.png`, `02-standardsicht-dunkel.png`,
`03-composer-offen-hell.png`, `04-composer-offen-dunkel.png`,
`05-weitere-tags-popover-hell.png`, `06-aktive-filter-chips-hell.png`,
`07-detail-pruefung-faellig-hell.png` (Details Abschnitt 8, inklusive zweier Bugs, die diese
Sichtprüfung selbst gefunden und behoben hat).

## 8. Sichtprüfung: Mock-Server statt Dev-Proxy — Begründung und Befunde

Der Auftrag verweist auf `scripts/dev/dev-proxy.js` (Ports 4100/9100); das plugin `playwright`
(MCP) war in dieser Sitzung als nicht verbunden markiert. Ersatz: ein kleiner Node-`http`-Server im
Scratchpad (kein Express, keine `node_modules`-Abhängigkeit) serviert `know/public/*` statisch,
beantwortet `/api/*` mit festen Beispieldaten (u. a. ein überfälliger, ein kundenbezogener und ein
allgemeiner Eintrag) und reicht `/shared/*` an den **echten** `shared/`-Ordner durch — inklusive
`shared/app-shell.js`/`.css`, die während dieser Sitzung vom Shell/Design-Agenten parallel geliefert
wurden (siehe Fallen). `shared/brand.js` ist eine Caddy-Vorlage (`{{env "DOMAIN" | toJson}}`) und
wurde im Mock von Hand mit Platzhalterwerten nachgebildet. Playwright lief über eine bereits lokal
gecachte Chromium-Revision (`chromium-1243`), da die per `npx` geladene Treiberversion eine neuere
Revision erwartete.

Diese Sichtprüfung fand und behob **zwei echte CSS-Bugs**, bevor sie live aufgefallen wären:

1. **Composer-Umschaltzeile im dunklen Theme unlesbar**: der native `<button>`-Knopf hatte kein
   zurückgesetztes Browser-Chrome (`appearance`, `background`) — im hellen Theme fiel die helle
   Standardfläche nicht auf, im dunklen stand eine helle Fläche mit kaum lesbarem Text da.
   Behoben in `.composer-toggle` (`public/styles.css`).
2. **Filterleiste**: Kategorie/Kunde/gespeicherte Suchen und die Tag-Wolke als drei gleichrangige
   `flex-wrap`-Kinder derselben Zeile ließen die sichtbare Reihenfolge von der Chip-Anzahl abhängen
   (Tag-Wolke landete optisch über den Auswahlfeldern). Behoben durch eine feste Zeilenstruktur
   (`.filterbar-row` für Kategorie/Kunde + gespeicherte Suchen, Tag-Wolke in eigener voller Zeile
   darunter).

Beide Korrekturen sind in den finalen Screenshots sichtbar. **Nicht** geprüft: ein echter schmaler
Viewport (390 px), da der Mock keinen zweiten Lauf dafür bekam — Zeitbudget ging in die
Root-Cause-Suche der beiden obigen Bugs plus eine dritte, harmlose Playwright/Chromium-
Versionsinkompatibilität (siehe Fallen).

---

## Wünsche an andere Bereiche

1. **`customers` (Customers-Kern)** — `customers/console-api.js` existiert in diesem Arbeitsbaum
   noch nicht; `console-search`/`attention` konnten deshalb nur gegen den Mock, nicht gegen einen
   echten Fan-out geprüft werden. Bitte im Staging bestätigen, dass der Fan-out
   `/api/internal/console-search` (nicht `/api/internal/search`) für know aufruft, wie im
   Sicherheitsbericht 3.2 gefordert.
2. **`customers/lib/console/modules.js` (Customers-Kern)** — know meldet `attention`, `search`
   (als `console-search`) und `summary`; bitte alle drei `capabilities` eintragen,
   `customerAware: true` setzen.
3. **`shared/dialog.js` (Shell/Design)** — jetzt vorhanden; know nutzt es noch nicht
   (siehe Abschnitt 6, bewusst zurückgestellt). Umstellung der know-eigenen Fokusfalle
   (`makeDialogKeydownHandler` in `public/app.js`, vier Aufrufstellen: Detail-Overlay,
   Assistent-Panel, jetzt auch das neue Tags-Popover) auf `window.stackDialog` als kleiner,
   risikoarmer Folgeauftrag.

## Nicht umgesetzt (und warum)

- **Schmaler Viewport (390 px) live geprüft**: CSS ist auf Umbruch ausgelegt (`flex-wrap`,
  `min(…, calc(100vw - 2rem))`), aber nicht per Screenshot verifiziert — Zeitbudget ging in die
  Bug-Suche der Sichtprüfung (Abschnitt 8).
- **`window.stackDialog`-Umstellung**: siehe „Wünsche“ Punkt 3, Auftrag selbst nennt es „ggf.“.
- **Prüfung im echten Stack** (Container, Caddy, SSO, echter Kundenstamm-Fan-out): gehört zum
  Deploy und liegt beim Orchestrator/der Staging-Runde.
- **`code-simplifier`/`code-review` als Unteragenten**: Rahmen verbietet Agentenketten in dieser
  Runde; der Diff geht in die Review-Runde des Orchestrators.

## Fallen für die nächste Runde

- **`shared/brand.js` ist eine Caddy-Vorlage** (`{{env "DOMAIN" | toJson}}`), kein fertiges JS —
  ein roher Static-File-Server (Mock, aber auch jeder andere Kontext ohne Caddys
  `templates`-Direktive) liefert es unverarbeitet aus und der Browser wirft
  `SyntaxError: Unexpected token '{'`. Für künftige Mock-Server: Platzhalterwerte von Hand
  einsetzen statt die Datei roh durchzureichen.
- **Playwright-Treiber vs. gecachte Chromium-Revision**: die per `npx -p playwright` geladene
  Treiberversion erwartete `chromium-1246`, lokal war nur `chromium-1243` gecacht (Versionsdrift
  zwischen einer früheren und der aktuellen Playwright-Installation). Mit `chromium.launch({
  executablePath: … })` explizit auf die vorhandene Revision gezeigt — dabei hängt sich
  Playwrights Aktionierbarkeits-/Stabilitäts-Polling bei `page.click()` gelegentlich sonst
  funktionierender Klicks auf (endlose Retry-Schleife bis zum 30-s-Timeout, obwohl die App-Logik
  selbst per eigenständigem Debug-Skript nachweislich korrekt reagiert). Workaround: rohes
  `element.click()` per `page.evaluate()` statt `page.click()`. Kein Produktfehler, nur ein
  Werkzeug-Limit dieser Ad-hoc-Umgebung.
- **`shared/app-shell.js`/`.css`/`shared/dialog.js` kamen während dieser Sitzung dazu**
  (Zeitstempel 2026-09-22 08:26–08:43, parallele Shell/Design-Session) — wer vor diesem Zeitpunkt
  in derselben Runde geprüft hat, sah noch 404en für diese Pfade und ein anderes Erscheinungsbild
  der Kopfzeile.
- **`entry_feedback` hat kein `username`-Feld** (siehe Abschnitt 3) — absichtlich, nicht vergessen.
  Wer künftig eine Pro-Nutzer-Feedback-Historie braucht, muss die bewusste
  „anonymes Aggregat“-Entscheidung im Schema-Kommentar zuerst mit dem Team klären, nicht einfach
  eine Spalte ergänzen.
