# Review-Runde 1 — Reviewer A: Sicherheit und Rechte

Branch `feat/ops-console`, Basis `b1166ac`, Stand `8ead887`. Nur gelesen, nichts geändert.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md`.
Geprüfte Pfade: `caddy/Caddyfile`, `docker-compose.yml`, `.env.example`, `customers/console-api.js`,
`customers/lib/console/*`, `customers/client/stack-events.js`, `customers/lib/reconcile.js`,
`customers/lib/db.js`, `customers/server.js` (Console-Teil), `doku/central-customers.js`,
`doku/agent-api.js`, `doku/command-state.js`, `doku/feature-flags.js`, `doku/rmm-routes.js`,
`doku/crypto-fields.js`, `doku/server.js` (geänderte Stellen), `doku/migrations/017–019`,
`agent/Emha.Collector/*`, `know/server.js` + `know/lib/visibility.js`, `tickets/lib/console.js`,
`tickets/server.js` (interne Routen), `status/lib/attention.js`, `status/lib/search.js`,
`status/lib/events.js`, `status/lib/scheduler.js`, `status/lib/db.js`, `status/server.js`
(interne Routen), `shared/app-shell.js`, `shared/assistant-widget.js`.

14 Befunde: 3 × P1, 5 × P2, 6 × P3.

---

## P1 — falsch / unsicher / Datenverlust

### A1 · Kundenübernahme in doku macht alle verschlüsselten Felder des Quellkunden unlesbar

| | |
|---|---|
| Schwere | **P1 (Datenverlust an echten Kundendaten)** |
| Datei | `doku/server.js`, `POST /api/customers/:id/uebernehmen` (Übernahmeschleife); `doku/crypto-fields.js:100` |

Beleg — die Übernahme hängt jede Tabelle mit `customer_id` stumpf um:

```js
const tables = await takeoverTables(client);
for (const table of tables) {
  const r = await client.query(`UPDATE "${table}" SET customer_id = $1 WHERE customer_id = $2`, [targetId, sourceId]);
```

Die AAD jedes Chiffrats bindet aber genau diesen Kunden:

```js
function fieldAad(table, field, customerId) {
  return Buffer.from(`${table}:${field}:${customerId}`, "utf8");
}
```

`takeoverTables()` liefert aus `information_schema` u. a. `general_devices`, `it_users`,
`providers`, `access_credentials` und `locations`. Nach dem `UPDATE` wird jedes Passwort mit
`fieldAad(table, "passwort", targetId)` gelesen, verschlüsselt wurde es mit `sourceId`. Die
GCM-Auth-Prüfung schlägt fehl; der Rückfall in `decryptField()` versucht nur noch „ganz ohne AAD"
und greift bei AAD-gebundenen Werten nicht:

```js
if (aad) { try { return decryptOnce(stored, undefined); } catch (err2) { announceFailure(stored); return DECRYPT_FAILED; } }
```

Ergebnis: **alle** Zugangsdaten, Gerätepasswörter, WLAN-Schlüssel und
`network_overview.domaenen_admin_passwort` des Quellkunden stehen danach dauerhaft auf
„(nicht entschlüsselbar)" — auch nach einem Rücksetzen der `customer_id`, weil die Transaktion
längst committed ist. Über `wlans`/`network_overview` trifft es zusätzlich alles, was am
mitgezogenen `locations`-Datensatz hängt. Die Bestätigung („Namen abtippen") schützt nicht davor,
weil der Schaden auch bei völlig korrekter Bedienung eintritt.

Fix: in derselben Transaktion vor (oder nach) dem `UPDATE` jedes AAD-gebundene Feld umschlüsseln —
`decryptField(v, fieldAad(t, f, sourceId))` → `encryptField(v, fieldAad(t, f, targetId))`, über eine
explizite Registry der verschlüsselten (Tabelle, Feld)-Paare, und bei einem einzigen
`DECRYPT_FAILED` die Übernahme abbrechen statt weiterzumachen. Bis das steht: die Route sperren.
Zusätzlich die Migrationsprobe auf der Wegwerf-Kopie um „jedes Chiffrat ist nach der Übernahme noch
entschlüsselbar" erweitern — die heutige Probe zählt nur Zeilen und hätte das nicht gesehen.

### A2 · Credential-Rotation sperrt den Agenten dauerhaft aus, wenn die Heartbeat-Antwort verloren geht

| | |
|---|---|
| Schwere | **P1 (Ausfall der Flotte, genau der Fall, den die Überlappung abdecken soll)** |
| Datei | `doku/agent-api.js` (Heartbeat, Rotationszweig) |

Beleg — die Rotation wird nur dem *aktuellen* Credential angeboten:

```js
if (agent.credential_id && agent.credential_valid_until === null && ageDays >= CREDENTIAL_MAX_AGE_DAYS) {
```

Nach der Rotation trägt die Zeile des alten Credentials `valid_until = now() + 48 h`. Meldet sich
der Agent danach wieder mit dem alten (weil die Antwort mit dem neuen verloren ging, der Dienst
starb oder `Config.SaveCredential` fehlschlug), liefert `agentFromToken()` genau diese Zeile,
`credential_valid_until` ist **nicht** null — und es wird nie wieder rotiert. Nach 48 Stunden ist
der Agent tot und braucht eine Neuregistrierung vor Ort.

Der Kommentar im Collector behauptet das Gegenteil (`agent/Emha.Collector/AgentService.cs`):

```cs
// misslingt es (Datei gesperrt, Platte voll), läuft der Agent mit dem alten weiter und bekommt beim
// nächsten Heartbeat dasselbe Angebot noch einmal.
```

Verschärfend: `recordCredential()`, das `UPDATE rmm_agents SET credential_hash` und das Senden der
Antwort laufen ohne gemeinsame Transaktion. Scheitert der `UPDATE`, ist serverseitig schon rotiert,
`rotate` wird aber auf `null` gesetzt — derselbe Ausgang.

Fix: die Bedingung von „Credential ist das aktuelle" auf „der Agent kennt das aktuelle noch nicht"
umstellen, d. h. bei einem Treffer auf eine Zeile mit `valid_until IS NOT NULL` das *aktuelle*
Credential erneut ausliefern (der Hash steht in `rmm_agents.credential_hash` — dafür ist er da), statt
gar nichts zu schicken. Alternativ ein `confirmed_at` je Credential und die Rotation erst
abschließen, wenn sich der Agent einmal mit dem neuen gemeldet hat. Zusätzlich `recordCredential` +
`UPDATE rmm_agents` in eine Transaktion legen. Und den Kommentar in `AgentService.cs` korrigieren.

### A3 · `/api/internal/events` und `/api/internal/sync-status` sind vom Browser jedes angemeldeten Nutzers erreichbar

| | |
|---|---|
| Schwere | **P1 (jeder SSO-Nutzer kann Abgleich-Warnungen abschalten und Ereignisse fälschen)** |
| Datei | `customers/server.js:118`; `caddy/Caddyfile` (Host `customers.{$DOMAIN}`, Snippet `sso_app`) |

Beleg — die neuen internen Routen hängen allein am Kundenstamm-Secret:

```js
app.use("/api/internal", createInternalConsoleRouter({ db, headerUtf8 }));
```

Und genau dieses Secret stempelt Caddy auf **jede** Anfrage des Hosts, auch auf die aus einem
Browser-`fetch`:

```
	import sso_app customers:3000 {env.CUSTOMERS_INTERNAL_SECRET}
```

`customers` hat die Policy `open` (`customers/lib/console/modules.js:22`), also erreicht jeder
angemeldete Mitarbeiter `https://customers.<domain>/api/internal/sync-status`. Ein
`{"app":"doku","lastError":null,"unadopted":0}` ruft in `recordSyncStatus()` zweimal
`closeFinding()` auf und **schließt damit echte offene Befunde** (`sync-fehler`, `unadoptiert`), die
sonst in der Attention Queue jedes Nutzers stünden. Über `/api/internal/events` lassen sich
beliebige `customer.deleted`/`ticket.created`-Einträge mit fremdem `X-Origin-App` in die Timeline
schreiben.

Der Mechanismus ist älter als diese Runde (dieselbe Strecke erreicht
`DELETE /api/internal/customers/:id`), die neuen Routen machen daraus aber erstmals eine
*Unterdrückung von Warnungen*. Fix: am Rand schließen — im `console_api`-Stil ein
`@internal path /api/internal/*` → `respond 404` als erster `handle`-Block auf jedem Host
(vor `sso_app`), damit `/api/internal/*` ausschließlich aus dem Docker-Netz `web` erreichbar
bleibt. Das ist eine Zeile je Host und deckt alle Apps gleichzeitig ab.

---

## P2 — Fehlverhalten in Randfällen

### A4 · Fan-out-Cache ohne Nutzer, obwohl das Protokoll Filterung je Aufrufer vorsieht

| | |
|---|---|
| Schwere | P2 (latenter Cross-User-Leak) |
| Datei | `customers/lib/console/cache.js:3`, `customers/lib/console/fanout.js:11`, `attention.js:61`, `search.js:146` |

`cache.js` begründet den nutzerlosen Schlüssel damit, dass die Modulantwort nicht am Nutzer hängt:

```js
// Der Cache-Schlüssel enthält BEWUSST KEINEN Nutzer: … (das Modul sieht nur `X-Internal-Auth`).
```

`fanout.js` schickt demselben Modul aber ausdrücklich den Aufrufer mit und lädt zur Filterung ein:

```js
"X-Console-Actor": String(actor || "").slice(0, 150),
"X-Console-Groups": (Array.isArray(groups) ? groups : []).join("|").slice(0, 500),
```

Heute wertet kein Modul die Header aus (geprüft: tickets, status, know, doku) — der Cache ist also
aktuell dicht. Sobald ein Modul der Einladung folgt (know hat mit `/api/internal/console-search`
schon die dafür gedachte Route), liefert `attention:<slug>` bzw.
`search:<slug>:<q>:<limit>:<kunde>` 30 bzw. 10 Sekunden lang die Antwort des ersten Anfragers an
alle anderen aus. Fix: `keyOf` um einen stabilen Hash der berechtigten Gruppen erweitern, oder — das
Ehrlichere — den Header nur an Module schicken, deren Tabelleneintrag ein Flag
`callerScoped: true` trägt, und genau für die den Cache-Schlüssel erweitern. Der Kommentar in
`cache.js` muss in beiden Fällen mit.

### A5 · Der globale Notaus wird von einer engeren `enabled = true`-Zeile überstimmt

| | |
|---|---|
| Schwere | P2 (Notaus wirkt nicht vollständig) |
| Datei | `doku/feature-flags.js:43` |

```js
if (best === null || rank > RANK[best.scope]) best = r;
```

Die spezifischste Ebene gewinnt — für eine Freischaltung richtig, für eine Not-Abschaltung falsch.
Steht für `agent_commands` irgendwo eine Zeile `('customer', 42, true)` (z. B. weil jemand einen
früheren Notaus kundenweise wieder aufgehoben hat), liefert
`UPDATE … SET enabled = false WHERE flag='agent_commands' AND scope='global'` für Kunde 42 weiterhin
Befehle aus — und `commandsAllowed()` in `agent-api.js` meldet für dessen Agenten `halted = false`.
Migration 017 beschreibt das Verhalten anders („kein Agent bekommt mehr einen Befehl").

Fix: für Flags mit `defaultEnabled: true` (also für den Notaus) die Regel umdrehen — ein
`enabled = false` auf einer beliebigen passenden Ebene gewinnt gegen jedes `true`. Am saubersten als
eigenes Feld `killSwitch: true` in `FLAGS`, damit die Sonderregel im Code benannt ist und nicht aus
`defaultEnabled` erraten wird.

### A6 · `/api/console/search` ohne Mengenbegrenzung: ein Nutzer, sechs Module je Anschlag

| | |
|---|---|
| Schwere | P2 (Verstärkung nach innen) |
| Datei | `customers/console-api.js:113`, `customers/lib/console/search.js:146` |

```js
keyOf: (m) => `search:${m.slug}:${q}:${limit}:${customer ? customer.id : ""}`,
```

Der Schlüssel enthält die Suchzeichenkette, also umgeht jede neue Eingabe den 10-Sekunden-Cache und
löst einen Fan-out an alle Module mit `search`-Fähigkeit aus (heute sechs). Im Kundenstamm gibt es
keinerlei Rate-Limit (`grep -rn "rateLimit" customers/` ist leer), anders als in know
(`rateLimit.perUser`) oder status (`rateLimiter`). Die Palette selbst entprellt zwar 250 ms, aber
das ist Clientseite. Ein Skript im Browser eines angemeldeten Nutzers kann damit sechs Dienste
gleichzeitig fluten; der 3-Sekunden-Timeout plus Breaker fängt die Folge, nicht die Ursache.

Fix: `rateLimit.perUser`-Muster aus know übernehmen und auf `/api/console/search` und
`/api/console/attention` legen (z. B. 60/min je Nutzer), 429 mit `Retry-After`.

### A7 · Die Console-Rechtetabelle kennt den Superuser-Bypass nicht

| | |
|---|---|
| Schwere | P2 (zweite Fassung der Policy läuft von der ersten weg) |
| Datei | `customers/lib/console/modules.js:91`, `customers/server.js:48` |

```js
function isAllowed(mod, groups = []) {
  if (groups.includes("admins")) return true;
```

`authUser()` leitet `isAdmin` ebenfalls nur aus der Gruppe ab (`isAdmin: groups.includes("admins")`).
Die Authentik-Policies haben laut Bauregel 2 und `doku/permissions.js` dagegen einen
`request.user.is_superuser`-Bypass. Ein Superuser, der nicht zusätzlich in `admins` steht, kommt in
jede App hinein, sieht in der Console aber nur die `open`-Module — und, schlimmer, die Attention
Queue fragt die anderen Module für ihn gar nicht erst ab (`allowedWithCapability`). Er bekommt also
eine unvollständige Lage präsentiert, ohne dass irgendwo „kein Zugriff" stünde (das ist laut
`attention.js:8` ja gerade gewollt unsichtbar). Die Richtung ist sicher, die Auskunft ist falsch.

Fix: Authentik liefert keine `is_superuser`-Aussage im Header — entweder die Gruppenmitgliedschaft
`admins` für jeden Superuser zur Pflicht erklären und das in
`authentik/blueprints/access-control.yaml` sowie in `console-modules.test.js` festnageln, oder im
Blueprint eine Gruppe mitgeben, die `is_superuser` widerspiegelt. Auf jeden Fall dokumentieren: der
Kommentar in `modules.js:4` nennt die Tabelle „die zweite Fassung derselben Wahrheit", diese
Abweichung gehört dort benannt.

### A8 · `resolve()` verwechselt „global ohne scope_id" mit „Kunde 0"

| | |
|---|---|
| Schwere | P2 |
| Datei | `doku/feature-flags.js:39` |

```js
(r.scope === "customer" && Number(r.scope_id) === Number(ctx?.customerId)) ||
```

`Number(null) === Number(null)` ist `0 === 0`, also `true`. Eine Zeile `('customer', NULL, …)` —
vom Schema nicht verboten, `scope_id` ist nullable und nur der partielle Unique-Index verlangt
`scope_id IS NOT NULL` — passt damit auf jeden Kontext ohne Kunden und schlägt wegen `rank 1 > 0`
die globale Zeile. Beim Notaus heißt das: eine versehentlich mit NULL angelegte Kundenzeile
überschreibt den globalen Schalter.

Fix: vor dem Vergleich auf `r.scope_id != null && ctx?.customerId != null` prüfen (gleich für
`location`/`device`, dort ist die Null-Prüfung schon da — nur bei `customer` fehlt sie), und in
Migration 010 nachziehen wäre falsch (angewendete Datei), also den Check im Code.

---

## P3 — Stil, Klarheit, Vereinfachung

### A9 · `X-Console-Groups` wird mitten im Gruppennamen abgeschnitten

`customers/lib/console/fanout.js:155`: `.join("|").slice(0, 500)`. Ein Nutzer mit vielen Gruppen
bekommt eine abgeschnittene letzte Gruppe übermittelt (`tool-runbo`). Heute folgenlos, weil kein
Modul den Header auswertet — genau deshalb fällt es später niemandem auf. Fix: Gruppen einzeln
anhängen, solange 500 Zeichen nicht überschritten sind, und die Zahl der weggelassenen mitsenden
(oder hart auf „vollständig oder gar nicht" gehen).

### A10 · `GET /api/reconcile` ist ungeschützt, `ignore`/`run` daneben sind `requireAdmin`

`customers/server.js`: `app.get("/api/reconcile", (req, res) => …)` ohne Wächter, direkt gefolgt von
`app.post("/api/reconcile/:id/ignore", requireAdmin, …)`. Die Liste enthält Kundennamen und
App-Zustände, die in dieser App ohnehin sichtbar sind — inhaltlich also kein Leck, aber die
asymmetrische Absicherung liest sich wie ein Versehen. Entweder bewusst offen lassen (dann ein
Kommentar wie bei den anderen offenen Routen) oder `requireAdmin` ergänzen.

### A11 · `logChange()` mit `customerId = null`

`customers/server.js`, `POST /api/reconcile/:id/ignore`:
`logChange(db, result.value.customerId, { … })`. `findingOut()` liefert `customerId: row.customer_id || null`,
und Befunde der Art `sync-fehler`/`unadoptiert` haben keinen Kunden — der Protokolleintrag landet
dann auf `NULL`. Fix: bei fehlendem Kunden gar nicht in `changes` schreiben oder einen expliziten
Sammel-Schlüssel verwenden.

### A12 · Der Kommandoausgabe-Redakteur greift nicht für das lokale Agentenprotokoll

`doku/command-state.js` redigiert die Ausgabe auf dem Server (`redactOutput`), der Collector
schreibt sie vorher ungefiltert auf die Platte des Kunden:

```cs
var logged = outcome.Output.Length > 500 ? outcome.Output[..500] + "…" : outcome.Output;
```

Gekürzt ist nicht redigiert. Fix: `redactOutput` als kleine C#-Entsprechung im Collector (dieselben
vier Regeln) oder gar keine Ausgabe ins lokale Protokoll, nur Länge und Exit-Code.

### A13 · Der Rückfall in `agentFromToken()` übernimmt ein Credential ohne Spur

`doku/agent-api.js`:

```js
await recordCredential(pool, agent.id, hash, "nachgetragen", { overlapHours: 0 }).catch(() => {});
```

Dieser Zweig entwertet das bisher unbefristet gültige Credential sofort und macht das vorgelegte zum
aktuellen — ohne `logAudit`, und ein Fehler wird verschluckt. Für die Freigabe einer
Wiederanmeldung ist das Verhalten richtig, aber es ist ein Credential-Tausch und gehört ins Audit
(dieselbe Begründung, die für `credential-rotated` und den Wiederanmelde-Eintrag schon gilt).

### A14 · Statusseiten-Token im Fan-out; Ereignis-`detail` ohne Längengrenze

Zwei kleine Anmerkungen zur Datensparsamkeit der Fan-out-Antworten:

- `status/server.js`, Summary: `url: ${PUBLIC_BASE_URL}/p/${publicPage.token}` gibt den Token der
  öffentlichen Statusseite in die Cockpit-Kachel. Er ist als teilbar gedacht und status ist
  `policy: "open"`, also keine Rechteumgehung — aber ein Bearer-artiger Wert in einer
  Fan-out-Antwort verdient einen Kommentar, damit ihn beim nächsten Umbau niemand für harmlos hält.
- `status/lib/scheduler.js`: `data: { kind, detail: detail || null }` reicht `result.detail`
  ungekappt an `validateEvent()`. Über 4 KB wird das Ereignis nicht gekürzt, sondern **verworfen**
  (`stack-events.js`: `data ist größer als 4096 Byte`), und zwar still bis auf eine Logzeile. Fix:
  `detail` vor dem Emit auf ~300 Zeichen kappen, wie `text()` es im Fan-out tut.

---

## Geprüft und in Ordnung

Die Korrekturrunde muss Folgendes nicht anfassen — es wurde gezielt gegen die Fragen aus dem Auftrag
geprüft und hält:

- **X-Console-Auth fail-closed, keine Oder-Verknüpfung.** `console-api.js:80–85`: leeres Geheimnis →
  503, falsches → 401, timing-sicherer Vergleich mit Längenprüfung vorweg. Die Prüfung läuft
  *zusätzlich* zur Kundenstamm-Sperre in `server.js:100`, nicht alternativ dazu. Genau das prüfen
  `customers/test/console-api.test.js` (401 ohne Header, 401 mit falschem Header, 503 ohne
  Konfiguration).
- **Nicht berechtigte Module werden nie angefragt.** `allowedWithCapability()` filtert vor dem
  Fan-out; `fanout()` bekommt nur berechtigte Module und nimmt sie deshalb weder in `results` noch in
  `degraded` auf. Die Unterscheidung „kein Zugriff" ≠ „nicht erreichbar" ist konsequent umgesetzt.
- **Aktiver Kunde ist nirgends Autorisierungsquelle.** `/attention`, `/search`, `/timeline` und
  `/customers/:id/quick` leiten den Kunden jeweils aus Pfad oder Query ab; `readPrefs()` liefert ihn
  nur als Anzeigevorfilter. Die Timeline filtert serverseitig über `app IN (…)` aus `allowedSlugs`,
  nicht im Browser.
- **Keine Geheimnisse/Geräte-IDs/Chiffrate in den Fan-out-Antworten.** doku denyt Typ „Zugangsdaten"
  und wirft jeden Rohsatz komplett weg, der `machine_guid`/`smbios_uuid`/`serial`/`passwort`/`token`
  als Feldnamen mitbringt (`redactConsoleSearch`); status gibt `name`/`kind`/`target` heraus, nie
  `config` (Heartbeat-Token und Basic-Auth liegen dort, `target` ist bei Heartbeats sogar NULL);
  tickets gibt nur aus, was auf einer Ticketliste steht.
- **know: der ungefilterte `/api/internal/search` bleibt tickets vorbehalten.** Die Console ruft
  ausschließlich `/api/internal/console-search` (`modules.js:29` setzt `searchPath`), das über
  `centralIdFilterClause()` „alle ODER genau dieser Kunde" filtert. Alle `/api/internal/*`-Routen
  hängen an `createInternalAuthMiddleware(CUSTOMERS_INTERNAL_SECRET)` (`know/server.js:99`), also
  *vor* den neuen Routen — trotz ihrer Lage im Quelltext sind sie nicht ungeschützt.
- **Events-Allowlist ist dicht.** `validateEvent()` weist unbekannte Felder ab (statt sie zu
  ignorieren), prüft `type` gegen den festen Katalog, `event_id` gegen `^[A-Za-z0-9_.:-]+$` und ≤ 64
  Zeichen, `data` auf Tiefe ≤ 3, ≤ 4 KB und rekursiv auf
  `password|secret|token|key|credential`-Schlüssel, URLs nur `http:`/`https:`.
  `INSERT OR IGNORE` auf `event_id` macht doppelte Zustellung zum No-op.
- **Migrationen additiv und idempotent.** doku 017 (`ON CONFLICT DO NOTHING` greift, weil
  `idx_flags_global` als partieller Unique-Index existiert), 018 (nur `CREATE TABLE/INDEX IF NOT
  EXISTS` + Backfill mit `ON CONFLICT DO NOTHING`), 019 (nur `ADD COLUMN IF NOT EXISTS` + partieller
  Index). customers Schritt 3 und status v4 sind neue, nummerierte Schritte; keine bereits
  angewendete Datei wurde verändert (`git diff` zeigt unter `doku/migrations/` ausschließlich neue
  Dateien).
- **Notaus wirkt im Auslieferpfad und im Heartbeat.** `GET /api/agent/v1/commands` bricht vor dem
  Ablaufen ab (die Warteschlange bleibt erhalten), der Heartbeat setzt `quarantined` und
  `commandsHalted`. Ausgewertet wird beim Ausliefern, nicht beim Anlegen — die im Bericht genannte
  Lücke ist geschlossen (Einschränkung siehe A5).
- **Timing-sichere Vergleiche überall.** `console-api.js:32`, `customers/server.js:100`,
  `doku/central-customers.js:22`, `status/server.js` (`consoleSecretOk`), `tickets/server.js`
  (`consoleAuthOk`), `know/lib/customersInternal.js:22` — alle mit Längenprüfung vor
  `timingSafeEqual` und alle fail-closed bei leerem Secret. Fehlersemantik einheitlich 404 statt 403
  auf den Console-Endpunkten.
- **Größenbegrenzungen an den neuen Routen.** `express.json({ limit: "256kb" })` steht vor dem
  Console-Router; `mergePrefs`/`sanitizePrefs` begrenzen jedes Feld einzeln (8 Zuletzt, 12
  Favoriten, 20 Module × 12 Filter × 300 Zeichen); `MAX_BATCH = 100` für Ereignisse; `MAX_ITEMS`/
  `MAX_TOTAL`/`MAX_LIMIT` im Fan-out. Der `savedFilters`-Merge löscht die Einträge fremder Module
  nicht.
- **XSS.** `shared/app-shell.js` baut Markup ausschließlich aus festen Zeichenketten plus
  `icon()` (Nachschlagetabelle, unbekannter Name → leer); alles vom Server geht über `textContent`.
  `location.assign(entry.url)` ist unkritisch, weil `httpUrl()` im Fan-out `javascript:` und
  `data:` bereits ausschließt und die Palette grundsätzlich nur navigiert, nie ausführt.
  `assistant-widget.js` setzt Profiltexte per `textContent`/`setAttribute`; `escapeHtml()` wird nur
  in Element-Inhalten verwendet (nie in Attributwerten mit Anführungszeichen), `is-${risk}` stammt
  aus einer festen Schlüsselmenge.
- **CSP-konform.** Kein Inline-Script, keine `onclick=`; die Shell lädt `shared/dialog.js` über
  `document.createElement("script")` same-origin nach.
- **Caddy.** Alle 16 App-Hosts (inkl. Apex/dashboard) importieren `console_api`, und auf jedem steht
  der Import vor dem breiteren Zweig — bei `go` vor `@admin path /api/*`, bei tickets/status/know/
  doku/pass/share vor deren `@public`-Zweigen. `route {}` im Snippet stellt sicher, dass
  `strip_client_identity` vor `forward_auth` läuft (die Falle von 2026-09-16). Der
  `header_up X-Console-Auth` überschreibt einen vom Client mitgebrachten Wert.
  `CONSOLE_PROXY_SECRET` steht in `.env.example`, in `docker-compose.yml` nur bei `caddy` und
  `customers`, in keiner App.
- **Kanonische Client-Kopien byte-identisch.** `md5sum` über `customers/client/stack-events.js` und
  `status|tickets|doku/lib/stack-events.js` ergibt denselben Hash; ebenso für `customers-sync.js`
  über alle sieben Apps.
- **Kein Auto-Merge.** `customers/lib/reconcile.js` schreibt ausschließlich Befunde
  (`upsertFinding`); `ensureNameUniqueIndex()` legt den Index bei vorhandenen Dubletten bewusst
  *nicht* an und meldet sie stattdessen — ein Dienst, der wegen Altdaten nicht startet, wäre bei
  echten Kundendaten das schlechtere Übel. Der Levenshtein-Schwellwert 2 dient nur dem Vorschlag.
- **rmm-Leserouten.** Die fünf `rmm.view`-Prüfungen in `rmm-routes.js` sind heute wirkungslos
  (`permissionsFor()` vergibt `rmm.view` bedingungslos), stehen aber an der richtigen Stelle und
  landen im Audit. Das ist bewusst so dokumentiert und kein Befund.
