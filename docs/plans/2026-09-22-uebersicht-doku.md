# Übersicht-Runde 2026-09-22: Bericht doku

Branch `feat/uebersicht-doku` (vom Vertrags-Commit `1e2d6fc`, dazu `e1c8439` `.btn-secondary` hineingemergt).
Vertrag: `docs/superpowers/specs/2026-09-22-uebersicht-design.md`, Abschnitte 1, 2.6 und 3.
Nichts deployt, nichts gepusht, keine Serverzugriffe, keine Migration, keine Schemaänderung.

## Befund vorher

- **Kundenliste:** Kopf mit „Werkzeuge", „RMM" und „Kunde anbinden". Jede Kundenkarte hatte zwei Knöpfe („Doku", „Schränke") und eine Beschreibung ohne Längenbegrenzung.
- **Kundenseite** (`#/kunden/:id/it-doku`): H1 hieß „IT-Dokumentation", der Kundenname stand nur in der Brotkrume. Im Kopf standen sechs Einzelknöpfe (Schränke, Verbindungen, Verlauf, Fristen, Drucken/Exportieren, Werkzeuge). Die Datensatzlisten hatten zusätzlich einen eigenen Werkzeuge-Knopf und einen eigenen „+ Neuer Eintrag"-Knopf. Die Schränke lagen auf einer eigenen Seite.
- **Kunden-Übersicht** (`#/kunden/:id`): sechs Bereichsknöpfe, dazu „Im Kundenstamm öffnen", Werkzeuge und die Hauptaktion.
- **Zweitsuche** „Alles durchsuchen" in der Kopfzeile, neben der Shell-Suche (Strg+K).
- **Kundenkontext:** doku hat den Kundenchip der Shell nie gesetzt.
- **Erstaufruf-Fehler:** `express.static(..., { maxAge: "5m" })` hat auch `index.html` fünf Minuten cachebar ausgeliefert. Nach einem Deploy hat der Browser alte und neue Dateien gemischt, etwa eine alte `index.html` ohne ein neues Skript zusammen mit einem neuen `app.js`. Der erste Render ist dann mit einem ReferenceError abgebrochen, `dispatchRoute` hat daraus „Diese Ansicht konnte nicht geladen werden" gemacht. Nach dem Neuladen hat der Browser revalidiert, deshalb ging es danach.

## Umgesetzt

| Punkt | Umsetzung |
|---|---|
| Mehr-Menü | `toolsMenuHtml` baut jetzt das Markup von `shared/more-menu.js` (Knopf „Mehr" als `btn btn-secondary`, dazu `{group}` und `{sep}`). Öffnen, Schließen, Esc und Pfeiltasten übernimmt das geteilte Skript. Alle Aufrufer in doku (Assets, Dokumente, Verbindungen, Schrank-Editor) bekommen damit dasselbe Menü. `more-menu.js` wird direkt nach `account-menu.js` geladen. |
| Kundenliste | H1 „Kunden", Hauptaktion „Kunde anbinden", ein Mehr-Menü mit den Gruppen Werkzeuge (Abläufe, Vorlagen, Verlauf), Verwaltung (Abgleich, Asset-Typen, Papierkorb) und RMM-Einstellungen (Checks, Gruppen, Agent-Versionen, Flags, je nach Recht). Reiter **Kunden · RMM** als echte Links, die RMM-Seite trägt dieselben Reiter. Die Karte ist ganz klickbar und führt auf die Kundenseite. Inhalt: Name und Nummer, Reifegrad rechts, Befund, Schränke und eine einzeilige Beschreibung. „Zuletzt bearbeitet" ist entfallen. |
| Kundenseite | Brotkrume „Kunden / Name", H1 ist der Kundenname plus Nummer. Die Hauptaktion hängt am Reiter: Gerät, Benutzer, Zugang, Lizenz, Dokument oder Schrank anlegen; der Reiter Netzwerk hat keine. Das Mehr-Menü hat oben eine Gruppe mit den Werkzeugen des offenen Reiters (z. B. Netzwerk-Scan, Geräte-Import, Excel-Import), dann die Gruppen **Kunde** (Übersicht, Verbindungen, Verlauf, Fristen, IP-Plan, Doku-Reifegrad, Checklisten), **Ausgeben** (Drucken/Exportieren, Notfallblatt, Alles exportieren) und **Werkzeuge** (Import, Standort anlegen, Papierkorb, Kundenstamm, Kunde bearbeiten, Kunde löschen). Mechanik: `setItDokuTabActions()` legt die Einträge mit den bisherigen ids an, die Verdrahtung in `renderRecordListSection` bleibt dadurch unverändert. |
| Menüeinträge ohne eigene Seite | „IP-Plan" öffnet den Netzwerk-Reiter mit aufgeklapptem IP-Plan und scrollt hin. „Checklisten" öffnet den Reiter Dokumente mit dem Ordner „Onboarding und Offboarding". „Doku-Reifegrad" öffnet die Reifegrad-Karte als Dialog. |
| Reiter | `role=tablist`/`role=tab`, `aria-selected`, `aria-controls`, `wireTablist` (Pfeiltasten, Home/End). Unter 720 px eine wischbare Zeile ohne Umbruch. |
| Schränke | Siebter Reiter, siehe Entscheidung unten. `#/kunden/:id/schraenke` leitet auf `it-doku?tab=racks` um. Die Brotkrume im Schrank-Editor und „Schrank gelöscht" führen dorthin. `renderCustomerDetail` ist entfallen; an seine Stelle treten `renderRacksSection` und `openNewRackDialog`. |
| Netzwerk-Reiter | Die Stammdaten (Netzwerk, Domäne, Systeme & Dienste) stehen oben. Darunter drei `details.fold` mit Anzahl im Titel: WLAN (offen, „(1)"), IP-Plan (zu, „(6 belegt, 248 frei)" oder „(nicht berechenbar)") und VLANs (zu, „(3)"). `mountIpPlan(el, id, {fold})` und `renderVlanSummarySection(..., {fold})` verzichten dort auf ihre eigene Überschrift. |
| Fristen-Leiste | Steht jetzt unter den Reitern und erscheint nur noch, wenn etwas überfällig oder in höchstens 30 Tagen fällig ist (`FRISTEN_DAYS` von 90 auf 30). |
| Kunden-Übersicht | H1 „Übersicht", Hauptaktion „Zur Kundenseite". Die Bereiche (mit Zählern), der Kundenstamm und die Werkzeuge stehen im Mehr-Menü. |
| Zweitsuche | Aus `index.html`, `app.js` und `styles.css` entfernt. Die große Suche auf der Kundenliste bleibt. |
| Kundenkontext | `setShellCustomer(customer)` ruft `stackShell.setCustomer({id: central_id, name, number})` auf, aber nur mit `central_id` und nur, wenn sich der Kunde ändert. Das passiert auf der Kundenseite, der Übersicht und den Ansichten Geräte, Verbindungen, VLANs, Agenten, Alerts, Assets und Dokumente. Kunden-Brotkrumen führen jetzt auf die Kundenseite statt auf die Übersicht. |
| Erstaufruf-Fehler | `lib/asset-version.js`: eine Inhaltsprüfsumme über `public/*.{js,css,html}` wird an alle eigenen Skripte und Stylesheets in `index.html` als `?v=` gehängt. `index.html` geht mit `Cache-Control: no-cache` hinaus (`/`, `/index.html` und der SPA-Fallback); `express.static` läuft mit `index: false`. Die Version muss niemand mehr von Hand hochzählen, das alte `redesign.css?v=20260922-1` ist entfallen. |
| Endpunkt 2.6 | `GET /api/internal/customers/:centralId/users` im selben Router und mit derselben Absicherung wie `/devices` (`X-Internal-Auth`, jeder Fehlschlag 404). Die Antwort ist `{users:[{id,name,username,email,department}]}`, höchstens 500 Einträge. |
| Zusatzwunsch Orchestrator | Die Summary liefert zusätzlich `{kind:"count", label:"Doku-Reifegrad", value:"<n> %", url:".../?customer=<uuid>#/it-doku"}`. Der Wert kommt aus `lib/completeness.js` über den Rückgabewert von `toolsRoutes.register()` (`completenessScore`). Scheitert die Berechnung, fehlt nur diese Kachel. |

### Endpunkt 2.6 im Detail

- Die Abfrage liest nur `id, benutzer, email` aus `it_users`. `toInternalUser` baut jede Zeile aus einer Positivliste neu auf. Eine später ins SELECT gerutschte Spalte käme so trotzdem nicht heraus.
- doku hat keine Spalten für Anmeldename und Abteilung. Deshalb gilt:
  - `name` ist `benutzer`.
  - `username` ist `benutzer`, aber nur, wenn der Wert kein Leerzeichen enthält, also wie ein Anmeldename aussieht; sonst leer.
  - `department` ist immer leer.
- Gelöschte Benutzer liegen seit Migration 021 in `record_trash`, nicht mehr in `it_users`. Sie erscheinen deshalb nicht.
- Tests (`central-customers.test.js`):
  - genau fünf Schlüssel;
  - kein Passwort, keine Notiz (`sonstiges`) und kein verknüpftes Gerät in der Ausgabe, obwohl das Pool-Double diese Spalten mitliefert;
  - die SELECT-Liste enthält weder Geheimspalten noch `*`;
  - `LIMIT 500` und Abschneiden auf 500;
  - unbekannte central_id ergibt null bzw. 404.
- Router-Tests mit express (200 mit nur fünf Feldern, 404 bei unbekanntem Kunden oder falschem Secret) laufen nur mit node_modules im Image; das nackte `node --test` überspringt sie wie die übrigen Router-Tests.

## Entscheidung: Schränke als siebter Reiter

Ich habe mich für einen eigenen Reiter „Schränke" entschieden und die Schränke nicht unter „Geräte" gehängt.

- **Die Breite reicht.** Bei 1280 px passen alle sieben Reiter mit viel Luft in eine Zeile („Lizenzen & Verträge" ist der längste). Unter 720 px wird die Reiterleiste eine waagerecht wischbare Zeile ohne Umbruch und ohne Überbreite der Seite (bei 390 px gemessen: 0 px). Der Anschnitt von „Lizenzen &" zeigt, dass es weitergeht.
- **„Geräte" ist schon voll.** Der Reiter ist eine Tabelle mit Filterchips, Mehrfachauswahl und Sammelaktionen. Schrankkacheln nach Standort sind eine andere Darstellung. Beides untereinander hieße lange scrollen, als Unterreiter wäre es eine zweite Reiterebene.
- **Schränke werden gezielt angesprungen** („Port im Serverschrank suchen"). Als Reiter bekommen sie eine eigene Adresse (`?tab=racks`) und eine eigene Hauptaktion („Schrank anlegen").

## Geprüft

- `node --test` in `doku/` (Node 24 lokal, ohne node_modules): 331 Tests, 320 bestanden, 0 fehlgeschlagen, 11 übersprungen (DB-Tests und Router-Tests, die express brauchen). Die DB-Tests (TEST_DB=1) liefen nicht, weil ich laut Auftrag nicht auf den VPS gehe. Keine DB-Logik wurde geändert: nur eine neue Leseabfrage in `buildUsers`, die mit einem Pool-Double getestet ist.
- Die Oberfläche habe ich lokal mit `doku/dev/mock-api.js` (neu, Port 3421) hinter `scripts/dev/dev-proxy.js` (Port 8421) geprüft, in einem eigenen Playwright-Kontext. Die Attrappe liefert `public/` genau wie server.js aus (versionierte `index.html`, `no-cache`) und beantwortet `/api` mit erfundenen Demo-Daten. Sie kommt in kein Image.
- Keine Konsolenfehler auf Kundenliste, Kundenseite (alle Reiter), Übersicht.
- Keine waagerechte Überbreite bei 1280 und 390 px. Eine Überbreite der Fold-Kästen auf 390 px habe ich dabei gefunden und behoben.
- Tastatur:
  - Esc schließt das Mehr-Menü und gibt den Fokus an den Knopf zurück.
  - Pfeil rechts auf einem Reiter wechselt den Reiter, behält den Fokus und setzt die Hauptaktion neu („Benutzer anlegen").
- Die Menüeinträge „Checklisten" (öffnet Dokumente im Ordner „Onboarding und Offboarding") und „IP-Plan" (öffnet den Netzwerk-Reiter mit aufgeklapptem IP-Plan) tun, was sie sollen.
- Kundenchip der Shell zeigt nach dem Öffnen „Musterbau GmbH · K-10021".
- Fristen-Leiste: bei einem Kunden ohne Frist in 30 Tagen leer, bei einem mit Frist in 12 Tagen sichtbar.

Screenshots in `doku/dev/screenshots/`, jeweils hell und dunkel, 1280 und 390 px:
- `kundenliste-*.png`
- `kundenseite-netzwerk-*.png` (ganze Seite)
- `kundenseite-geraete-*.png`
- `kundenseite-mehr-offen-*.png` (Reiter Geräte, Menü offen)
- `uebersicht-1280-{hell,dunkel}.png`
- zum Vergleich `vorher-itdoku-1280-hell.png`

## Offene Punkte

1. **Nicht gegen echte Daten geprüft.** Alles lief gegen die Attrappe. Vor dem Promote bitte `scripts/dev/doku-dev-up.sh` (Wegwerf-Kopie der Staging-DB) oder Staging ansehen, besonders:
   - Kunden mit vielen Standorten (Standortwahl im Netzwerk-Reiter);
   - leere Kunden (Reiter Schränke leer, kein Standort);
   - ein Nutzer ohne Schreibrecht (dann gibt es keine Hauptaktion und keine Schreibeinträge im Menü).
2. **RMM-Seite** nur im Code umgestellt (Reiter, Mehr-Menü statt vier Knöpfen). Die Attrappe beantwortet `/api/rmm/*` nicht vollständig, deshalb gibt es davon keinen Screenshot.
3. **Deep-Link `/kunde`** der Ops-Console (`deep-link.js`) führt weiter auf die Übersicht `#/kunden/:id`, nicht auf die Kundenseite. Die neue Reifegrad-Kachel zeigt auf `/it-doku`. Ob die Standorte-Kachel im Cockpit ebenfalls auf die Kundenseite soll, bitte entscheiden. Das wäre eine einzeilige Änderung in `central-customers.js`.
4. **Innerhalb von Unterabschnitten** gibt es weiter eigene Knöpfe: Assets unter „Lizenzen & Verträge" hat ein eigenes Mehr-Menü, die Dokumente behalten „Vorlagen". Sie stehen im Inhalt, nicht im Kopf, deshalb habe ich sie gelassen. Das Menü im Schrank-Editor (`rack-tools.js`) nutzt noch das alte account-menu-Markup.
5. **Stammdaten im Netzwerk-Reiter** stehen oben, sind aber optisch nicht verdichtet: weiterhin ein Formular mit vier Spalten und „Speichern". Eine kompaktere Lese-Ansicht mit „Bearbeiten" wäre der nächste Schritt; der Vertrag verlangt sie nicht zwingend.
6. **Wünsche an `shared/*`** (Orchestrator):
   - `.more-menu-list` sollte in sich scrollen (`max-height: min(75vh, 40rem); overflow-y: auto`). doku setzt das bis dahin selbst in `styles.css`, weil das Menü der Kundenseite auf 390 px sonst unten aus dem Fenster läuft.
   - `more-menu.js` könnte Einträge `role="menuitem"` auch in Unter-Containern (`role="none"`) finden. Das tut es schon, der Hinweis ist nur fürs Protokoll: doku nutzt das für die Reiter-Gruppe.
7. **`.tmp/`** im Worktree enthält nur Hilfsskripte zum Einspleißen, ist nicht committet und kann weg.

## Nachtrag: offene Punkte (nach `git merge fix/offene-punkte`)

| Auftrag | Umsetzung |
|---|---|
| 1. Interne Endpunkte und zentraler Papierkorb | `summary`, `devices` und `users` behandeln einen Kunden mit `active = false` wie einen unbekannten und antworten mit 404. Technisch: `findLocalId(pool, id, { activeOnly: true })`. Die übrigen Aufrufer in server.js bleiben bewusst ohne Filter:<br>– Die Deep-Link-Auflösung `by-central` muss inaktive Kunden weiter finden, weil die Kundenliste sie auf Wunsch zeigt.<br>– Die Eingrenzung des Assistenten fiele sonst auf „alle Kunden" zurück.<br>– `anbinden` bleibt unverändert.<br>Tests: Ein Pool-Double spielt die Datenbank mit einer inaktiven Zeile; `findLocalId` ohne und mit `activeOnly`, alle drei Builder liefern null. |
| 2. Ein Menümuster | Auf der Kundenseite setzen „Verträge & Dienste" (Asset anlegen, CSV der gewählten Art, Asset-Typen verwalten) und „Dokumente" (Hauptaktion „Dokument anlegen", „Vorlagen verwalten") ihre Einträge als eigene Gruppen ins Mehr-Menü des Seitenkopfs. Die inneren Knöpfe entfallen dort. Die Gruppen sind nach Schlüssel abgelegt, damit sich die beiden Abschnitte des Reiters „Lizenzen & Verträge" nicht gegenseitig überschreiben. Das Gerätemenü im Schrank nutzt jetzt `menu-item` mit `role=menuitem` und Pfeiltasten statt des alten `account-item`-Markups. Auf den eigenständigen Seiten `#/kunden/:id/assets` und `/dokumente` stehen die Knöpfe weiter im Inhalt; es gibt dort keinen Seitenkopf mit Reitern. |
| 3. Netzwerk-Stammdaten | Die Stammdaten erscheinen zuerst als Leseansicht: eine Definitionsliste mit den drei Gruppen nebeneinander (bei schmalem Schirm untereinander), dazu „n von 14 Feldern ausgefüllt". Das Passwort ist maskiert, mit Aufdecken und Kopieren; der Telefonanlagen-Link steht als „Öffnen" daneben. „Bearbeiten" öffnet das Formular mit „Abbrechen" und „Speichern". Das Speichern schickt wegen des Voll-Ersatzes bei `PUT` immer alle 15 Felder; im Browser nachgeprüft, der Request hatte 15 Schlüssel.<br>Dabei gefunden und behoben: Ein gespeicherter Auswahlwert außerhalb der festen Liste (z. B. „3CX (Cloud)") wurde im Formular als „—" angezeigt und wäre beim nächsten Speichern gelöscht worden. Er bleibt jetzt als zusätzliche Option erhalten; im Browser geprüft, der PUT enthielt „3CX (Cloud)". |
| 4. Überlauf bei 390 px | Die Kunden-Übersicht lief 16 px über. Ursache waren Grid-Spuren `1fr` und nicht umbrechende Kartenköpfe (Standorte). Behoben mit `minmax(0,1fr)` und `.dash-card-head { flex-wrap: wrap }`. Geprüft wurden 24 doku-Ansichten, jeweils hell und dunkel bei 1280 und 390 px: 0 px Überlauf, keine Seitenfehler. Einschränkung: Die Attrappe liefert für viele Ansichten nur leere Listen. Überlauf durch lange echte Inhalte ist damit nicht abschließend ausgeschlossen, Tabellen stecken aber in `.table-wrap`. |

Tests: `node --test` in doku 334 Tests, 323 bestanden, 0 fehlgeschlagen, 11 übersprungen.

Neue Screenshots, jeweils hell und dunkel, 1280 und 390 px:
- `kundenseite-netzwerk-*` (Leseansicht)
- `kundenseite-lizenzen-mehr-offen-*`
- `uebersicht-*`
- `kundenseite-netzwerk-bearbeiten-1280-hell.png`

Hinweis zu den Commits: Der JS-Teil der Netzwerk-Leseansicht steckt versehentlich schon im Menü-Commit `fc34f18`, das CSS dazu in `90d567c`.

### Review-Befunde P3 (Commit `a143173`)

1. **„Bearbeiten" lädt die Stammdaten frisch.** Vorher füllte es das Formular aus dem Stand beim ersten Anzeigen. Weil `PUT` die ganze Zeile ersetzt, hätte eine lange offene Leseansicht sonst Änderungen von Kollegen oder aus einem Import überschrieben.
2. **Ladefehler zeigen einen Fehlerzustand.** `renderNetworkOverviewSection` fängt einen Fehler beim Nachladen selbst ab und zeigt „Stammdaten konnten nicht geladen werden" mit „Erneut laden". Das gilt auch nach dem Speichern. Vorher gab es eine unbehandelte Ablehnung.
3. **Kopf-Aktionen gehören zum aktiven Reiter.**
   - Jeder Reiterwechsel zählt eine Generation hoch.
   - Die Abschnitte merken sich diese Generation vor dem Laden: Datensatzliste, Dokumente, Assets und Schränke.
   - Kommt eine Antwort erst nach einem Wechsel an, wird sie verworfen. Weder ihr Inhalt noch ihre Menüeinträge landen im neuen Reiter; vorher konnte eine späte Antwort sogar den Inhalt des neuen Reiters überschreiben.
   - `setItDokuTabActions` ignoriert Aufrufe mit einer veralteten Generation.

**Im Browser geprüft**, mit zurückgehaltenen Antworten für Lizenzen und Assets und einem sofortigen Wechsel auf „Netzwerk":
- Nach dem Wechsel ist das Menü leer, es gibt keine Hauptaktion, und der Inhalt ist der Netzwerk-Reiter.
- „Bearbeiten" löst genau einen frischen GET aus.
- Ein GET mit Status 500 nach dem Speichern zeigt den Fehlerzustand, „Erneut laden" stellt die Ansicht wieder her.
- Im Normalfall haben alle Reiter weiter die richtige Hauptaktion und die richtigen Menügruppen.

**Tests:** 334 Tests, 323 bestanden, 0 fehlgeschlagen, 11 übersprungen.

Weiter offen:
- Das Zeilen-„⋯" der Datensatzlisten ist ein Detail-Popover mit Feldern, kein Aktionsmenü. Es behält sein eigenes Aussehen (`.menu row-more-menu`).
- Staging-Prüfung mit echten Daten steht aus.
