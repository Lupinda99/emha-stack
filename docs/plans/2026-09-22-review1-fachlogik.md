# Review-Runde 1 — Reviewer C: Fachlogik, Daten, Tests

Branch `feat/ops-console`, Basis `b1166ac`, Arbeitsbaum `C:\Users\User\emha-stack`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md`.
Geprüfte Pfade: `customers/`, `tickets/`, `status/`, `runbooks/`, `emergency/`, `go/`, `speak/`,
`know/`, `doku/central-customers.js`, `doku/public/deep-link.js`, alle neuen Tests.
Nur gelesen, nichts geändert.

**Hinweis zur Prüftiefe:** die Suiten ließen sich lokal nicht vollständig ausführen —
`better-sqlite3` in den `node_modules` ist gegen NODE_MODULE_VERSION 127 (Node 20) gebaut, lokal
läuft Node 24 (137). Reine JS-Tests liefen (`customers/test/console-modules.test.js` 5/5,
`customers/test/client-copies.test.js` 4/4, Kopien byteidentisch bestätigt). Alles Weitere ist
statische Prüfung gegen den Vertrag.

## Befunde

| # | Schwere | Datei:Zeile | Beleg | Befund und Fix |
|---|---|---|---|---|
| 1 | **P1** | `customers/lib/db.js:170` + `customers/lib/reconcile.js:114` | `ON CONFLICT(kind, app, subject_id) DO UPDATE SET subject_label = …, last_seen = excluded.last_seen` (kein `resolved_at = NULL`) | `resolved_at` wird nirgends im Repo zurückgesetzt (`grep resolved_at customers/`). Ablauf: App meldet Syncfehler → Befund offen. Nächster Lauf ohne Fehler → `closeFinding()` setzt `resolved_at`. **Jeder weitere Syncfehler derselben App ist danach für immer unsichtbar** (Attention Queue filtert `WHERE f.resolved_at IS NULL`, `listFindings` ebenso). Gilt genauso für `unadoptiert`. Fix: in `upsertFinding()` `resolved_at = NULL` in die `DO UPDATE SET`-Liste aufnehmen und das manuelle „Ignorieren" stattdessen über ein eigenes Feld (`ignored_until`/`ignored_at`) halten, das `upsertFinding` nicht anfasst. |
| 2 | **P1** | `customers/lib/console/attention.js:77` vs. `tickets/lib/console.js:138` | `items.filter((i) => i.owner && i.owner === username)` — tickets liefert `owner: names.get(row.assignee) \|\| row.assignee`, also den **Anzeigenamen** | `mine=1` vergleicht `X-Authentik-Username` (`a.schmidt`) mit dem Anzeigenamen (`Anna Schmidt`) → die Ansicht „Nur meine" ist im Betrieb immer leer. status liefert ebenfalls Anzeigenamen (`status/server.js:actorName()` → `user.name`, `status/lib/attention.js:280`). Der Test `customers/test/console-api.test.js:139` bemerkt es nicht, weil sein Stub `owner: "a.schmidt"` liefert — genau das, was tickets **nicht** liefert (`tickets/test/console.test.js:130` erwartet `"Anna Schmidt"`). Fix: `AttentionItem` um `ownerUsername` erweitern (Vertrag 2.1 ergänzen) und `mine` darauf filtern; `owner` bleibt der Anzeigename. |
| 3 | **P1** | `customers/lib/console/fanout.js:52` + `doku/central-customers.js:239,391` | `for (const item of raw.items.slice(0, MAX_ITEMS))` (MAX_ITEMS = 25) — Sortierung nach Severity erst danach in `attention.js:79` | doku baut `items` in Abfragereihenfolge: bis zu **200 Offline-Agenten** (`LIMIT 200`) vor bis zu 200 RMM-Alarmen, `return { items }` ohne Sortierung. Ab 25 offline gemeldeten Agenten verschwinden alle `critical`-Alarme aus der Attention Queue — genau der Fall, vor dem der Dateikopf von `attention.js:9` warnt („ein kritischer Alarm verschwände … und niemand merkte es"). Fix: in `buildAttention()` vor `return` nach Severity sortieren **und** in `sanitizeAttentionItems()` erst sortieren, dann kappen (oder den Vertrag 2.2 um „nach Severity sortiert, höchstens 25" ergänzen und alle Module darauf festnageln). |
| 4 | P2 | `customers/lib/console/modules.js:37` | `{ slug: "speak", … capabilities: ["summary", "search"] }` | speak hat **kein** `/api/internal/search` (`speak/server.js:114-122`: der Router kennt nur `/customers/:centralId/summary`). Jede Console-Suche fragt speak, bekommt 404, speak landet über den Negativ-Cache dauerhaft in `degraded` → die Oberfläche zeigt bei jeder Suche „Ansagen nicht erreichbar". Fix: `capabilities: ["summary"]`. |
| 5 | P2 | `customers/lib/console/modules.js:30,40` | `emergency … capabilities: ["summary", "search"]`, `go … capabilities: ["summary", "search"]` | Beide Module haben in dieser Runde ein `/api/internal/attention` gebaut (`emergency/server.js:131`, `go/routes/internal.js:70`), das die Console wegen `allowedWithCapability("attention", …)` **nie** aufruft. Unvollständige Notfallhandbücher und abgelaufene go-Links erscheinen nirgends. Fix: `"attention"` in beide Capability-Listen aufnehmen (und `console-modules.test.js` um eine Prüfung „jede deklarierte Capability hat eine Route" erweitern, siehe Testlücke 8). |
| 6 | P2 | `customers/lib/console/cache.js:3-5`, `fanout.js:155`, `search.js:146` | Kommentar: „Der Cache-Schlüssel enthält BEWUSST KEINEN Nutzer: die Antwort eines Moduls hängt nicht am Nutzer" — zugleich `"X-Console-Groups": (…).join("\|")` und `keyOf: (m) => \`search:${m.slug}:${q}:${limit}:${customer…}\`` | Die Begründung stimmt heute nur zufällig: tickets und status werten den Kontext ausdrücklich nicht aus, know auch nicht (`know/server.js:158`). Sobald ein Modul den Vertrag 1.1 („Jede App wendet ihre eigenen Sichtbarkeitsregeln an") tatsächlich umsetzt, liefert der Cache die gefilterte Antwort eines fremden Nutzers aus. Fix: `groups` (sortiert, gehasht) in `keyOf` aufnehmen, oder die Header nicht senden, solange kein Modul sie auswertet — beides ist vertretbar, der jetzige Mittelweg ist die Falle. |
| 7 | P2 | `tickets/server.js:520`, `status/lib/scheduler.js:237,245` | `})();` … `emitTicketEvent("ticket.created", ticket, { actor, now });` — nach dem Commit | Vertrag 2.3 und der Kopf von `client/stack-events.js:35` verlangen `db.transaction(() => { insertTicket(); events.emit(…) })()`. Bei `ticket.created` und in der Prüfschleife von status liegt der Emit außerhalb jeder Transaktion; ein Absturz dazwischen lässt Ticket bzw. Zustandswechsel ohne Ereignis zurück. Innerhalb von `setStatus` (`tickets/server.js:454`) ist es richtig gelöst — die Inkonsistenz ist der eigentliche Befund. Fix: `emitTicketEvent` in die `db.transaction`-Hülle ziehen, in `evaluateMonitorInner` die drei Schreibvorgänge + Emit in eine Transaktion klammern. |
| 8 | P2 | `customers/client/stack-events.js:380` + `:428` | `await adapter.fail([row.event_id], { … dead_at: now(), … })` … später `if (result.sent) await adapter.remove(ids);` mit `ids = rows.map(r => r.event_id)` | In einem Batch mit einer unlesbaren `payload_json` wird diese Zeile erst als Dead-Letter markiert und dann mit allen anderen gelöscht — entgegen der Zusage im Dateikopf (`:18` „Tote Einträge werden NICHT gelöscht"). Der Befund geht dem Abgleich-Dashboard verloren. Fix: die als tot markierten IDs aus `ids` entfernen, bevor `remove()` läuft (z. B. `postBatch` gibt `deadIds` zurück). |
| 9 | P2 | `customers/lib/console/events.js:79` + `client/stack-events.js:401,443` | `if (v.error) return { error: \`Ereignis ${i + 1}: ${v.error}\` };` → 400 → `const permanent = res.status >= 400 && res.status < 500 …` → `const dead = result.permanent \|\| …` für **alle** Zeilen des Batches | Ein einziges ungültiges Ereignis (Versionsversatz zwischen App und Kundenstamm, z. B. ein Typ, den der Katalog der App schon kennt, der des Kundenstamms noch nicht) setzt bis zu 100 gültige Ereignisse endgültig auf `dead_at`. Fix: `ingest()` soll ungültige Ereignisse einzeln als `rejected` zählen und die gültigen annehmen (`{ accepted, ignored, rejected }`), statt den Batch zu verwerfen. |
| 10 | P2 | `tickets/lib/console.js:221-256` + `customers/lib/cockpit.js` (`MAX_ITEMS = 8`) | `summaryItems` pusht bis zu 5 `kind:"ticket"` + 2 `kind:"count"` + n `kind:"contract"` + zuletzt `{ kind:"count", label:"Aktive Verträge" }` | `sanitizeSummaryItems(raw, { maxItems: 8 })` kappt hart bei 8. Bei fünf offenen Tickets bleibt genau ein Vertrag übrig und die Zeile „Aktive Verträge" fällt immer weg. Fix: `ticketLimit` auf 3 senken oder die Zähler zuerst pushen, damit die Kachel ihre Kernaussage behält. |
| 11 | P2 | `tickets/lib/console.js:105` | `if (row.due_at && row.due_at >= bounds.start && row.due_at <= bounds.end) return { key: "faellig_heute", … }` | Es gibt keine Regel für **überfällige** Tickets: ein Ticket mit `due_at` von gestern fällt aus der Attention Queue heraus (die SLA-Regeln greifen nur, wenn SLA-Fristen gesetzt sind). „Heute fällig" ist sichtbar, „seit drei Tagen überfällig" nicht. Fix: eine Regel `faellig_ueberfaellig` (severity `warning`) vor `wartet_kunde` einhängen. |
| 12 | P2 | `customers/lib/trash.js:49-57` + `customers/lib/console/events.js:92` | `purgeCustomerRow`: `DELETE FROM contacts …`, `UPDATE customers SET purged_at = …, notes = NULL, …` — `events`, `reconcile_findings` und `console_prefs` bleiben unberührt | Nach dem endgültigen Löschen („systemweit", Kopf von `trash.js:2`) stehen Kundenname, Ticketnummern und Ticketbetreffe (`events.subject_label`, `data.title`) noch bis zu 180 Tage in `events`, dazu in `reconcile_findings.detail_json` und in `console_prefs.recentCustomers`/`activeCustomer` unbefristet. Fix: `purgeCustomerRow` um `DELETE FROM events WHERE customer_id = ?`, `DELETE FROM reconcile_findings WHERE customer_id = ?` und ein Aufräumen der Prefs ergänzen. |
| 13 | P2 | `customers/lib/reconcile.js:57-89` + `customers/server.js:825` | `closeFinding(db, { kind: "dubletten-verdacht", app: "customers", subjectId: [req.params.id, target.id].sort().join("\|") })` | Geschlossen wird nur der Paar-Befund aus `findSimilarNames`. Der Migrations-Befund aus `ensureNameUniqueIndex` (`customers/lib/db.js:209`, `subjectId: d.name_norm`) bleibt nach dem Merge offen stehen, ebenso jeder Paar-Befund, dessen Namen später wieder auseinanderlaufen — `findSimilarNames` schließt nie. Fix: im Merge zusätzlich `subjectId: name_norm` schließen; in `findSimilarNames` am Ende offene `dubletten-verdacht`-Befunde schließen, deren Paar nicht mehr gefunden wurde (in Verbindung mit Befund 1 gelöst). |
| 14 | P2 | `customers/lib/console/attention.js:65-90` | `if (!list.length) quiet += 1;` … `if (customer) items = items.filter(…)` … `healthy: { modules: quiet, summary: … }` | `quiet` wird **vor** dem Kunden-/`mine`-Filter gezählt. Bei aktivem Kundenfilter steht dann z. B. „2 Systeme ohne Befund" über einer leeren Liste, obwohl sieben Module gefragt wurden und keines für diesen Kunden etwas meldet. Die Zahl ist für den Nutzer nicht interpretierbar. Fix: `quiet` nach dem Filtern je Modul neu bestimmen (`mods.length - Module mit ≥1 gefiltertem Eintrag - degraded.length`). |
| 15 | P2 | `status/server.js:104` | `const alerts = collectAlerts(db, { now: Date.now(), baseUrl: PUBLIC_BASE_URL }).filter((a) => a.customer && a.customer.localId === customer.id);` | `collectAlerts` liest alle Monitore, alle `monitor_state`, alle `alert_acks` und alle Wartungsfenster, um danach auf einen Kunden zu filtern. Die Kundenakte ruft das je Kunde auf (ohne Console-Cache, der Cockpit-Pfad geht an `cache` vorbei). Fix: `collectAlerts` einen optionalen `customerId`-Parameter geben, der in `monitorRowsWithState()` als `WHERE m.customer_id = ?` landet. |
| 16 | P2 | `speak/UsersUserAppDataLocalTempclaudeC--Users-User2841d8c-cb3b-4750-a9f4-2abf93cf0d03scratchpadspeak-dev-dataspeak.db` | `git diff --name-only b1166ac..HEAD \| grep -i scratch` → genau diese Datei, 0 Byte, neu in `113a6e9` | Eine leere SQLite-Datei mit einem zusammengeklebten Windows-Pfad als Dateinamen ist versehentlich committet worden (ein `SPEAK_DATA_DIR` mit Windows-Pfad ist relativ aufgelöst worden). Fix: Datei entfernen; zusätzlich prüfen, ob `speak/db.js` absolute Windows-Pfade in `SPEAK_DATA_DIR` korrekt behandelt oder still ein Verzeichnis unter dem Repo anlegt. |
| 17 | P3 | `customers/lib/console/search.js:58-68` | `const like = \`%${q}%\`;` … `WHERE c.name LIKE ? OR …` | `%` und `_` aus der Nutzereingabe wirken als SQL-Wildcards: die Eingabe `%` (oder ein Name mit Unterstrich) liefert die gesamte Kundenliste. Fix: `q` escapen (`replace(/[%_\\]/g, "\\$&")`) und `ESCAPE '\'` an die LIKE-Klauseln hängen — dieselbe Stelle gibt es in `tickets/lib/console.js:156`. |
| 18 | P3 | `runbooks/server.js` (`runUrl`), `go/routes/internal.js:75,95` | `const runUrl = (id) => \`${PUBLIC_BASE_URL}/#/runs/${id}\`;`, `const url = \`${baseUrl}/app/#/mailing/${r.mailing_id}\`;` | Vertrag 2.2 verlangt „URLs absolut … **mit** `?customer=<centralId>`". runbooks (attention/search, Detaillinks) und go (attention/search) hängen den Parameter nicht an; die Shell verliert beim Sprung den Kundenkontext. tickets, status, emergency und doku machen es richtig. Fix: `?customer=` anhängen, wo die Zeile einen Kunden hat. |
| 19 | P3 | `customers/lib/console/search.js:159` | `(buckets.get(key) \|\| []).sort((a, b) => b.score - a.score)` | Die Module liefern unvereinbare Skalen: status 0–1 (`status/lib/search.js:35-42`), tickets 0–1, know `ts_rank` 0–1, runbooks/emergency/go 1–2, die eigene Kundensuche 50/100. In gemischten Gruppen (`docs` = doku + emergency + speak + go) gewinnt damit die Skala, nicht die Relevanz. Fix: in `sanitizeSearchResults` auf 0–1 normieren (Modulmaximum) oder die Skala im Vertrag 2.1 festschreiben. |
| 20 | P3 | `status/lib/attention.js:162` | `severity: row.kind === "heartbeat" ? "critical" : "critical",` | Toter Ternär — beide Zweige liefern `critical`. Entweder war eine andere Severity gemeint oder die Zeile gehört zu `severity: "critical"` vereinfacht. |
| 21 | P3 | `status/lib/search.js:99-108` | `const entry = { type: "domain", label: host, … customer, … }; seenDomains.set(host, { entry, monitors: 1 });` | Teilen sich zwei Kunden einen Host, bekommt der Domain-Treffer den Kunden des zuerst gelesenen Monitors und der zweite Kunde verschwindet. Fix: bei mehreren Kunden `customer: null` setzen und im `sub` die Zahl nennen. |
| 22 | P3 | `runbooks/server.js` (`/api/internal/search`) | `const hay = \`${t.name} ${t.description} ${t.category}\`.toLowerCase();` | Ist `description` oder `category` `NULL`, steht der String `"null"` im Heuhaufen — die Suche nach „null" trifft dann jede Vorlage. Fix: `[t.name, t.description, t.category].filter(Boolean).join(" ")`. |
| 23 | P3 | `customers/lib/console/prefs.js:46-51` + `console-api.js:152` | `customerRef(raw)` prüft nur Typ und Länge; `PUT /api/console/prefs` schreibt `activeCustomer` ungeprüft | Der aktive Kunde ist laut Vertrag 1.1 reiner Anzeigezustand — trotzdem kann der Kundenchip dauerhaft einen erfundenen oder längst gelöschten Namen tragen. Fix: `activeCustomer.id` beim Schreiben gegen `liveCustomer(db, id)` prüfen und Name/Nummer aus der Zeile übernehmen. |
| 24 | P3 | `know/lib/visibility.js:49` + `know/server.js:160` | `if (!id) return { sql: "TRUE", params: [] };` — Kommentar in server.js: „ohne ihn (oder mit falschem centralId) dürfen NIE die ‚kunde'-Einträge eines anderen Kunden durchsickern" | Ohne aktiven Kunden (der Normalfall, `search.js:141` hängt `&customer=` nur bei gesetztem Kunden an) filtert die Console-Suche gar nicht — der Kommentar sagt das Gegenteil. Fachlich harmlos (know hat laut `visibility.js:3` bewusst keine ACL), aber der Kommentar ist irreführend. Umgekehrt fallen **mit** aktivem Kunden alle `visibility='intern'`-Einträge aus der Palette, obwohl sie in der know-Oberfläche sichtbar sind. Fix: Kommentar an das Verhalten angleichen und `intern` in die Klausel aufnehmen (`visibility IN ('alle','intern') OR (visibility='kunde' AND …)`). |
| 25 | P3 | `customers/server.js:832` | `app.get("/api/reconcile", (req, res) => { … syncStates: reconcile.syncStates(db) … })` — ohne `requireAdmin` | `ignore` und `run` sind Administratoren vorbehalten, das Lesen nicht. `syncStates` enthält `lastError`-Strings aus den Apps (Verbindungs- und Datenbankfehler im Klartext). customers ist ein `return True`-Modul, jeder angemeldete Nutzer sieht das. Fix: `requireAdmin` auch auf die Leseroute, oder `lastError` für Nicht-Administratoren auf „Fehler" kürzen. |

## Fehlende kritische Tests (10, konkret)

1. **Kappung vor Sortierung** (Befund 3): ein Stub-Modul liefert 30 Einträge, `info` zuerst, `critical` an Position 28 — der Test muss belegen, dass `critical` in `/api/console/attention` ankommt. Fehlt in `customers/test/console-api.test.js`.
2. **`mine=1` gegen echte Moduldaten** (Befund 2): `customers/test/console-api.test.js:139` benutzt einen Stub mit `owner: "a.schmidt"`, `tickets/test/console.test.js:130` erwartet `"Anna Schmidt"`. Es fehlt ein Test, der beide Formate gegeneinander hält (Vertragstest über das `AttentionItem`-Schema, nicht über einen Stub).
3. **Wiederaufleben eines Befunds** (Befund 1): `recordSyncStatus` Fehler → ok → Fehler; erwartet wird, dass der dritte Schritt wieder in `listFindings()` und in der Attention Queue steht. `customers/test/reconcile.test.js` prüft nur Fehler → ok.
4. **Cache-Isolation zwischen Nutzern** (Befund 6): zwei Aufrufe mit unterschiedlichen `X-Authentik-Groups` gegen ein Stub-Modul, das nach `X-Console-Groups` filtert — der zweite Nutzer darf nicht die Antwort des ersten bekommen.
5. **Ereignis in der Transaktion** (Befund 7): eine Ticketanlage, die nach dem Insert scheitert (z. B. Constraint), darf keine Zeile in `event_outbox` hinterlassen. Bisher gibt es keinen Rollback-Test.
6. **Löschkonzept** (Befund 12): nach `POST /api/customers/:id/purge` darf `GET /api/console/timeline?customer=<id>` nichts mehr liefern und `console_prefs` den Kunden nicht mehr nennen.
7. **Capability = vorhandene Route** (Befunde 4/5): `console-modules.test.js` soll für jede in `MODULES` deklarierte Capability prüfen, dass die zugehörige App-Datei die Route registriert (statischer `grep` über `<slug>/server.js` genügt und hätte speak, emergency und go gefunden).
8. **Batch mit einem ungültigen Ereignis** (Befund 9): 3 gültige + 1 ungültiges Ereignis → die 3 gültigen müssen ankommen, nur das vierte darf ins Dead-Letter.
9. **Migration auf befüllter Datenbank** (status v4): `ALTER TABLE monitors ADD COLUMN owner …` plus Rückfüllung von `last_ok_at` aus `checks_raw` wird nur auf einer frischen Datei getestet. Es fehlt ein Test, der eine Datenbank auf Stand 3 mit Monitoren, `monitor_state` und `checks_raw` anlegt, migriert und die Rückfüllung prüft.
10. **Summary-Kappung** (Befund 10): ein Kunde mit 5 offenen Tickets und 3 aktiven Verträgen — der Test muss zeigen, welche 8 Elemente im Cockpit ankommen. `tickets/test/console.test.js` prüft `summaryItems()` direkt, also ohne `sanitizeSummaryItems`.

## Geprüft und in Ordnung

- **Rechtefilter im Fan-out**: `allowedWithCapability()` filtert vor dem Aufruf; nicht berechtigte
  Module tauchen weder in `results` noch in `degraded` auf (`fanout.js:172-206`,
  `console-api.test.js:130`). „kein Zugriff" ≠ „nicht erreichbar" ist sauber getrennt.
- **Aktiver Kunde nie Autorisierungsquelle**: `/attention`, `/search`, `/timeline` und
  `/customers/:id/quick` leiten den Kunden aus Query bzw. Pfad ab; die Prefs liefern nur den
  Anzeigevorfilter der Suche (`console-api.js:115-125`). Regressionstest vorhanden.
- **Timeline-Filterung serverseitig** über `WHERE app IN (…)` aus `allowedSlugs()`
  (`timeline.js:40-52`), nicht im Browser.
- **Breaker und Negativ-Cache lösen sich wieder**: `isOpen()`/`isMissing()` löschen abgelaufene
  Einträge beim Lesen (`cache.js:56-84`); 60 s Cooldown, 5 min Negativ-TTL, `noteSuccess()` löscht
  den Breaker-Zustand.
- **Ereignis-Idempotenz**: `INSERT OR IGNORE` auf `event_id` (`events.js:22`), `ON CONFLICT DO
  NOTHING` in beiden Outbox-Adaptern, `accepted`/`ignored` korrekt aus `changes` abgeleitet.
  Backoff 15 s → 1 min → 5 min → 30 min und `MAX_ATTEMPTS = 8` entsprechen dem Vertrag; die
  180-Tage-Aufräumung hängt am selben Takt wie der Papierkorb (`trash.js:91-97`).
- **Allowlist der Ereignisvalidierung**: unbekannte Felder werden abgewiesen (nicht ignoriert),
  `type` gegen den festen Katalog, `data` ≤ 4 KB und ≤ 3 Ebenen, Schlüssel auf
  `password|secret|token|key|credential` → Fehler, `javascript:`-URLs fallen weg
  (`client/stack-events.js:118-183`, 26 Tests in `customers/test/stack-events.test.js`).
- **Kopien byteidentisch**: `customers/client/stack-events.js` = `tickets/lib/` = `status/lib/`
  (md5 `f646d3c5…`), `customers-sync.js` in allen sieben Apps identisch (`dfb7b1e1…`);
  `client-copies.test.js` lief lokal grün. Dockerfiles kopieren `lib/` bzw. `client/` mit.
- **SQLite-Migrationen** sind additiv, versionsgesteuert und je Schritt in einer Transaktion
  (`customers/lib/db.js:225-234`, `status/lib/db.js:261-275`, `runbooks/lib/db.js:124-140`);
  angewendete Schritte wurden nicht verändert (`git diff` zeigt nur neue Einträge).
- **UNIQUE-Index bei Dubletten**: `ensureNameUniqueIndex()` legt den partiellen Index bei
  bestehenden Dubletten bewusst **nicht** an, schreibt stattdessen einen Befund und lässt den
  Dienst starten; die Partialbedingung (`merged_into IS NULL AND purged_at IS NULL`) deckt sich
  exakt mit `findByNormalizedName()` (`db.js:218` vs. `db.js:286`). `insertCustomer` fängt die
  Constraint-Verletzung ab und antwortet 409 mit dem Bestandskunden.
- **Kein Auto-Merge**: `findSimilarNames()` schreibt nur Befunde; der einzige Schreibweg bleibt
  `POST /api/customers/:id/merge` mit Vorschau. Levenshtein mit Bandabbruch bei 2 ist korrekt
  implementiert und getestet.
- **Prefs-Merge**: flach für alle Felder, `savedFilters` eine Ebene tiefer je Modul, `null`
  löscht gezielt (`prefs.js:125-146`); Größen begrenzt (12 Filter je Modul, 300 Zeichen je Query,
  20 Module, 8 „Zuletzt"-Einträge) und jedes Feld einzeln saniert.
- **SLA-Wache** meldet je Ticket genau einmal über die Sperre im Verlauf
  (`tickets/server.js:804`), auch nach einem Prioritätswechsel.
- **status-Dedupe**: ein Monitor erzeugt höchstens einen Alarm (`continue` nach `down`/`flapping`,
  `attention.js:171,183`); Quittierung und Wartungsfenster dämpfen auf `info` statt zu
  unterdrücken; eine Quittierung wird beim Recovery verbraucht (`scheduler.js:243`).
- **tickets-Dedupe**: eine Regel je Ticket über `RULE_RANK` (`console.js:29-36`), keine Duplikate.
- **Keine Geheimnisse im Fan-out**: doku redigiert über eine Positivliste und liefert weder
  `access_credentials` noch Gerätekennungen (`central-customers.js:299-328` zählt Zugangsdaten
  nur), status sucht nie in `config` (`search.js:5`), tickets liefert weder Beschreibung noch
  Melder-Adresse (`console.js:12-14`).
- **`since` ist ISO** in allen Modulen und wird in `fanout.js:72` gegen `Date.parse` geprüft;
  ungültige Werte werden zu `null` statt durchgereicht.
- **Deep-Link-Parser doku** (`doku/public/deep-link.js`): liest `customer` aus `location.search`
  **und** aus der Hash-Query, Suche gewinnt; eine reine Zahl wird ausdrücklich ignoriert statt als
  zentrale ID gedeutet.
- **go/emergency/runbooks Auth**: alle neuen internen Routen hängen an
  `CUSTOMERS_INTERNAL_SECRET` (bei go über `app.use("/api/internal", …)`,
  `go/routes/internal.js:52`), antworten 404 statt 403 und laufen in gos
  `Promise.resolve(h(...)).catch(next)`-Hülle.
- **know**: `normalizeHelpful` und `feedbackSummaryLabel` sind reine, getestete Funktionen;
  `buildAttentionItems` kappt auf `ATTENTION_LIMIT` und setzt `customer` nur bei vorhandener
  `customer_central_id`.
