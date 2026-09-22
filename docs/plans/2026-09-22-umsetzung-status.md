# Umsetzung Monitoring (`status/`) — Operations-Console-Runde, 2026-09-22

> **Nachtrag Korrekturrunde 1** (am Ende des Dokuments, Abschnitt „Korrekturrunde 1"): Owner als
> Username + Anzeigename, Ereignis in der Transaktion des Zustandswechsels, Kundenfilter schon in
> SQL, Suche über den Kundennamen, Zeilenlink-Bezugsrahmen, gekapptes Ereignis-`detail`.
> Testsstand jetzt **193 grün**.

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-status.md`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md` (1.1, 2.2–2.5).
Dateihoheit eingehalten: geändert wurde nur `status/*` (ohne `lib/customers-sync.js`,
`lib/stack-events.js`), dazu das beauftragte `docs/module/status.md`, die Screenshots unter
`docs/plans/qa/status/` und **eine Zeile** in `docs/module/README.md` (Verweis auf das neue
Handbuch) — falls der Orchestrator diese Zeile anders zusammenführen will, ist sie einzeln
rücknehmbar.

Tests: `status/test/*.test.js` mit dem portablen Node 22 → **193 Tests, 193 grün, 0 rot**
(Ausgangsstand 172). Sichtprüfung mit Playwright gegen `scripts/dev/dev-proxy.js --app status
--upstream 4000 --port 9000`, Demo-Daten aus `seed-demo.js`, A11y mit axe-core 4.13.

---

## 1. Interne Endpunkte (Auftrag 1, Vertrag 2.2)

Neue Datei **`status/lib/attention.js`**: eine einzige Stelle entscheidet, was ein Alarm ist und
wie schwer er wiegt. `collectAlerts()` liefert reiche Alarmobjekte, `toAttentionItems()` bildet
sie auf den Vertrag ab, `groupAlerts()` fasst gleiche Ursachen zusammen. Die eigene Oberfläche und
der Fan-out benutzen dieselbe Bewertung — sie können nicht auseinanderlaufen.

Bewertung wie beauftragt:

| Befund | Schweregrad | `object.type` |
|---|---|---|
| Monitor `down` | `critical` | `monitor` |
| Monitor `flapping` | `warning` | `monitor` |
| Heartbeat `down` (Backup) | `critical` | `backup` |
| Zertifikat/Domain ≤ 3 Tage | `critical` | `certificate` / `domain` |
| Zertifikat/Domain ≤ 14 Tage (`meta.warn`) | `warning` | `certificate` / `domain` |
| Blacklist-/E-Mail-Sicherheits-Warnung | `warning` | `monitor` |
| Offene manuelle Störungsmeldung | `warning` | `incident` |
| quittiert **oder** Wartungsfenster aktiv | `info`, Text bekommt „(quittiert von …)" bzw. „(Wartungsfenster aktiv)" | unverändert |

`customer` = `{ id: central_id, name }` oder `null` (stackintern). `since` = Beginn des Zustands
(`monitor_state.last_change_at`, ersatzweise `last_check_at`), ISO-8601. `impact` wird **nur**
gefüllt, wenn der Monitor eine `dependsOn`-Angabe in seiner Konfiguration hat — nichts wird
geraten (echte Abhängigkeiten sind laut Vertrag Abschnitt 5 Folgearbeit). `owner` = Quittierer,
sonst Zuständiger. `action` = „Monitor öffnen".

Neue Routen in `status/server.js`, alle hinter `requireConsoleSecret` (zeitkonstanter Vergleich,
fail-closed bei leerer Variable, **404** bei falschem Geheimnis *und* bei unbekanntem Kunden):

- `GET /api/internal/attention` → `{ items: [AttentionItem] }`, ohne Kundenfilter.
- `GET /api/internal/search?q=&limit=` → `{ results: [SearchResult] }` über Monitore, Domains
  (je Host einmal, aus den Domain-/Mail-/Zertifikatsmonitoren) und Störungsmeldungen; `q` < 2
  Zeichen liefert leer, `limit` ist auf 20 gedeckelt (`status/lib/search.js`).
- `GET /api/internal/customers/:centralId/summary` — umgebaut: jede Kachel trägt jetzt ein `kind`.
  Statt „Gestört: 3" gibt es **je aktivem Alarm** eine Kachel (`kind: "alarm"`, mit `severity` und
  `meta.since`), Heartbeats immer als `kind: "backup"` mit letztem Signal, Zahlen als
  `kind: "count"`. Deep-Links tragen die uuid.

Kein Geheimnis verlässt diese Routen: ausgegeben werden Name, Art, Ziel-Host und Zustand — nie
`config` (Heartbeat-Token, Basic-Auth-Passwort, DNS-Basis) und nie Webhook-Adressen. Ein Test
prüft das gegen den Heartbeat-Token.

`X-Console-Actor` / `X-Console-Groups` werden bewusst **nicht** ausgewertet: status kennt keine
Sichtbarkeitsregel je Nutzer (anders als `know`), jeder angemeldete Nutzer sieht in der Oberfläche
dieselbe Monitorlage. Kunden im Papierkorb bleiben überall ausgeblendet.

**Wunsch 5 umgesetzt**: `status/lib/internal-checks.js` überwacht jetzt zusätzlich `customers`,
`tickets`, `runbooks` und `emergency`. Die Endpunkte sind einzeln geprüft — nur `runbooks` hat ein
`/readyz`, die anderen drei antworten auf `/healthz`. Damit die festen Monitore auch angelegt
werden, zieht `lib/db.js` die Liste jetzt aus `internal-checks.js` statt aus der eigenen
`LEGACY_LABELS`-Kopie (die bleibt nur noch für den einmaligen Import der alten `history.json` und
für die Kachel „doku Befehlswarteschlange").

## 2. Deep-Links (Auftrag 2, Architektur Z5)

Die Regex, die im Hash ausschließlich Ziffern zuließ (`status/public/app.js`, vormals Zeile 1441),
ist weg. Neu in `public/app.js`:

- `deepLinkParams()` liest den Parameter aus **beiden** Quellen — `location.search` *und* dem
  Query-Teil des Hash; der Hash gewinnt.
- `resolveCustomerParam()`: uuid (36 Zeichen, geprüft) → Auflösung über `central_id` im
  Kundencache; reine Zahl → lokale ID; unbekannte uuid → **kein** Filter statt eines falschen.
- `#/monitors?monitor=<id>` öffnet die Detailansicht. Der Monitorparameter wird nach dem Öffnen
  per `replaceState` wieder aus der Adresse genommen, damit derselbe Link ein zweites Mal greift.
- `stack:customer` der App-Shell setzt den Kundenfilter der Monitorliste und wechselt bei Bedarf
  auf den Reiter „Monitore".
- Alle vom Server erzeugten URLs (`attention`, `search`, `summary`) tragen `?customer=<uuid>`.

Live geprüft: `…/#/monitors?customer=<uuid>` und `…/?customer=<uuid>` setzen beide Reiter und
Filter korrekt; der Zeilenlink öffnet den richtigen Monitor.

## 3. Übersicht neu geordnet (Auftrag 3, UX 7)

`renderOverview()` ist neu geschrieben, Reihenfolge wie beauftragt:

1. **Störungen und Warnungen** als `.alert-card` (neue Klasse in `public/styles.css`): Titel mit
   Zeichen **und** Wort (`✕ Kritisch`, `! Warnung`, `i Hinweis`), Problemtext, dann als `.facts`:
   Alter (mit Zeitstempel), letzte erfolgreiche Prüfung, Kunde, — falls gepflegt — „Abhängig von",
   Wartungsfenster, Zuständig, dazu Quittierung/Eskalation/Ticket sobald gesetzt. Aktionsreihe:
   Quittieren · Übernehmen · Eskalieren · Ticket anlegen · Monitor öffnen.
2. **Betroffene Kunden** — Gruppierung der Alarme je Kunde mit Störungs-/Warnungszahl und den
   betroffenen Diensten.
3. **Backup & Heartbeat** als eigener Abschnitt (vorher eine `.fact`-Zeile neben der
   Festplattenbelegung).
4. **Zertifikate & Domains**, am kürzesten laufende zuerst, ohne Restlaufzeit ans Ende.
5. **Ohne Befund** — „n Dienste ohne Befund", aufklappbar (`<details>`).
6. **Details** — Stack-Dienste, Speicher, Verfügbarkeit 7 Tage.

**Alarmgruppierung**: gleicher Host (bzw. ohne Host: gleicher Kunde) **und** Zustandsbeginn im
selben Zwei-Minuten-Fenster **und** gleicher Schweregrad → eine Karte, der Rest als „n weitere
Alarme mit gleicher Ursache: …". Im Screenshot sichtbar: „Website" und „Mailserver SMTP" desselben
Kunden laufen als eine Karte.

Bewusste Abweichung von „genau eine `.btn-primary` je Ansicht": **Quittieren ist auf jeder
Alarmkarte primär.** Eine Alarmkarte ist eine abgeschlossene Arbeitseinheit mit genau einer
Hauptaktion; UX-Konzept Abschnitt 10 nennt für status ausdrücklich „Quittieren (in Alarmkarte)"
als Primäraktion. Ein Primärknopf nur auf der obersten Karte wäre in einer Liste gleichartiger
Karten willkürlich.

## 4. Datenmodell und Alarmbearbeitung (Auftrag 4)

Migration **4** in `status/lib/db.js`, rein additiv:

```sql
CREATE TABLE alert_acks (monitor_id INTEGER PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
                         acked_by TEXT NOT NULL, acked_at INTEGER NOT NULL, note TEXT, until INTEGER);
ALTER TABLE monitors ADD COLUMN owner TEXT;
ALTER TABLE monitors ADD COLUMN escalated_at INTEGER;
ALTER TABLE monitors ADD COLUMN escalated_to TEXT;
ALTER TABLE monitors ADD COLUMN ticket_ref TEXT;
ALTER TABLE monitor_state ADD COLUMN last_ok_at INTEGER;
```

`last_ok_at` wird bei der Migration einmalig aus `checks_raw` zurückgefüllt (sonst stünde bei jedem
bestehenden Monitor „nicht bekannt", obwohl die Rohdaten es hergeben) und danach von der
Prüfschleife fortgeschrieben — auch im Wartungsfenster, denn „zuletzt lief es" ist unabhängig von
der Verfügbarkeitsrechnung.

Neue Routen (alle `requireAdmin`, `:id` weiter über die zentrale Sichtbarkeitsprüfung
`findVisibleMonitor`):
`POST /api/monitors/:id/ack` (Notiz ≤ 500 Zeichen, optionale Frist 1 Minute … 7 Tage),
`/unack`, `/assign` (leer = Zuständigkeit aufheben), `/escalate` (Ziel ist Pflicht, leer → 400),
`/link-ticket` (≤ 200 Zeichen). Jede Länge/Grenze ist ein **ablehnender Schritt vor** dem
Schreiben, nicht eine Kürzung beim Lesen.

**Audit** im vorhandenen Änderungslog: jede dieser Handlungen schreibt eine Zeile in `alert_log`
(`kind` = `ack|unack|assign|escalate|ticket`, `channel_id` NULL, `detail` mit Person und Notiz).
Der Reiter „Alarme" heißt jetzt „Änderungslog" und übersetzt die `kind`-Schlüssel in Klartext;
Erfolg/Misserfolg steht mit Zeichen **und** Wort da, nicht mehr nur als `✓`/`✗`.

Erholt sich ein Monitor, verfallen Quittierung und Eskalation automatisch (`lib/scheduler.js`) —
sonst bliebe der nächste Ausfall desselben Monitors stumm auf `info`.

**„Ticket anlegen"** ist ein Link, kein Schreibzugriff:
`https://tickets.<domain>/#/new?customer=<uuid>&title=<Monitorname>&source=monitoring`
(Reihenfolge und Schreibweise der Parameter genau wie mit dem Tickets-Agenten vereinbart; `customer`
entfällt bei stackinternen Alarmen). Der Host kommt aus `window.stack.url("tickets")`, kein
Hostname im Code. Die dabei entstandene Ticketnummer trägt man über „Ticket verknüpfen" in der
Monitor-Detailansicht nach — status rät keine Nummer.

## 5. A11y (Auftrag 5)

- **Dialoge**: `openDialog()` ist die einzige Stelle, durch die alle vierzehn Dialoge dieser App
  gehen. Sie setzt jetzt `role="dialog" aria-modal="true"` und verknüpft die Überschrift per
  `aria-labelledby`, setzt den Fokus ins Panel (erstes bedienbares Element) und benutzt die
  Fokusfalle aus **`/shared/dialog.js`** (`window.stackDialog.trap/release`, mit
  `returnFocusTo`). Fehlt die Datei, greift eine eigene Falle von ~20 Zeilen. `overlay.remove()`
  bleibt die Schließ-Schnittstelle der Aufrufer und gibt den Fokus an den Öffner zurück.
  Live geprüft: Escape schließt, Fokus landet wieder auf dem „Quittieren"-Knopf.
- **Tabellen**: alle 14 Tabellenrenderer haben `<caption class="sr-only">` und `scope="col"`;
  die Lese-Tabellen zusätzlich `scope="row"` in der ersten Spalte. Leere Aktionsspalten-Köpfe
  haben einen `sr-only`-Namen. `wireTableRegions()` macht jeden `.table-wrap` fokussierbar
  (`role="region"` + `aria-label` aus der Caption) — sonst kommt niemand ohne Maus an die rechten
  Spalten.
- **Zeilenlinks**: in der Monitorliste ist der Name jetzt ein echter `<a>` (Tastatur, Strg-Klick,
  Screenreader-Name); die Zeile bleibt klickbar und delegiert an diesen Link.
- **Status nie nur Farbe**: `stateBadge()`/`severityBadge()` setzen Zeichen (`✓ ✕ ! – i`,
  `aria-hidden`) vor das Wort. Gilt auch für Festplattenbelegung und Änderungslog.
- **Live-Region**: zweite Region `#live-status`, die **nur bei Zustandswechsel** spricht — die
  Übersicht vergleicht eine Signatur aller Alarme und schweigt, wenn sich nichts geändert hat.
- **Shell-Vertrag 2.5**: Skip-Link als erstes Element, `<main id="main">`, `aria-label` an der
  Kontonavigation, `app-shell.css` nach `links.js`, `dialog.js` + `app-shell.js` vor
  `assistant-widget.js`.
- **Mobil**: Reiterleiste als waagerechter Scroller (`.tabs-scroller`); die Lese-Tabellen
  (Übersicht, Monitore) werden unter 720 px zu Karten (`is-cards` + `data-label`), die
  Verwaltungstabellen behalten den — jetzt fokussierbaren — Schiebebereich. Bei 390 px kein
  waagerechtes Scrollen der Seite.
- Die öffentliche Statusseite (`/p/*`, `public/public.*`) ist **unverändert**.

## 6. Assistent-Profil (Auftrag 6)

`GET /api/assistant/profile` liefert „Monitoring-Assistent" mit Einleitung, Platzhalter, den vier
beauftragten Beispielfragen und vier `capabilities` (alle `risk: "read"`).

**Es gibt kein Assistent-Backend in status**: `/api/assistant/interpret` existiert nicht, `OPTIONS`
darauf wird nicht beantwortet — das gemeinsame Widget blendet seinen Knopf deshalb aus. Ein Test
sichert genau das ab.

## 7. Ereignisse (Auftrag 7, Vertrag 2.3)

Neue Hülle **`status/lib/events.js`**: sie lädt `lib/stack-events.js` optional (die Datei gehört
dem Customers-Agenten und kam während dieser Umsetzung dazu) und ist ohne sie ein vollständiger
No-op. Die Prüfschleife ruft `emitStackEvent()` bedingungslos bei jedem Zustandswechsel auf
(`lib/scheduler.js`, genau dort, wo `transition` gesetzt ist — also einmal je Wechsel, nicht je
Prüflauf):

- `monitor.failed` bzw. `backup.heartbeat.missed` (bei `kind = "heartbeat"`) beim Übergang nach
  „gestört",
- `monitor.recovered` bei der Erholung,
- `customer_id` = `central_id` des Monitorkunden, `actor` = `{kind:"system", name:"status"}`,
  `subject.url` = Deep-Link auf den Monitor, `data` = `{kind, detail}`.

Die Hülle ruft `emitter.start()` (legt die Outbox-Tabelle an und startet den unref'ten
Versandtimer) und schluckt jeden Fehler: **eine Fachänderung darf nie an einem Ereignis
scheitern.** Ein ungültiger Typ wird von der Bibliothek verworfen, nicht geworfen.

Geprüft in `test/events.test.js` (4 Tests): Kopie vorhanden, Emitter startet, `monitor.failed`
liegt vollständig und schemakonform in der Outbox, `backup.heartbeat.missed`/`monitor.recovered`
sind gültige Typen, unbekannter Typ wirft nicht, kein Geheimnis im Rumpf. Der **Versand** selbst
ist hier nicht geprüft — dafür muss `customers` laufen (Orchestrator, Staging).

## 8. Tests und Sichtprüfung (Auftrag 8)

Neu: `status/test/ops-console.test.js` (12 Tests) —
`hostOf()`-Normalisierung, Bewertung jeder Befundsorte durch `collectAlerts()`, Gruppierung ±2 min,
`attention` (404 bei falschem Secret, AttentionItem-Form, ISO-`since`, keine Geheimnisse),
`search` (Mindestlänge, Monitore/Domains/Vorfälle, uuid in der URL), Quittieren (→ `info`,
„(quittiert von …)", Eintrag im Änderungslog, Aufheben), Zuweisen/Eskalieren/Ticketbezug samt
Ablehnung leerer bzw. zu langer Werte, Adminpflicht und 404 für unbekannte Monitore, `/api/attention`
für die Oberfläche, Assistent-Profil ohne `interpret`, die vier neuen überwachten Module, sowie ein
Quelltext-Wächter für den Deep-Link-Parser.
Dazu `status/test/events.test.js` (4 Tests, siehe Abschnitt 7).
Angepasst: `test/customers-sync.test.js` (Migrationsliste `[1,2,3,4]`, neue Summary-Form).

**Gesamt: 188 Tests grün** (`<node22> --test "test/*.test.js"`; Ausgangsstand 172).

Playwright, hell **und** dunkel, 1366 × 900 und 390 × 844, alle sieben Reiter, mit axe-core 4.13
(WCAG 2.0/2.1/2.2 A+AA + best-practice):

- **Keine einzige Verletzung in status-eigenem Markup** — nach zwei Korrekturen, die der Lauf
  gefunden hat: der Kundenfilter (`#filter-customer`) hatte keinen Namen, und die maskierten
  Felder (Heartbeat-Adresse, Webhook-Adresse, Statusseiten-Adresse) hatten keine Beschriftung.
  Beides behoben (`aria-label`, neuer dritter Parameter an `maskedFieldHtml`).
- Zwei verbleibende Befunde liegen **außerhalb** meiner Dateihoheit, siehe „Wünsche".

Screenshots in `docs/plans/qa/status/`: `uebersicht-hell-1366.png`, `uebersicht-dunkel-1366.png`,
`uebersicht-hell-390.png`, `uebersicht-dunkel-390.png`, `monitore-hell-1366.png`,
`dialog-quittieren-hell-1366.png`.

Handbuch: **`docs/module/status.md`** (Struktur wie `tickets.md`), Verweis in
`docs/module/README.md` eingetragen.

---

## Wünsche an andere Bereiche

1. **`shared/tokens.css`, `.badge` (Shell/Design)** — im **hellen** Thema unterschreitet die
   getönte Bauform 4,5:1: `--danger #dc2626` auf `color-mix(… 10%)` ≈ **3,89:1**,
   `--warn #8a6400` ≈ **4,43:1**, `--ok #3f7d4e` ≈ **4,10:1** (axe, serious). Im dunklen Thema
   sauber. Das ist Bestand und betrifft jede App; die neue Übersicht macht es nur sichtbarer, weil
   dort viele Etiketten nebeneinander stehen. Vorschlag: Schriftfarbe im Etikett abdunkeln, z. B.
   ```css
   .badge { color: color-mix(in srgb, var(--state) 78%, var(--text)); }
   :root[data-theme="dark"] .badge { color: var(--state); }
   ```
   (dunkles Thema unverändert lassen — dort sind die Zustandsfarben helle Pastelltöne).
   Zustand ist in status nie allein an der Farbe abzulesen (Zeichen + Wort), der Befund ist also
   kein Blocker, gehört aber vor dem Verkauf behoben.
2. **`shared/app-shell.js` / `app-shell.css` (Shell/Design)** — axe meldet `target-size` (serious)
   für `a[aria-label="Wissen"]` in der Hauptnavigation: „partially obscured, smallest space is
   12px by 44px". Bei 1366 px überlappen außerdem die Beschriftungen „Werkzeuge" und der
   Kundenchip sichtbar (siehe `docs/plans/qa/status/uebersicht-hell-1366.png`, Kopfzeile). Die
   Navigation braucht bei dieser Breite einen Umbruch oder ein Überlaufmenü.
3. **`customers` (Customers-Kern)** — `status/lib/stack-events.js` ist inzwischen da und
   angebunden; bitte im Staging einmal bestätigen, dass `POST /api/internal/events` die drei
   status-Typen annimmt und die Outbox leert (lokal nicht prüfbar, weil der Kundenstamm nicht
   lief).
4. **`customers/lib/console/modules.js` (Customers-Kern)** — status meldet `attention`, `search`
   und `summary`; bitte alle drei `capabilities` eintragen und `customerAware: true` setzen.
5. **Caddy (Orchestrator)** — `status` verlangt für die neuen Routen `CUSTOMERS_INTERNAL_SECRET`
   in der Umgebung; die Variable steht bereits in `docker-compose.yml` (Zeile 512), es ist nichts
   nachzutragen. Beim Snippet `console_api` gilt für `status.<domain>` dieselbe `route {}`-Regel
   wie überall (der Vorfall vom 16.09. mit `strip_client_identity` nach `forward_auth` betraf
   genau diesen Host).

## Nicht umgesetzt (und warum)

- **Echte Alarm-Abhängigkeiten**: laut Vertrag Abschnitt 5 ausdrücklich nicht in dieser Runde. Die
  Karte zeigt eine `dependsOn`-Angabe an, wenn sie am Monitor gepflegt ist, leitet aber nichts ab
  und erfindet nichts. Ein Formularfeld dafür gibt es bewusst noch nicht.
- **Ereignis-*versand* live**: die Outbox wird nachweislich gefüllt, aber ob `customers` die
  Ereignisse annimmt, konnte lokal nicht geprüft werden (kein laufender Kundenstamm) — siehe
  Wunsch 3.
- **`code-simplifier`/`code-review` als Unteragenten**: der Rahmen (Abschnitt „Repo, Werkzeuge,
  Grenzen") verbietet Agentenketten. Der Diff geht in die Review-Runde des Orchestrators.
- **Prüfung im echten Stack** (Container, Caddy, SSO, Kundenstamm): gehört zum Deploy und liegt
  beim Orchestrator. Lokal lief status hinter dem Dev-Proxy mit echten Demo-Daten; die
  Console-API (`/api/console/nav`) antwortete erwartungsgemäß mit 502, weil kein `customers` auf
  4001 lief.

## Fallen für die nächste Runde

- **`app.get("*")` fängt nur GET**: `OPTIONS /api/assistant/interpret` läuft deshalb sauber ins
  404 der Express-Vorgabe — genau das will der Widget-Vertrag. Wer dort einen generischen
  `app.all("*")`-Fänger einbaut, schaltet das Assistent-Widget in status versehentlich ein.
- **`headerUtf8()` und Tests**: `fetch()` im Test codiert Kopfzeilen anders als Caddy; ein Umlaut
  im `X-Authentik-Name` kommt als Ersatzzeichen an. In `test/ops-console.test.js` steht deshalb
  bewusst ein ASCII-Name; die Umlaut-Dekodierung ist in `test/customers-trash.test.js` abgedeckt.
- **Statische Dateien haben `maxAge: "5m"`**: bei der Sichtprüfung nach einer Änderung an
  `public/app.js` sieht man ohne `fetch(url, {cache: "reload"})` minutenlang den alten Stand.
- **Migration 4 läuft vor dem Tabellen-Rebuild aus Schritt 3** (der bewusst außerhalb der
  Transaktion liegt). Das ist unkritisch, weil Schritt 4 nur `monitors`/`monitor_state` anfasst
  und Schritt 3 nur `customers` neu baut — wer künftig eine Migration schreibt, die `customers`
  berührt, muss diese Reihenfolge im Kopf haben (`lib/db.js`, Kommentar bei
  `migrateCustomersCreatedAtDefault`).

---

# Korrekturrunde 1 (2026-09-22, nach Review)

Quellen: `docs/plans/2026-09-22-review1-fachlogik.md` (Befunde 2, 7, 15, 20, 21),
`…-review1-frontend.md` (B1, B20, B23), `…-review1-sicherheit.md` (A14) sowie die
Staging-Beobachtung „`/api/internal/search?q=mu` liefert 0".
**Tests danach: 193 grün, 0 rot** (vorher 188).

## Befund 2 (P1) — `owner` war der Anzeigename, „Meine Arbeit" blieb leer

Die Attention Queue vergleicht `owner` mit `X-Authentik-Username`; status lieferte den
Anzeigenamen. Korrektur nach Vorgabe des Orchestrators:

- **Migration 5** (additiv): `alert_acks.acked_by_name`, `monitors.owner_name`. Bestandszeilen
  bekommen ihren bisherigen Wert in die neue Namensspalte kopiert; der Username lässt sich für sie
  nicht rekonstruieren und bleibt, wie er ist. Das betrifft ausschließlich Zeilen, die zwischen
  Migration 4 und 5 entstanden sind — im Staging genau die Testquittierungen.
- `status/server.js`: neuer Helfer `actor(req)` → `{ username, name }` aus
  `X-Authentik-Username` / `X-Authentik-Name`, ersetzt `actorName()` an allen fünf Stellen.
  `/api/me` liefert jetzt zusätzlich `username`.
- `AttentionItem`: `owner` = **Username**, `ownerName` = Anzeigename. Zusätzlich
  `ownerUsername` (derselbe Wert wie `owner`) — der Review schlug diese Schreibweise vor, der
  Orchestrator entschied für `owner`; beide Felder auszuliefern kostet nichts und lässt die
  Console auf jedem der beiden Namen filtern. **Abstimmbedarf**: `tickets` muss dieselbe
  Entscheidung treffen, sonst ist die Inkonsistenz nur verschoben.
- `POST …/assign` **ohne** `owner` im Rumpf heißt jetzt „der angemeldete Nutzer übernimmt" — die
  Oberfläche schickt keinen Namen mehr, der serverseitig wieder einem Konto zugeordnet werden
  müsste. Ein fremder Name bleibt Freitext und steht in beiden Spalten. Neue Aktion `unassign`
  in der Alarmkarte, statt den Knopftext auszuwerten.
- Angezeigt wird überall `ownerName` bzw. `ack.byName`; der Username erscheint nie in der
  Oberfläche, wohl aber im Änderungslog (`Anna Schmidt (a.schmidt) ist zuständig`).

Live geprüft (Dev-Proxy, Port 4002): `/api/me` → `username`, `ack` → `{ackedBy:"m.haeberle",
ackedByName:"Moritz"}`, Fan-out-Item → `owner:"m.haeberle"`, `ownerName:"Moritz"`, Problemtext
„(quittiert von Moritz)".

## Befund 7 (P2) — Ereignis lag außerhalb der Transaktion des Zustandswechsels

`lib/scheduler.js`: `monitor_state`-Update, `last_ok_at`, Vorfall öffnen/schließen, Verfall von
Quittierung/Eskalation **und** `emitTransitionEvent()` laufen jetzt in einer
`db.transaction(...)`. `dispatchAlerts()` bleibt bewusst draußen — es spricht mit dem Netz und
dürfte keine Schreibsperre halten.

Damit der allererste `emit()` innerhalb der Transaktion gelingt, legt `lib/events.js` die
Outbox-Tabelle jetzt **synchron** an (`adapter.init()` selbst aufrufen) und startet den
Versandtimer erst danach; vorher hing das an `start()`, das asynchron ist.

Neuer Test (`test/events.test.js`): ein Heartbeat ohne Signal läuft durch `evaluateMonitor` — nach
dem Aufruf stehen Zustand `down`, ein offener Vorfall und das Ereignis
`backup.heartbeat.missed` gemeinsam da.

## Befund 15 (P2) — Kundenakte las den ganzen Stack

`collectAlerts(db, { …, customerId })` engt Monitore, Quittierungen und Störungsmeldungen schon
in SQL ein (`WHERE m.customer_id = ?`). `GET /api/internal/customers/:centralId/summary` benutzt
das statt des nachgelagerten `.filter()`. Test: mit `customerId` kommen nur Befunde dieses Kunden,
ohne kommen die stackinternen dazu.

## Befund 20 / 21 (P3)

- Toter Ternär in `lib/attention.js` (`row.kind === "heartbeat" ? "critical" : "critical"`) zu
  `severity: "critical"` vereinfacht.
- `lib/search.js`: Teilen sich mehrere Kunden einen Host, bekommt der Domain-Treffer **keinen**
  Kunden mehr (vorher den des zuerst gelesenen Monitors, die übrigen verschwanden). `sub` nennt
  die Zahl: „2 Monitore · 2 Kunden". Eigener Test.

## Staging: `search?q=mu` lieferte 0 — geprüft und behoben

Die Demo-Monitore heißen `Website`, `Mailserver`, `Zertifikat`, `Blacklist Mailserver`,
`Domain-Ablauf`, `E-Mail-Sicherheit`, `DNS-Änderung`, `Mailserver SMTP`, Ziele sind
`example.com`/`example.org`. **Keiner** enthält „mu" — nur die Kundennamen („Musterbau GmbH",
„Kanzlei Muster & Partner"). Die 0 war also korrekt, aber nutzlos: wer einen Kunden sucht, will
dessen Monitore sehen. `lib/search.js` bewertet den Kundennamen jetzt mit (Gewicht 0,7, unter
Name 1,0 und Ziel 0,9). Live geprüft: `q=mu` liefert jetzt die Monitore von „Musterbau GmbH".

## Frontend B1 / B20 / B23

- **B1**: Der Name bleibt im `<th scope="row">` — er *ist* die Zeilenüberschrift und benennt für
  Screenreader jede Zelle der Zeile; ihn in ein `<td>` zu verschieben, hieße Semantik gegen einen
  CSS-Selektor einzutauschen. Stattdessen steht der Bezugsrahmen jetzt zusätzlich in
  `status/public/styles.css`:
  `.data-table tbody tr:has(> :is(td, th) > .row-link) { position: relative; }`
  Damit ist status unabhängig davon, wann die Korrektur in `shared/tokens.css` landet — und die
  Regel bleibt richtig, wenn sie ankommt (identische Bedingung, keine Überschreibung).
- **B20**: Der zusätzliche Zeilen-Klickzuhörer ist entfernt; `.row-link::after` erledigt es
  allein.
- **B23**: `style="cursor:pointer"` raus, `.monitor-row { cursor: pointer }` in `styles.css`.

## Sicherheit A14

- `status/server.js`, Summary: Kommentar am Statusseiten-Token — teilbar und `policy: "open"`,
  also keine Rechteumgehung, aber ein bearer-artiger Wert in einer Fan-out-Antwort, den beim
  nächsten Umbau niemand für harmlos halten soll.
- `lib/scheduler.js`: `detail` wird vor dem Emit auf 300 Zeichen gekappt (`shortDetail()`).
  Vorher konnte eine lange Whois- oder DNS-Diff-Meldung `data` über 4 KB treiben — `validateEvent`
  verwirft das Ereignis dann **komplett und still**, ausgerechnet beim interessanten Ausfall.
  Eigener Test.

## Nicht geprüft in dieser Runde

Die Sichtprüfung im Browser fiel aus: der Playwright-MCP-Server war während der Korrekturrunde
nicht verbunden. Die Änderungen an der Oberfläche (B1/B20/B23, `ownerName` in Karte und
Detailansicht, neue `unassign`-Aktion) sind **nicht** visuell nachgeprüft, nur durch Tests und
einen Smoke-Test der API abgesichert. Die Screenshots in `docs/plans/qa/status/` zeigen den Stand
vor der Korrekturrunde. Bitte in der QA-Nachher-Runde einmal die Monitorliste anklicken (Zeile
trifft den richtigen Monitor, Abzeichen sind klickbar) und die Alarmkarte mit Zuständigkeit
ansehen.

Weitere Nennungen von `status/` in den Berichten sind **positive** Beispiele (`deepLinkParams()`
als Vorlage für go/speak/customers, `shared/dialog.js`-Nutzung als Vorlage für know/pass/…) oder
liegen beim Orchestrator (Caddy-Importreihenfolge). Befund 19 (unvereinbare Score-Skalen) wird in
`customers/lib/console/search.js` gelöst; status liefert bereits 0–1.
