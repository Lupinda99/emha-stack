# Review-Runde 2 — Reviewer D: Sicherheit und Fachlogik

Branch `feat/ops-console`, Arbeitsbaum `C:\Users\User\emha-stack`. Basis der Korrekturrunde
`3d154c4`, Stand `ff055aa` („Ops-Console Korrekturrunde 1"). Nur gelesen, nichts geändert.

Geprüfte Pfade: `customers/` (Console-Router, `lib/console/*`, `lib/db.js`, `lib/reconcile.js`,
`lib/trash.js`, `lib/cockpit.js`, `client/stack-events.js`, Tests), `doku/` (`server.js`
Übernahme/Umschlüsselung, `central-customers.js`, `agent-api.js`, `feature-flags.js`,
`crypto-fields.js`, `takeover-rekey.test.js`), `tickets/lib/console.js` + `server.js`,
`status/lib/*` + `server.js`, `caddy/Caddyfile`, `know/server.js`, `speak/server.js`,
`runbooks/server.js`, `go/routes/internal.js`, `emergency/server.js`,
`agent/Emha.Collector/AgentService.cs`.

**Prüftiefe.** Lokal lief Node 24, `better-sqlite3` in den `node_modules` ist gegen
NODE_MODULE_VERSION 127 gebaut — dieselbe Einschränkung wie in Runde 1. Tatsächlich ausgeführt:
`customers/test/console-modules.test.js` (7/7 grün), `doku/takeover-rekey.test.js` +
`doku/feature-flags.test.js` + `doku/console-api.test.js` (37 grün, 1 übersprungen). Alles
Übrige ist statische Prüfung gegen den Vertrag und gegen die Berichte der Runde 1. Kopien
nachgemessen: `stack-events.js` in customers/doku/status/tickets alle `66b415e0…`,
`customers-sync.js` in allen sieben Apps `dfb7b1e1…`. Die in Runde 1 gemeldete verirrte
SQLite-Datei (`C16`) ist aus dem Index verschwunden (`git ls-files | grep -i scratchpad` leer).

**14 Befunde: 0 × P1, 6 × P2, 8 × P3.**

---

## 1. Prüffrage 1 — ist jeder P1 aus Runde 1 wirklich behoben?

| P1 | Status | Beleg |
|---|---|---|
| **A1** Übernahme macht alle Chiffrate des Quellkunden unlesbar | **behoben** | `doku/server.js:1088` ruft `centralCustomers.rekeyEncryptedForTakeover(client, takeoverEncryptedColumns(), sourceId, targetId)` als **ersten** Schritt innerhalb von `BEGIN`; `central-customers.js:585-610` entschlüsselt mit `fieldAad(t,f,sourceId)` und verschlüsselt mit `fieldAad(t,f,targetId)`, ein einziges `isDecryptFailure` wirft mit `err.rekeyFailed = true` → `ROLLBACK` + 409 mit Klartext (`server.js:1147-1165`). Die Spaltenliste deckt alle Stellen ab, an denen im Repo `fieldAad(` mit einer Kunden-ID aufgerufen wird (6 Registry-Typen + `network_overview.domaenen_admin_passwort` + `rmm_enrollment_profiles.token_enc` + `wlans.passwort` über den Standort). `doku/takeover-rekey.test.js` prüft mit **echten** Chiffraten (lokal 6/6 grün), inklusive „vorher mit der Ziel-AAD nicht lesbar", „nachher mit der Quell-AAD nicht mehr" und dem Abbruch ohne Teilzustand. Einschränkung siehe **D4**. |
| **A2** Rotation sperrt den Agenten aus | **behoben** | `doku/agent-api.js:747-775`: zweiter Anlass „nachgereicht" für `credential_valid_until !== null`, gedrosselt über `CREDENTIAL_ROTATE_RETRY_MINUTES = 10`; `rotateCredential()` (`:253-288`) klammert Entwerten, Insert, Verkettung und `UPDATE rmm_agents SET credential_hash` in **eine** Transaktion. Der Kommentar in `AgentService.cs:148-160` sagt jetzt dasselbe wie der Code. DB-Test `doku/agent-api.test.js` („geht die Antwort mit dem neuen Credential verloren…") prüft das zweite, andere Angebot, die Sperre dazwischen, die sofortige Entwertung des nie benutzten und `rmm_agents.credential_hash`. Restrisiko siehe **D5**. |
| **A3** `/api/internal/*` vom Browser jedes Angemeldeten erreichbar | **behoben** | `caddy/Caddyfile:608-615`: `@customers_internal path /api/internal/*` → `handle { respond 404 }`, platziert **nach** `import console_api` und **vor** `import sso_app` — `/api/console/*` bleibt erreichbar, `/api/internal/*` nicht. Die engere Umsetzung (nur dieser Host statt aller 16) trägt: jeder andere Host wird von Caddy mit seinem **eigenen** Secret gestempelt (`KNOW_INTERNAL_SECRET`, `DOKU_INTERNAL_SECRET`, …, geprüft über alle 26 `header_up X-Internal-Auth`-Zeilen), während sämtliche `/api/internal/*`-Sperren in know, doku, tickets, status, go, runbooks, emergency und speak gegen `CUSTOMERS_INTERNAL_SECRET` prüfen. Nur auf `customers.{$DOMAIN}` fielen Stempel und Prüfung zusammen. |
| **C1** Ein geschlossener Befund lebt nie wieder auf | **behoben** | `customers/lib/db.js:197` nimmt `resolved_at = NULL` in die `DO UPDATE SET`-Liste auf; die menschliche Entscheidung wandert in die neue Spalte `ignored_at` (Schema `:127`, Migrationsschritt 4 `:167-176`, idempotent über `pragma_table_info`). „Offen" ist jetzt genau eine Stelle: `reconcile.js:169` `OPEN_WHERE`. Regressionstest `customers/test/reconcile.test.js:130` (Fehler → ok → Fehler muss wieder sichtbar sein). |
| **C2** `mine=1` vergleicht Anmelde- mit Anzeigenamen | **behoben** | Vertrag präzisiert: `owner` = Anmeldename oder `null`, `ownerName` = Anzeige (`fanout.js:98`, `attention.js:71`). Umgesetzt in tickets (`lib/console.js:151-155`: `owner: row.assignee`), status (Migration 5 `status/lib/db.js:219-238` legt `alert_acks.acked_by_name` und `monitors.owner_name` an; `server.js:565-572` `actor(req)` schreibt beides), runbooks (`users_seen`-Join), know/emergency/go (`owner: null, ownerName: null`). Test `console-api.test.js:158` hält beide Formate gegeneinander: ein Eintrag mit nur `ownerName` wird unter „Meine Arbeit" **nicht** geraten. Einschränkung doku siehe **D9**. |
| **C3** Gekappt wird vor dem Sortieren | **behoben** | `fanout.js:71-77` `bySeverityThenSince()`; `sanitizeAttentionItems()` liest bis `MAX_ATTENTION_RAW = 500`, sortiert und kappt erst danach bei `MAX_ATTENTION_ITEMS = 50` (`:100-103`). Zusätzlich sortiert die Quelle selbst: `central-customers.js` `sortAttentionItems()` vor `return { items }`. Test `console-api.test.js:148`: 27 harmlose Einträge **vor** dem kritischen, der kritische steht in der Antwort an Position 1, und die Gesamtfolge ist monoton nach Schwere. |

Kein „teilweise", kein „nicht". Keiner der sechs P1 ist nur umbenannt oder wegkommentiert worden —
in jedem Fall gibt es einen Verhaltenstest, der ohne die Änderung rot wäre.

---

## 2. P2 — neue Befunde und tragende Lücken

### D1 · Der Kundenakte-Fan-out umgeht genau die Rechtetabelle, die die Console aufbaut

| | |
|---|---|
| Schwere | **P2** (jeder angemeldete Mitarbeiter sieht Zusammenfassungen aus Modulen, für die er keine Gruppe hat) |
| Datei | `customers/server.js:804`; `customers/lib/cockpit.js:34`; `customers/lib/apps.js:15` |

```js
app.get("/api/customers/:id/cockpit", async (req, res) => {
  const row = liveCustomer(req.params.id);
  if (!row) return res.status(404).json({ error: "Nicht gefunden" });
  const result = await cockpit(row.id, { apps: cockpitApps, secret: INTERNAL_SECRET, ... });
```

Kein `requireAdmin`, keine `groups`, kein `allowedWithCapability` — und `cockpit()` fragt
bedingungslos alle acht `COCKPIT_APPS` (tickets, doku, status, runbooks, emergency, know, go,
speak). `customers` hat die Policy `open` (`lib/console/modules.js:22`), also erreicht **jeder**
angemeldete Nutzer die Route. Sechs dieser acht Module sind in derselben Tabelle als
`policy: "group"` geführt; im Console-Pfad wird ein Nutzer ohne `tool-tickets` deshalb gar nicht
erst gefragt (`console-api.test.js:139` prüft das ausdrücklich für doku). Über die Kundenakte
bekommt er dieselben Daten trotzdem: `tickets/lib/console.js:summaryItems()` liefert bis zu drei
Ticket-**Titel** je Kunde, doku die Zahl der Zugangsdaten und ablaufenden Lizenzen, go die
Kampagnen.

Das ist derselbe Mechanismus wie A3, nur eine Ebene höher, und es entwertet den Kommentar in
`modules.js:12` („sonst wäre die Console eine Umgehung der Authentik-Policy"). Der Pfad ist älter
als diese Runde (Kundenstamm Runde 2), aber er steht im geprüften Verzeichnis und wird mit dem
Ops-Console-Zweig auf main gehen. Dazu kommt: die Route hat **keinen** Cache und **keine**
Mengenbegrenzung — `lib/cockpit.js` ruft `callModule` direkt, der neue Limiter sitzt nur auf
`/api/console/search` und `/api/console/attention`. Eine Schleife auf
`/api/customers/<id>/cockpit` ist damit der Fan-out-Verstärker, den A6 eigentlich schließen
sollte.

Fix: `cockpit()` die Gruppen des Aufrufers hereinreichen und die App-Liste über
`allowedWithCapability("summary", groups)` filtern (die Funktion gibt es bereits); die Route
zusätzlich an `limitBy(...)` hängen und die Antwort wie `/quick` für einige Sekunden cachen.

### D2 · Der neue Wächter „jede Fähigkeit hat eine Route" ist ein Falschpositiv

| | |
|---|---|
| Schwere | **P2** (der Test, der die Befunde 4/5 künftig fangen soll, prüft etwas anderes) |
| Datei | `customers/test/console-modules.test.js:118-127`; `speak/lib/customers-sync.js:372` |

```js
const route = cap === "summary" ? "/api/internal/customers/" : …;
assert.ok(code.includes(route) || viaRouter, `${mod.slug} deklariert "${cap}", aber …`);
```

`sources(slug)` liest alle `.js` unterhalb von `<slug>/` bis Tiefe 2 (nur `node_modules`, `test`
und `public` sind ausgenommen) und klebt sie zu einer Zeichenkette zusammen. Dort steht in
**jeder** der sieben Apps die kanonische Kopie `lib/customers-sync.js` — und die enthält als
ausgehenden Aufruf:

```js
const data = await call("POST", "/api/internal/customers/match", { … });
```

Damit ist die `summary`-Zusicherung für jedes Modul erfüllt, ohne dass irgendwo eine Route
registriert sein muss. Nachgewiesen an speak: `grep -n "api/internal/customers" speak/server.js`
liefert **nichts** (die Route heißt dort `customersInternalRouter.get("/customers/:centralId/summary")`),
und der Test ist trotzdem grün (lokal ausgeführt, 7/7). Der `viaRouter`-Zweig für `search`/
`attention` ist aus demselben Grund weich: er verlangt nur, dass irgendwo `"/api/internal"` und
irgendwo `"/search"` als Literal vorkommt.

Fix: statt eines Textvergleichs die App laden und ihre Router-Tabelle abfragen (alle acht Apps
exportieren `createApp()` bzw. `mount(app)`), oder wenigstens auf Registrierungsmuster prüfen
(`\.(get|use)\(\s*["'](/api/internal)?/(customers/|search|attention)`) und `lib/customers-sync.js`
aus `sources()` ausschließen.

### D3 · Befund 4 wurde von zwei Agenten gegenläufig „behoben"; Kommentar und Bericht sind jetzt falsch

| | |
|---|---|
| Schwere | **P2** (der Kommentar an der Tabelle sagt das Gegenteil des Codes daneben) |
| Datei | `customers/lib/console/modules.js:52-56`; `speak/server.js:142-162`; `docs/plans/2026-09-22-umsetzung-customers.md` |

```js
// speak hat nur `summary` (speak/server.js kennt keine Such- oder Attention-Route). Eine
// Fähigkeit zu deklarieren, die es nicht gibt, hieße: bei JEDER Suche ein 404 …
{ slug: "speak", …, capabilities: ["summary", "search"] },
```

Der Kommentar ist neu, die Zeile darunter unverändert. Der Umsetzungsbericht behauptet
„**speak**: `search` aus den Fähigkeiten entfernt", der Bericht der kleinen Module dagegen
„gebaut … statt die Modulliste zu verengen". Gebaut wurde sie wirklich
(`speak/server.js:145` `customersInternalRouter.get("/search", …)`), also ist das **Verhalten**
in Ordnung — aber drei Stellen behaupten jetzt drei verschiedene Dinge, und der Wächter aus D2
hätte den Widerspruch fangen sollen und kann es nicht. Wer den Kommentar beim Wort nimmt,
entfernt die Fähigkeit und bricht die funktionierende Route.

Fix: Kommentar auf den Ist-Zustand ziehen (speak hat seit dieser Runde `summary` + `search`,
kein `attention`) und die Zeile in `umsetzung-customers.md` korrigieren.

### D4 · Die Spaltenliste der Umschlüsselung ist handgepflegt — und weicht schon von der zweiten Liste ab

| | |
|---|---|
| Schwere | **P2** (die nächste verschlüsselte Spalte wird bei der Übernahme still zerstört) |
| Datei | `doku/server.js:990-1002` vs. `doku/server.js:570-576` |

`takeoverTables()` liest die umzuhängenden Tabellen aus `information_schema` — ausdrücklich,
damit keine vergessen wird. `takeoverEncryptedColumns()` daneben ist eine Handliste. Es gibt im
selben Prozess bereits eine **zweite** Handliste für denselben Sachverhalt, den Selbsttest beim
Start:

```js
const probes = [
  ...RECORD_TYPE_REGISTRY.map((rt) => ({ table: rt.table, field: rt.encryptedField })),
  { table: "network_overview", field: "domaenen_admin_passwort" },
  { table: "rmm_enrollment_profiles", field: "token_enc" },
];
```

`wlans.passwort` fehlt hier — genau die Spalte, die in A1 der gefährlichste Fall war. Die beiden
Listen sind heute also schon auseinander: die Umschlüsselung kennt `wlans`, die Selbstprüfung
nicht. Solange `probes` und `takeoverEncryptedColumns()` getrennt gepflegt werden und nichts sie
gegen die Wirklichkeit hält, ist A1 nur für den heutigen Bestand behoben.

Fix: **eine** exportierte Registry (Tabelle, Spalte, Schlüsselspalte, `via`) in `server.js`,
aus der sich `probes`, `takeoverPreview` und `rekeyEncryptedForTakeover` bedienen; dazu ein
Wächtertest, der `doku/*.js` nach `fieldAad("<tabelle>", "<feld>"` durchsucht und für jedes Paar
einen Registry-Eintrag verlangt (dasselbe Muster wie `console-modules.test.js`, nur mit einer
Regex, die nicht versehentlich trifft — siehe D2).

### D5 · „Nachgereichte" Rotation ohne Obergrenze: das Höchstalter wird still ausgehebelt

| | |
|---|---|
| Schwere | **P2** (ein schreibunfähiger Agent läuft unbegrenzt auf einem beliebig alten Credential, ohne dass es jemand erfährt) |
| Datei | `doku/agent-api.js:758-775` + `:253-288` |

Meldet sich ein Agent mit einem Credential aus dem Überlappungsfenster, wird alle zehn Minuten
neu rotiert, und das vorgelegte bekommt dabei jedes Mal wieder volle 48 Stunden:

```sql
SET valid_until = CASE WHEN id = $2 THEN now() + ($3 || ' hours')::interval ELSE now() END
```

Für den Regelfall (Antwort einmal verloren) ist das richtig und durch den Test belegt. Für den
Fall, den der Kommentar selbst nennt — „ein Agent, der sein Credential dauerhaft nicht speichern
kann (Platte voll, Datei gesperrt)" — gibt es aber keinen Ausstieg: der Zyklus läuft **für
immer**. Folgen, alle drei unbeaufsichtigt:

- `CREDENTIAL_MAX_AGE_DAYS = 30` gilt faktisch nicht mehr; das Credential auf der Platte des
  Kunden bleibt unbefristet gültig, weil seine Frist alle zehn Minuten erneuert wird.
- 144 Zeilen je Tag und Agent in `rmm_agent_credentials` — eine Tabelle, für die es im Repo
  keinen einzigen `DELETE` und keine Aufbewahrungsregel gibt
  (`grep -rn "rmm_agent_credentials" doku/` zeigt nur `INSERT`/`UPDATE`).
- 144 Audit-Einträge je Tag und Agent mit demselben Text — der Kommentar rechnet mit „1440 am
  Tag, für immer" als dem zu vermeidenden Zustand und landet bei 144 am Tag, für immer.

Fix: je Agent mitzählen, wie oft hintereinander „nachgereicht" wurde (eigene Spalte oder
`reason = 'nachgereicht'`-Zählung über die letzten 24 h). Ab z. B. 6 Wiederholungen nicht weiter
rotieren, sondern die Frist des vorgelegten Credentials **nicht** mehr verlängern und einen
sichtbaren Befund erzeugen (`rmm_alerts` bzw. die Attention Queue, „Agent kann sein Credential
nicht speichern"). Zusätzlich eine Aufbewahrung für abgelaufene Credential-Zeilen.

### D6 · Abgewiesene Ereignisse verschwinden spurlos — im selben Commit, der Dead-Letter rettet

| | |
|---|---|
| Schwere | **P2** (der Versionsversatz, für den die Änderung gemacht wurde, hinterlässt keine Spur) |
| Datei | `customers/client/stack-events.js:402-412` + `:443-455`; `customers/lib/console/events.js:79-107` |

Die Korrektur zu Befund 9 ist richtig: `ingest()` prüft je Ereignis und antwortet mit
`{ accepted, ignored, rejected, errors }` und 200. Auf der Clientseite wird daraus aber:

```js
if (body && Number(body.rejected) > 0 && log?.warn) log.warn(`… abgewiesen …`);
return { ok: true, sent: events.length, deadIds };
…
if (ids.length) await adapter.remove(ids);
```

Die abgewiesenen Ereignisse stecken in `ids` und werden **gelöscht**. Direkt daneben steht die
Gegenkorrektur zu Befund 8, deren ganze Begründung lautet: „Als tot markierte Zeilen dürfen im
selben Lauf NICHT gelöscht werden — sie sind der Befund für das Abgleich-Dashboard." Für eine
unlesbare `payload_json` gilt das jetzt, für ein vom Kundenstamm abgewiesenes Ereignis nicht,
obwohl der zweite Fall der betrieblich wahrscheinlichere ist (Versionsversatz nach einem
Teil-Rollout). Übrig bleibt eine `console.warn`-Zeile im Containerprotokoll; `recordSyncStatus`
sieht sie nicht, also steht in `/api/reconcile` nichts.

Fix: `ingest()` gibt die `event_id`s der abgewiesenen Ereignisse zurück, `postBatch()` reicht sie
als `deadIds` weiter — dann greift der bereits gebaute Mechanismus, die Zeilen bleiben mit
`dead_at` stehen und tauchen im Abgleich auf. Ersatzweise `recordSyncStatus` um ein Feld
`rejected` erweitern und daraus einen Befund machen.

---

## 3. P3

### D7 · `ticket.created` wird jetzt vor den Anlage-Automatisierungen emittiert

`tickets/server.js:513` legt das Ereignis korrekt in die Transaktion — aber damit wandert es vor
`runAnlageAutomations(id, now)` (`:521`). `emitTicketEvent` schreibt
`data: { number, title, priority, status }` (`:322`); eine Regel mit Auslöser „anlage", die
Priorität oder Status setzt, ist zum Zeitpunkt des Emits noch nicht gelaufen. Die Timeline zeigt
für automatisierte Tickets künftig den Zustand **vor** der Regel. Fix: im Ereignis nur die
unveränderlichen Felder führen (`number`, `title`) und den Rest der `ticket.updated`-Strecke
überlassen, oder die Anlage-Regeln in dieselbe Transaktion ziehen.

### D8 · `POST /api/monitors/:id/assign`: ein fremder Anzeigename landet in der Username-Spalte

`status/server.js:620`: `username = given == null ? null : given === who.name ? who.username : given;`
Der eigene Anzeigename wird sauber auf den eigenen Anmeldenamen abgebildet; trägt jemand den
Namen eines Kollegen ein, steht dieser Freitext in **beiden** Spalten. `owner` ist dann kein
Anmeldename mehr, und „Meine Arbeit" findet den Monitor für den tatsächlich Zuständigen nie —
also genau der Zustand, den C2 beseitigen sollte, nur auf einem schmaleren Pfad. Fix: die
Zuständigkeit nur aus einer Liste bekannter Nutzer setzen lassen (status hat mit
`X-Authentik-Username` je Anmeldung die Datenquelle dafür) und Freitext ablehnen statt zu raten.

### D9 · doku rät den Anmeldenamen aus der E-Mail-Adresse

`doku/central-customers.js:207-212`:

```js
const at = value.indexOf("@");
return { owner: at > 0 ? value.slice(0, at) : value, ownerName: value };
```

Der Kommentar darüber erklärt es offen („in dieser Installation ist er gleich dem Anmeldenamen,
garantiert ist es nicht"). Das steht gegen die Zusage im Vertragskommentar
(`fanout.js:89`: „geraten wird nicht") und ist der einzige Modulpfad, der unter `mine=1` einen
**falsch positiven** Treffer liefern kann statt nur einen fehlenden. Fix wie im Bericht selbst
vorgeschlagen: die Quittierungsroute in `rmm-routes.js` schreibt den Anmeldenamen in eine eigene
Spalte; bis dahin lieber `owner: null` als eine Ableitung.

### D10 · C17 nur zur Hälfte umgesetzt: die Kundensuche maskiert LIKE weiterhin nicht

`customers/lib/console/search.js:58`:

```js
const like = `%${q}%`;
…
WHERE c.name LIKE ? OR c.short_name LIKE ? OR c.number LIKE ? OR c.city LIKE ?
```

tickets hat die Maskierung samt `ESCAPE '\'` bekommen (`tickets/lib/console.js:174-185`), der
Kundenstamm nicht — dabei nennt Befund 17 beide Stellen und nennt die customers-Stelle zuerst.
Die Eingabe `%` in der Befehlspalette liefert weiterhin die gesamte Kundenliste, `_` trifft jedes
Zeichen. In keinem Umsetzungsbericht steht, dass das bewusst offen bleibt. Fix: dieselbe Zeile
wie in tickets.

### D11 · Die Suche kappt weiterhin vor jeder Sortierung, und die Score-Skalen bleiben unvereinbar

`fanout.js:110` `for (const r of raw.results.slice(0, MAX_ITEMS))` — dieselbe Reihenfolge, die
für `attention` als P1 korrigiert wurde, steht für `sanitizeSearchResults` unverändert. Module,
die ihre Trefferliste nicht global sortieren (runbooks: erst Vorlagen, dann Durchläufe; go: erst
Kampagnen, dann Links), verlieren ab dem 26. Rohtreffer die gesamte zweite Kategorie. Dazu ist
Befund 19 offen geblieben: `search.js:159` sortiert Gruppen nach `b.score - a.score` über
Skalen, die weiterhin 0–1 (status, tickets, know), 1–2 (runbooks, emergency, go, **neu auch
speak**) und 50/100 (eigene Kundensuche) mischen. Keiner der Umsetzungsberichte begründet, warum
das so bleibt. Fix: `sanitizeSearchResults` nach `score` sortieren, bevor es kappt, und den Score
je Modul auf 0–1 normieren (Modulmaximum).

### D12 · Drei P3 aus Runde 1 sind ohne jede Begründung liegengeblieben

- **A13** — `doku/agent-api.js:215`:
  `await recordCredential(pool, agent.id, hash, "nachgetragen", { overlapHours: 0 }).catch(() => {});`
  Unverändert: ein Credential-Tausch ohne `logAudit` und mit verschlucktem Fehler.
- **A12** — `agent/Emha.Collector/AgentService.cs` kürzt die Kommandoausgabe weiterhin auf 500
  Zeichen ins lokale Protokoll, ohne die vier Regeln aus `doku/command-state.js#redactOutput`.
  Geändert wurde in der Datei nur der Kommentar zur Rotation.
- **C23** — `customers/lib/console/prefs.js:46` `customerRef()` prüft weiterhin nur Typ und
  Länge; `PUT /api/console/prefs` schreibt `activeCustomer` ungeprüft. Die Datei steht nicht im
  Diff der Korrekturrunde.

Alle drei sind klein. Der Befund ist nicht ihr Fortbestehen, sondern dass sie in keinem der acht
Umsetzungsberichte auftauchen — weder als erledigt noch als bewusst verschoben. Fix: entweder
umsetzen oder je eine Zeile „bewusst offen, weil …" in den zuständigen Bericht.

### D13 · Die Vorschau liest alle Chiffrate, um sie zu zählen

`central-customers.js:567-580` `countEncryptedForTakeover()` ruft `encryptedRowsForCustomer()`
und zählt anschließend `rows.length`. Die Abfrage selektiert dabei `${spec.column} AS v`, holt
also jedes Passwort-Chiffrat eines Kunden über neun Spalten in den Node-Prozess, nur um eine Zahl
zu bilden — auf einem Pfad (`GET /api/customers/:id/uebernahme-vorschau`), der nichts
entschlüsselt. Fix: für das Zählen eine eigene `SELECT count(*)`-Variante, `v` nur im Rekey-Pfad.

### D14 · Die Aufräumschleife des Rate-Limiters kann nichts aufräumen

`customers/console-api.js:50-55`:

```js
if (hits.size > maxKeys) {
  for (const [k, v] of hits) {
    if (!v.length || t - v[v.length - 1] >= windowMs) hits.delete(k);
    if (hits.size <= maxKeys) break;
  }
}
```

Gelöscht wird ausschließlich, was älter als das Fenster ist. Sind alle 2001 Schlüssel frisch,
läuft die Schleife bei **jeder** Anfrage vollständig durch und löscht nichts. Bei der realen
Nutzerzahl folgenlos, aber der Schutz existiert nur dem Namen nach. Fix: entweder auf die
Schleife verzichten (ein Timer mit `unref()` räumt einmal je Fenster auf) oder bei Überlauf die
ältesten Schlüssel verdrängen.

---

## 4. Prüffrage 2 — haben die Korrekturen neue Fehler eingeführt?

Regressionen: **eine** (D7, `ticket.created` vor den Anlage-Regeln). Sonst nichts gefunden:

- `attention.js` zählt `quiet` jetzt nach dem Filtern (`asked = results.length + 1`, `loud` als
  Menge der Module mit ≥ 1 verbliebenem Eintrag). Die Rechnung ist korrekt, weil `results`
  ausgefallene Module nicht enthält — die stehen in `degraded`.
- Der Gruppen-Anteil im Cache-Schlüssel (`fanout.js:186` `groupScope()`) ist sortiert und
  dedupliziert, der Schlüssel hängt hinten an (`key + "#" + scope`) und kann den bisherigen
  Schlüsselraum nicht kollidieren lassen. `groupHeader()` hängt ganze Gruppen an, nie eine halbe.
- `MAX_ATTENTION_ITEMS = 50` je Modul × 8 Module + eigene Befunde bleiben unter `MAX_TOTAL = 200`.
- `customers/lib/db.js` Schritt 4 ist idempotent (`pragma_table_info`-Prüfung vor dem `ALTER`,
  `CREATE INDEX IF NOT EXISTS`), Schritt 3 legt die Spalte bei frischer Datenbank schon mit an.
  `status/lib/db.js` Schritt 5 ist ein neuer, nummerierter Schritt; keine angewendete
  Migrationsdatei wurde verändert (`git diff 3d154c4..HEAD -- doku/migrations/` ist leer).
- `feature-flags.js` `matchesScope()` prüft `r.scope_id == null` **vor** jedem Vergleich und den
  Kontextwert gegen `!= null` — der Ausgangsfehler (`Number(null) === Number(null)`) kann auf
  keiner der drei Ebenen wiederkehren. Das Veto greift nur bei `killSwitch`, und
  `feature-flags.test.js` nagelt fest, dass `agent_commands` das einzige solche Flag ist (lokal
  grün).
- `trash.js#forgetCustomer()` arbeitet auf denselben Schlüsseln wie die Tabellen
  (`customers.id` ist TEXT und selbst die zentrale ID, `events.customer_id` und
  `reconcile_findings.customer_id` tragen dieselbe) — der `LIKE '%id%'`-Vorfilter auf
  `console_prefs` überselektiert nur, entschieden wird nach `JSON.parse` auf Gleichheit.
- `status/lib/scheduler.js`: `emitTransitionEvent` liegt in `db.transaction`, `dispatchAlerts`
  (Netz) bewusst davor/danach. `events.js` ruft `adapter.init()` synchron vor dem ersten `emit()`
  — ohne das wäre der Emit in der Transaktion in ein „no such table" gelaufen. Sauber gelöst.

Tests, die nur die Implementierung nachbeten: **einer**, und zwar der wichtigste neue — siehe
**D2**. Die übrigen neuen Tests prüfen Verhalten, nicht Form: die Kappungsprobe arbeitet mit 27
Füllern in Modulreihenfolge, der `mine`-Test hält beide Namensformate gegeneinander, der
Cache-Test zählt echte Aufrufe je Gruppenzuschnitt, der Purge-Test prüft den Grabstein
(`["customer.purged"]`) statt einer Zeilenzahl, und `takeover-rekey.test.js` rechnet mit echter
Kryptografie statt mit Platzhaltern.

## 5. Prüffrage 3 — tragen die Begründungen der bewusst offenen P2?

| Offen gelassen | Begründung | Urteil |
|---|---|---|
| **A7** Superuser-Bypass fehlt in `isAllowed()` | Authentik kopiert keine `is_superuser`-Aussage in die Header; die Brücke ist der Blueprint, in dem `admins` mit `is_superuser: true` angelegt ist, festgenagelt durch einen Test, der genau diese Zeile liest | **trägt.** Die Richtung ist sicher (nie zu viel), die Abhängigkeit ist jetzt benannt **und** geprüft — lokal grün |
| **A5** Betriebsfolge: während eines globalen Halts lässt sich kein Einzelgerät mehr per `device = true` freischalten | „Wer weiterarbeiten muss, hält gezielt eng an statt global", dokumentiert in `docs/betrieb/agent-sicherheit.md` Abschnitt 5 | **trägt.** Genau das ist der Sinn eines Vetos; die Gegenrichtung ist im Handbuch beschrieben |
| **A10/C25** `GET /api/reconcile` ohne `requireAdmin` | Kundennamen sind in dieser App ohnehin sichtbar; `lastError` wird für Nicht-Administratoren auf `"Fehler"` gekürzt (`customers/server.js:822`) | **trägt.** Der eigentliche Inhalt des Befunds (rohe Verbindungs-/DB-Fehlertexte) ist geschlossen, die Asymmetrie ist jetzt kommentiert |
| **C2** doku kennt den Anmeldenamen nicht | siehe D9 | **trägt nur halb** — offen benannt, aber die gewählte Notlösung rät (P3) |
| **C19** Score-Skalen | nicht erwähnt | **fehlt** (D11) |
| **A12 / A13 / C23** | nicht erwähnt | **fehlt** (D12) |

---

## 6. Geprüft und in Ordnung

- **Umschlüsselung — Abdeckung.** Jeder `fieldAad(`-Aufruf im Repo, der eine Kunden-ID trägt,
  zeigt auf eine Spalte in `takeoverEncryptedColumns()`: die sechs Registry-Typen (`vlans`,
  `general_devices`, `it_users`, `providers`, `access_credentials`, `licenses`),
  `network_overview.domaenen_admin_passwort` (Schlüssel `location_id`, weil die Tabelle kein `id`
  hat), `rmm_enrollment_profiles.token_enc` und `wlans.passwort` über den Standort. Alle acht
  customer-gebundenen Tabellen haben ein `customer_id` (Migration 001), die Abfrage kann also
  nicht ins Leere laufen. `wlans` ist der Fall, den `information_schema` nie gefunden hätte.
- **Umschlüsselung — Transaktion.** Rekey, Kollisionsauflösung (`documents`-Slug,
  `rmm_sync_field_rules`), alle `UPDATE … SET customer_id`, die Tag-Verschmelzung und das
  Stilllegen des Quellkunden laufen über **einen** Client zwischen `BEGIN` und `COMMIT`; jeder
  Fehler führt zu `ROLLBACK`. Ein `DECRYPT_FAILED` wird als 409 mit Klartext und Audit-Eintrag
  (`result: "error"`) beantwortet, nicht als 500. `announceFailure()` ist nur eine
  Protokollzeile je Prozess — eine abgebrochene Übernahme sperrt nichts global.
- **Veto und Ebenen.** `resolve(rows, ctx, { fallback, veto })`: bei `veto` gewinnt ein
  `enabled === false` auf jeder passenden Ebene, sonst weiterhin die spezifischste. `killSwitch`
  ist ein benanntes Feld in `FLAGS`, nicht aus `defaultEnabled` erraten. Sieben Tests dazu, alle
  lokal grün, einschließlich „eine Ebenen-Zeile ohne scope_id passt auf nichts".
- **Purge / Grabstein.** `forgetCustomer()` räumt `events`, `reconcile_findings` und in jedem
  `console_prefs`-Datensatz `recentCustomers` sowie `activeCustomer`; jede Tabelle einzeln in
  `try/catch`, damit ein fehlender Migrationsschritt den Purge nicht blockiert. Stehen bleiben
  Name + Nummer in der Kundenzeile, der `changes`-Eintrag und genau ein Ereignis
  (`customer.purged`). Das ist vertretbar und deckt sich mit dem, was der Papierkorb ohnehin
  behält; der Test prüft die Grabsteinliste als Ganzes, nicht nur eine Zahl.
- **Rate-Limits.** Schlüssel ist `authUser(req).username`, und der kommt auf dem
  `/api/console/*`-Pfad aus `forward_auth` hinter `strip_client_identity` — kein vom Client
  setzbarer Wert. Gleitendes Fenster, 60/min für `search`, 30/min für `attention`, 429 mit
  `Retry-After`, andere Nutzer unbetroffen (Test). Nicht abgedeckt bleibt der Cockpit-Pfad, siehe
  D1.
- **Cache-Schlüssel.** `groupScope()` = SHA-256 über die sortierte, deduplizierte Gruppenliste,
  16 Hex-Zeichen, angehängt an jeden Schlüssel — auch an den der Suche, die die Zeichenkette
  schon enthält. Damit kann ein Modul, das `X-Console-Groups` künftig auswertet, keine fremde
  gefilterte Antwort mehr ausgeliefert bekommen. Der irreführende Kommentar in `cache.js` ist
  ersetzt und sagt jetzt dasselbe wie der Code.
- **Caddy.** `route {}` im `console_api`-Snippet bleibt unangetastet (die Falle von 2026-09-16);
  der neue 404-Zweig ist ein `handle`-Block, keine nackte Direktive (Bauregel 8), und steht
  zwischen `console_api` und `sso_app`. `CONSOLE_PROXY_SECRET` bleibt auf Caddy und customers
  beschränkt.
- **Kanonische Kopien.** `stack-events.js` und `customers-sync.js` in allen Apps byteidentisch
  (md5 nachgemessen), obwohl `stack-events.js` in dieser Runde geändert wurde.
- **Ereignis-Annahme.** Die Allowlist ist unverändert streng (unbekannte Felder werden
  abgewiesen, `data` ≤ 4 KB und ≤ 3 Ebenen, Schlüsselnamen gegen
  `password|secret|token|key|credential`); neu ist nur, dass ein ungültiges Ereignis die gültigen
  daneben nicht mehr mitreißt. `status/lib/scheduler.js#shortDetail()` kappt bei 300 Zeichen,
  damit ein langes Checker-Detail das Ereignis nicht mehr still über die 4-KB-Grenze schiebt.
- **know.** Der Kommentar an `/api/internal/console-search` beschreibt jetzt das tatsächliche
  Verhalten (ohne aktiven Kunden keine Filterung, mit aktivem Kunden `kunde` + `alle` ohne
  `intern`) statt das Gegenteil. Die Route hängt unverändert hinter
  `createInternalAuthMiddleware(CUSTOMERS_INTERNAL_SECRET)`.
- **status.** `collectAlerts({ customerId })` engt Monitore, Quittierungen und Störungsmeldungen
  schon in SQL ein; die Domain-Suche gibt bei mehreren Kunden je Host `customer: null` aus und
  nennt die Zahl; der tote Ternär bei `severity` ist weg.

---

## Freigabe

**Freigabe für main: ja**, weil alle sechs P1 aus Runde 1 in meinem Prüfbereich belegbar behoben
sind — jeder mit einem Verhaltenstest, der ohne die Änderung rot wäre —, weil die Korrekturen nur
eine einzige, eng begrenzte Regression eingeführt haben (D7, Reihenfolge des
`ticket.created`-Ereignisses, P3) und weil kein verbleibender Befund einen Datenverlust an echten
Kundendaten, ein Leck von Geheimnissen oder eine Umgehung einer Authentik-Policy nach außen
bedeutet. Vor dem nächsten Ausrollen auf Produktion sollten **D1** (Cockpit-Fan-out ohne
Rechteprüfung und ohne Bremse) und **D2** (der Capability-Wächter prüft nicht, was er behauptet)
nachgezogen werden; **D4** und **D5** gehören in die nächste Runde, weil sie die Haltbarkeit von
A1 und A2 betreffen, nicht ihren heutigen Zustand.
