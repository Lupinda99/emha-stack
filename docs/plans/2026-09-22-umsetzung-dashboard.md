# Umsetzung: Dashboard = Operations Console (2026-09-22)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-dashboard.md`. Vertrag:
`docs/superpowers/specs/2026-09-22-ops-console-design.md` (2.1, 2.5). UX-Konzept:
`docs/plans/2026-09-22-ux-konzept.md` Abschnitt 3. Dateihoheit eingehalten: nur
`dashboard/index.html`, `dashboard/app.js` geändert. `dashboard/Caddyfile` unverändert gelassen —
die Console-API kommt laut Vertrag 1.2 über das Orchestrator-Snippet `console_api` auf dem
**äußeren** Caddy-Host (`caddy/Caddyfile`, nicht meine Datei); der Container-interne
`dashboard/Caddyfile` liefert nur statische Dateien und braucht dafür keine Änderung.

## Was umgesetzt wurde

**Struktur (`index.html`)**: Skip-Link als erstes Body-Element, `<main id="main">`, in dieser
Reihenfolge: Kopfzeile-Text ("n brauchen Aufmerksamkeit · m Module ohne Befund", per Live-Region
`#live-status` nur bei Änderung angesagt), Attention Queue (`#attention-section`, Skeleton →
degradierte Module → Zeilen → Leer-/Fehlerzustand), "Zuletzt geöffnete Kunden" + "Favoriten" +
"Zuletzt verwendet" (lokal, bestehende Funktion, als dritte Spalte erhalten — siehe Entscheidung
unten), vier Modulgruppen (Kunden & Dokumentation, Service & Prozesse, Infrastruktur & Sicherheit,
Toolbox & Marketing als Chip-Reihe inkl. neu ergänztem `profile`), Modulsuche (jetzt sekundär,
unter der Queue), Fußzeile ohne feste Zahl (`N Module aktiv` aus dem DOM gezählt, aktuell 16 = 7
Kacheln + 9 Toolbox-Chips). Port-Nummern der Kacheln unverändert, Kacheln nicht nach Nutzung
sortiert (Bauregel).

**`app.js`**: `loadNav()` (`/api/console/nav`, füllt Rechte/Favoriten/Zuletzt-Kunden),
`loadAttention()` (`/api/console/attention` + `?mine=1` parallel, siehe Entscheidung unten),
`renderQueue`/`renderDegraded`/`renderSummary`/`formatAge` ("seit 4 Min." / "seit 26 h" / "seit 3
Tage" bzw. "seit 1 Tag"), `mine`-Toggle als `.chip[aria-pressed]`, Auto-Refresh alle 60 s nur bei
sichtbarem Tab, Kundenkontext-Filter mit Hinweiszeile + "Alle Kunden anzeigen". Modulsuche und
lokale "Zuletzt verwendet"-Liste bestehen unverändert im Prinzip weiter (jetzt slug- statt
href-basiert, damit sie Kacheln und Toolbox-Chips gleich behandelt). Alles über `textContent`/DOM,
keine `innerHTML`-Einschleusung von API-Texten.

**Live gegen die bereits gelieferte Shell getestet** (siehe unten) — dabei einen echten Bug
gefunden und behoben: der `mine-toggle` nutzte anfangs das native `hidden`-Attribut, das von der
eigenen `.chip { display: inline-flex }`-Regel überschrieben wurde (derselbe Mechanismus, den der
Code-Kommentar für `.module` schon kannte). Jetzt durchgehend `.classList.toggle("hidden", …)`.

## Entscheidungen / Abweichungen vom wörtlichen Auftragstext

1. **Kopfzeile "Zuletzt verwendet" zusätzlich beibehalten.** Auftrag 1c nennt für die neuen
   Quick-Lists nur "Zuletzt geöffnete Kunden" + "Favoriten" (Module), Auftrag 2 verlangt aber
   ausdrücklich, die bestehende "Zuletzt verwendet"-Funktion (localStorage) zu erhalten. Da beides
   wörtlich gefordert ist und die beiden semantisch verschieden sind (serverseitige Favoriten vs.
   lokale Besuchshistorie), habe ich eine dritte, eigenständige Sektion daraus gemacht statt sie zu
   verschmelzen. Ohne Console-API ist sie die einzige Wiedereinstiegshilfe; mit API bleibt sie
   parallel bestehen. Kann bei Bedarf zusammengelegt werden — im Bericht als offene Frage markiert.
2. **`mine=1`-Zählung**: Die Vertragsschnittstelle liefert für `/api/console/attention` keine
   client-seitige Kennzeichnung "das ist meins" ohne den `mine`-Parameter selbst zu setzen. Ich rufe
   deshalb die Queue zweimal parallel ab (ohne und mit `mine=1`), um sowohl die Gesamt- als auch die
   "Meine Arbeit"-Zahl sofort zeigen zu können, statt erst beim Umschalten nachzuladen. Das ist ein
   zusätzlicher Request gegenüber einer denkbaren Minimallösung — bei Bedarf (Server-Last) auf
   Nachladen beim Klick umstellbar.
3. **Kundenchip-Klick "setzt Kundenkontext"**: ruft `window.stackShell.setCustomer(...)` auf, falls
   vorhanden (siehe unten — echter Name, nicht der im Auftrag genannte `window.stackShell.customer`-
   Pfad allein), sonst best-effort no-op; der Link navigiert so oder so zur Kundenakte.

## Bausteine lokal überbrückt (Frontend-Befund "Vorschlag: neue Shared-Komponenten")

`shared/tokens.css` kennt `.attention-row` und `.degraded-banner` noch nicht als Bausteine. Beide
stehen jetzt lokal in `dashboard/index.html` `<style>`, aber **nur mit vorhandenen Tokens**
(`--danger`/`--warn`/`--accent-solid`/`--card`/`--border`/`--muted`/`--space-*`/`--radius-*`,
`color-mix()` statt der im Befund skizzierten Alias-Tokens `--status-warn`/`--surface-raised`, die
es in `tokens.css` noch nicht gibt) — keine neuen Farben. Ebenso lokal: eine Skip-Link-Fokusvariante
(`.skip-link`, aus `.sr-only` gibt es nur die dauerhaft unsichtbare Form). **Bitte beim
Shell/Design-Agenten gegenprüfen**, ob die künftigen `shared/tokens.css`-Bausteine dieselben
Klassennamen/dasselbe Markup bekommen — dann kann ich die lokalen Definitionen entfernen und auf
die geteilten umstellen.

## Live-Integration mit der bereits gebauten Shell (wichtiger Fund)

Während der Umsetzung war `shared/app-shell.js`/`app-shell.css`/`dialog.js` bereits vom
Shell/Design-Agenten ausgeliefert (parallele Phase A). Live getestet ergab:

- Die im Auftrag genannte Adresse `window.stackShell.customer`/`.setCustomer` stimmt — **aber**
  `window.stack` (aus `shared/links.js`) ist `Object.freeze()`d, kann also kein `.customer`
  bekommen. `app-shell.js` löst das genauso, wie sein eigener Kopfkommentar sagt: die verbindliche
  Adresse ist `window.stackShell`, ein `window.stack.shell`-Alias wird nur best-effort versucht
  ("darf scheitern"). `app.js` liest jetzt konsequent `window.stackShell`, mit Fallback auf
  `?customer=` in der Adresse, falls die Shell (noch) nicht geladen ist.
- `shared/app-shell.js`s eigener Einbindungskommentar verlangt zusätzlich
  `<script src="/shared/dialog.js"></script>` **vor** `app-shell.js` (Fokusfalle für die Command
  Palette) — im Vertragstext 2.5 nicht explizit erwähnt, aber im ausgelieferten Code vorausgesetzt.
  Ergänzt.
- `data-app="dashboard"` auf `<html>` ist sicher: `links.js`s `applyTitle()` prüft `isApex` **vor**
  `data-app` (Zeile `if (isApex) document.title = name; else if (app) …`), das Dashboard behält
  also seinen reinen Markennamen als Titel, obwohl es jetzt auch `data-app` trägt (nötig, damit die
  Shell-Nav "Übersicht" als aktiv markiert).

## Live-Verifikation (Screenshot, Shell-Header/Navigation/Palette/Kundenchip/Modulgruppen/
Toolbox-Chips/Fußzeile-Zählung/"Übersicht nicht verfügbar" alle sichtbar korrekt):
`docs/plans/qa/dashboard/dashboard-dunkel-1366.png`

**Hell-Theme und Mobil-Breakpoints konnten in dieser Runde nicht zusätzlich fotografiert werden.**
Grund: die Playwright-Browsersitzung wird von mehreren parallel laufenden Umsetzungs-Agenten dieser
Runde geteilt — jeder neu geöffnete Tab wurde innerhalb weniger Sekunden von einem anderen Agenten
für dessen eigene App (tickets/labels) weiternavigiert, bevor der nächste Screenshot-Aufruf lief.
Ein Versuch ist im Dunkel-Screenshot oben trotzdem gelungen (dort auch der oben beschriebene
`mine-toggle`-Bug entdeckt und behoben). Das Hell-Theme nutzt ausschließlich dieselben
`var(--…)`-Tokens wie die bestehende Seite und das Dunkel-Theme (keine neue Farbe, kein
Light-only-Sonderfall im CSS) — strukturell also dasselbe Risiko wie jede andere Ansicht im Stack,
aber **nicht visuell verifiziert**. Empfehlung: Hell/Mobil (390/768 px) nachträglich fotografieren,
sobald die geteilte Browsersitzung wieder frei ist — Testaufbau dafür ist reproduzierbar (siehe
unten).

## Lokaler Testaufbau (reproduzierbar)

```
node scripts/dev/dev-proxy.js --app dashboard --upstream <static-port> --port 8700
```
mit einem kleinen Node-Server, der `dashboard/index.html` liest und die Go-Template-Platzhalter
(`{{env "DOMAIN" | html}}` usw.) durch feste Werte ersetzt (Skript lag im Scratchpad dieser
Session, nicht Teil des Repos). Ergebnis ohne laufende `customers`-Console-API: alle 7
`/api/console/*`-Aufrufe liefern erwartungsgemäß 404, keine echten JS-Fehler in der Konsole, Seite
bleibt im "statischen Modus" voll nutzbar (Auftrag-Vorgabe für den 404-Fall).

## Offene Punkte für andere Agenten / Lead

- Reconcile lokal überbrückte `.attention-row`/`.degraded-banner`/Skip-Link-Fokus mit den
  endgültigen `shared/tokens.css`-Bausteinen, sobald geliefert.
- Klären, ob "Zuletzt verwendet" (lokal) als dritte Quick-List dauerhaft neben "Favoriten" bleiben
  soll oder mittelfristig entfällt, sobald die Console-API überall live ist (siehe Entscheidung 1
  oben).
- Hell-Theme- und Mobil-Screenshots (390/768 px) nachholen, sobald die geteilte Browsersitzung
  nicht mehr von parallelen Agenten beansprucht wird.
- `assistant-widget.js`-Platzhalter (doku-Beispiel in jeder App) ist ein bekannter, separater Fund
  aus dem Frontend-Befund — nicht in meiner Dateihoheit, nur zur Vollständigkeit erwähnt.

## Korrekturrunde 1 (nach `docs/plans/2026-09-22-review1-frontend.md` / `-review1-fachlogik.md`)

- **B7/B17/B24**: lokale `.attention-row*`/`.degraded-banner*`/`.skip-link`-Kopien aus
  `dashboard/index.html` entfernt (`shared/tokens.css` liefert sie jetzt selbst und kollidierte
  vorher teilweise — `align-items`/`flex-wrap` blieben stehen, Alter/Aktion rutschten nach links).
  Markup in `dashboard/app.js` (`buildAttentionRow`) auf die geteilten Klassen umgestellt
  (`.attention-severity`/`-sign`/`-main`/`-object`/`-problem`/`-meta`/`-action`, Schwere über
  `row.classList.add("is-" + item.severity)`), Wortlaut „● kritisch / ! Warnung / i Info" exakt aus
  dem `tokens.css`-Kommentar übernommen. Veraltete "liefert 404"-Kommentare entfernt.
- **Vertrag `owner`/`ownerName`**: Queue zeigt jetzt `item.ownerName || item.owner || "nicht
  zugewiesen"` statt des rohen Usernamens.
- **B11**: neue `safeUrl()`-Prüfung in `dashboard/app.js` (nur `http:`/`https:` durchgelassen) vor
  jedem `href` aus der Attention-Queue (Objekt-Link, Aktionsknopf) — beide Werte stammen aus dem
  Fan-out über 15 Module und wurden vorher ungeprüft übernommen.
- Playwright-MCP war getrennt; geprüft mit eigenem, isoliertem Browser (puppeteer-core aus der
  globalen pa11y-Installation + Chromium aus dem Playwright-Cache, Skript im Scratchpad dieser
  Session) gegen `dev-proxy.js` auf Port 8700. Hell/Dunkel/Mobil (390) ohne horizontales Scrollen,
  keine Layout-Fehler, keine echten JS-Fehler (nur die erwarteten 404 auf `/api/console/*`, Console
  lokal nicht aktiv): `docs/plans/qa/dashboard/dashboard-hell-1366.png`,
  `dashboard-dunkel-1366.png`, `dashboard-hell-390.png`.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01EsmuJms2HjJwqEJNCxf6Zi
