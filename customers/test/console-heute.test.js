// Glocke der Shell (Heute-Runde 2026-09-26): Vertrag 2.3 im Fan-out, „Heute" nach Fälligkeit,
// Quittieren/Zurückstellen als Nutzerzustand, Posteingang (nur settings schreibt, Rechtefilter
// beim Lesen), Zähler der Glocke, Zeitzone der Voreinstellungen, Aufbewahrung.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-heute-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { sanitizeAttentionItems } = require("../lib/console/fanout");
const { selectToday, dueOf } = require("../lib/console/today");
const { signature, validateStateChange, purgeAttentionState, ACK_RETENTION_MS } = require("../lib/console/attention-state");
const inbox = require("../lib/console/inbox");
const clock = require("../lib/console/clock");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
// Ohne tool-doku: doku-Meldungen im Posteingang darf dieser Nutzer nicht sehen, tickets (offen) schon.
const TECH = {
  "X-Internal-Auth": "test",
  "X-Console-Auth": "console-geheim",
  "X-Authentik-Username": "t.technik",
  "X-Authentik-Name": "Tom Technik",
  "X-Authentik-Email": "t.technik@example",
  "X-Authentik-Groups": "tool-lookup",
};
const SETTINGS_ORIGIN = require("@emha/stack-core/service-auth-testkit").headers("settings", "customers"); // Dienst-Token (vf-w3b-auth)

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
let now = Date.now();
let ticketItems = [];

const fakeFetch = async (url) => {
  const u = String(url);
  if (u.includes("//tickets:") && u.includes("/attention")) {
    return new Response(JSON.stringify({ items: ticketItems }), { headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ items: [], results: [] }), { headers: { "content-type": "application/json" } });
};

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  now = Date.now();
  ticketItems = [
    { id: "ticket:1", severity: "critical", problem: "SLA-Frist überschritten", owner: "a.schmidt", kind: "sla", dueAt: new Date(now - 30 * MIN).toISOString(), object: { label: "T-1", url: "https://tickets.beispiel.test/#/tickets/1" } },
    { id: "ticket:2", severity: "warning", problem: "SLA-Frist läuft in 40 Minuten ab", owner: "t.technik", kind: "sla", dueAt: new Date(now + 40 * MIN).toISOString(), object: { label: "T-2" },
      actions: [{ label: "Übernehmen", url: "https://tickets.beispiel.test/#/tickets/2" }, { label: "böse", url: "javascript:alert(1)" }] },
    { id: "ticket:3", severity: "info", problem: "Wartet seit 4 Tagen auf den Kunden", object: { label: "T-3" } },
    { id: "ticket:4", severity: "info", problem: "Fällig in drei Tagen", kind: "frist", dueAt: new Date(now + 72 * HOUR).toISOString(), object: { label: "T-4" } },
  ];
  server = await listen(createApp({ fetch: fakeFetch, consoleTimeoutMs: 200 }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// --- Vertrag 2.3 im Fan-out ---------------------------------------------------------------------
test("sanitizeAttentionItems: dueAt, kind und actions werden geprüft übernommen", () => {
  const [a, b] = sanitizeAttentionItems({
    items: [
      { id: "1", problem: "x", dueAt: "2026-09-26T10:00:00+02:00", kind: "sla", actions: [{ label: "A", url: "https://a.test/" }, { label: "B", url: "javascript:x" }, { label: "C", url: "https://c.test/" }, { label: "D", url: "https://d.test/" }] },
      { id: "2", problem: "y", dueAt: "kein Datum", kind: "<b>fremd</b>", actions: "nein" },
    ],
  }, "tickets");
  assert.equal(a.dueAt, "2026-09-26T08:00:00.000Z");
  assert.equal(a.kind, "sla");
  assert.deepEqual(a.actions, [{ label: "A", url: "https://a.test/" }, { label: "C", url: "https://c.test/" }], "höchstens zwei, nur http(s)");
  assert.equal(b.dueAt, null);
  assert.equal(b.kind, null);
  assert.deepEqual(b.actions, []);
});

// --- Auswahl „Heute" ----------------------------------------------------------------------------
test("selectToday: Fenster 48 h, Einteilung, Sortierung nach Fälligkeit, Alarm ohne dueAt ab since", () => {
  const t0 = Date.parse("2026-09-26T08:00:00Z"); // 10:00 in Berlin
  const items = [
    { id: "m:later", severity: "info", problem: "später", dueAt: new Date(t0 + 30 * HOUR).toISOString() },
    { id: "m:far", severity: "critical", problem: "zu weit", dueAt: new Date(t0 + 49 * HOUR).toISOString() },
    { id: "m:none", severity: "critical", problem: "ohne Frist" },
    { id: "m:alarm", severity: "critical", problem: "Alarm", kind: "alarm", since: new Date(t0 - 2 * HOUR).toISOString() },
    { id: "m:today", severity: "warning", problem: "heute", dueAt: new Date(t0 + 5 * HOUR).toISOString(), owner: "anna" },
  ];
  const { items: out, counts } = selectToday(items, { now: t0, tz: "Europe/Berlin", username: "anna" });
  assert.deepEqual(out.map((i) => i.id), ["m:alarm", "m:today", "m:later"]);
  assert.deepEqual(out.map((i) => i.bucket), ["overdue", "today", "soon"]);
  assert.equal(out[1].mine, true);
  assert.deepEqual(counts, { overdue: 1, today: 1, soon: 1, total: 3, mine: 1, acked: 0, snoozed: 0, severe: { overdue: 1, today: 1 } });
  assert.equal(dueOf({ kind: "frist", since: "2026-01-01T00:00:00Z" }), null, "nur Alarme fallen auf since zurück");
});

// Nachbesserung d2-fix: der 60-s-Poll der Glocke (/api/console/bell) überschrieb bell.due mit
// ALLEN Schweregraden statt nur Kritisch+Warnung — der Zähler sprang zwischen beiden Zuständen.
// counts.severe zählt overdue/today getrennt nur für Kritisch+Warnung; bei gemischten Schweregraden
// muss counts.severe von counts abweichen (ohne Fix wäre severe gleich counts, dieser Test rot).
test("selectToday: counts.severe zählt overdue/today nur für Kritisch+Warnung, nicht Hinweise", () => {
  const t0 = Date.parse("2026-09-26T08:00:00Z");
  const items = [
    { id: "m:crit-overdue", severity: "critical", problem: "kritisch überfällig", dueAt: new Date(t0 - HOUR).toISOString() },
    { id: "m:info-overdue", severity: "info", problem: "Hinweis überfällig", dueAt: new Date(t0 - 2 * HOUR).toISOString() },
    { id: "m:warn-today", severity: "warning", problem: "Warnung heute", dueAt: new Date(t0 + 2 * HOUR).toISOString() },
    { id: "m:info-today", severity: "info", problem: "Hinweis heute", dueAt: new Date(t0 + 3 * HOUR).toISOString() },
  ];
  const { counts } = selectToday(items, { now: t0, tz: "Europe/Berlin" });
  assert.equal(counts.overdue, 2, "beide überfälligen Einträge zählen für den Bucket");
  assert.equal(counts.today, 2, "beide heutigen Einträge zählen für den Bucket");
  assert.deepEqual(counts.severe, { overdue: 1, today: 1 }, "nur Kritisch/Warnung zählen für die Glocke");
});

test("selectToday: Quittung gilt nur für dieselbe Signatur, Zurückstellung nur bis zum Ablauf", () => {
  const t0 = Date.now();
  const item = { id: "m:1", severity: "warning", kind: "sla", problem: "läuft in 45 Minuten ab", dueAt: new Date(t0 + HOUR).toISOString() };
  const sig = signature(item);
  const acked = new Map([["m:1", { acked_at: t0, acked_sig: sig, snoozed_until: null }]]);
  assert.equal(selectToday([item], { now: t0, states: acked }).items[0].state, "acked");
  // Der Problemtext zählt mit — die Quittung bleibt.
  assert.equal(selectToday([{ ...item, problem: "läuft in 44 Minuten ab" }], { now: t0, states: acked }).items[0].state, "acked");
  // Eskalation (Schwere) hebt die Quittung auf.
  const escalated = selectToday([{ ...item, severity: "critical" }], { now: t0, states: acked });
  assert.equal(escalated.items[0].state, "open");
  assert.equal(escalated.counts.total, 1);
  const snoozed = new Map([["m:1", { acked_at: null, acked_sig: null, snoozed_until: t0 + HOUR }]]);
  const s = selectToday([item], { now: t0, states: snoozed });
  assert.equal(s.items[0].state, "snoozed");
  assert.equal(s.counts.snoozed, 1);
  assert.equal(s.counts.total, 0);
  const expired = new Map([["m:1", { acked_at: null, acked_sig: null, snoozed_until: t0 - 1 }]]);
  assert.equal(selectToday([item], { now: t0, states: expired }).items[0].state, "open");
});

// --- Zeitzone -----------------------------------------------------------------------------------
test("clock: morgen 8 Uhr und nächste Woche in Berliner Zeit, auch über die Zeitumstellung", () => {
  const tz = "Europe/Berlin";
  // Samstag, 24.10.2026, 22:30 Berlin (Sommerzeit, UTC+2). In der Nacht auf Sonntag endet die Sommerzeit.
  const sat = Date.parse("2026-10-24T20:30:00Z");
  assert.equal(new Date(clock.snoozeUntil("tomorrow", sat, tz)).toISOString(), "2026-10-25T07:00:00.000Z", "Sonntag 8 Uhr Winterzeit = 07:00 UTC");
  assert.equal(new Date(clock.snoozeUntil("week", sat, tz)).toISOString(), "2026-10-26T07:00:00.000Z", "Montag 8 Uhr");
  // Am Montag selbst heißt „nächste Woche" der folgende Montag, nicht heute.
  const mon = Date.parse("2026-10-26T06:00:00Z");
  assert.equal(new Date(clock.snoozeUntil("week", mon, tz)).toISOString(), "2026-11-02T07:00:00.000Z");
  assert.equal(clock.snoozeUntil("1h", mon, tz), mon + HOUR);
  assert.equal(new Date(clock.endOfDay(Date.parse("2026-09-26T21:59:00Z"), tz) + 1).toISOString(), "2026-09-26T22:00:00.000Z");
  assert.equal(clock.zoneOf({ STACK_TZ: "Nirgendwo/Quatsch" }), "Europe/Berlin");
});

test("validateStateChange: ablehnend vor dem Schreiben", () => {
  assert.ok(validateStateChange({ id: "tickets:ticket:1", action: "ack" }).error, "ack ohne sig");
  assert.ok(validateStateChange({ id: "tickets:ticket:1", action: "snooze", until: "morgen" }).error);
  assert.ok(validateStateChange({ id: "kein doppelpunkt", action: "unack" }).error);
  assert.ok(validateStateChange({ id: "tickets:1", action: "loeschen" }).error);
  assert.deepEqual(validateStateChange({ id: "tickets:1", action: "snooze", until: "week" }).value, { id: "tickets:1", action: "snooze", until: "week" });
});

// --- Routen „Heute" -----------------------------------------------------------------------------
test("GET /api/console/today: nur Fälliges, mine markiert, Zustand wirkt je Nutzer", async () => {
  const r = await call("GET", "/api/console/today", { headers: TECH });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ids = r.data.items.map((i) => i.id);
  assert.deepEqual(ids, ["tickets:ticket:1", "tickets:ticket:2"], "ohne Frist und >48 h fallen weg");
  assert.equal(r.data.items[1].mine, true);
  assert.equal(r.data.items[0].mine, false);
  assert.deepEqual(r.data.items[1].actions, [{ label: "Übernehmen", url: "https://tickets.beispiel.test/#/tickets/2" }]);
  assert.equal(r.data.counts.overdue, 1);
  assert.equal(r.data.timeZone, "Europe/Berlin");

  const sig = r.data.items[0].sig;
  const ack = await call("POST", "/api/console/attention/state", { headers: TECH, body: { id: "tickets:ticket:1", action: "ack", sig } });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  const snooze = await call("POST", "/api/console/attention/state", { headers: TECH, body: { id: "tickets:ticket:2", action: "snooze", until: "1h" } });
  assert.equal(snooze.status, 200);
  assert.ok(Date.parse(snooze.data.snoozedUntil) > Date.now() + 50 * MIN);

  const after1 = await call("GET", "/api/console/today", { headers: TECH });
  assert.deepEqual(after1.data.items.map((i) => i.state), ["acked", "snoozed"]);
  assert.equal(after1.data.counts.total, 0);
  // Ein anderer Nutzer sieht davon nichts.
  const other = await call("GET", "/api/console/today", { headers: CONSOLE });
  assert.deepEqual(other.data.items.map((i) => i.state), ["open", "open"]);

  const bell = await call("GET", "/api/console/bell", { headers: TECH });
  assert.equal(bell.status, 200);
  assert.deepEqual(bell.data.due, { overdue: 0, today: 0, soon: 0, degraded: 0, severe: { overdue: 0, today: 0 } });

  await call("POST", "/api/console/attention/state", { headers: TECH, body: { id: "tickets:ticket:1", action: "unack" } });
  await call("POST", "/api/console/attention/state", { headers: TECH, body: { id: "tickets:ticket:2", action: "unsnooze" } });
  const rows = getDb().prepare("SELECT COUNT(*) AS n FROM attention_state WHERE username = 't.technik'").get().n;
  assert.equal(rows, 0, "leerer Zustand hinterlässt keine Zeile");
});

test("POST /api/console/attention/state: ungültig → 400, ohne Console-Geheimnis → 401", async () => {
  const bad = await call("POST", "/api/console/attention/state", { headers: TECH, body: { id: "tickets:ticket:1", action: "ack", sig: "zz" } });
  assert.equal(bad.status, 400);
  const noSecret = await call("POST", "/api/console/attention/state", { headers: AUTH, body: { id: "tickets:ticket:1", action: "unack" } });
  assert.equal(noSecret.status, 401);
});

// --- Posteingang --------------------------------------------------------------------------------
test("POST /api/internal/inbox: nur settings, Form wird geprüft, Dubletten sind ein No-Op", async () => {
  const body = { app: "tickets", event: "tickets.assigned", label: "Ticket mir zugewiesen", title: "[T-2] Ihnen zugewiesen", text: "Drucker druckt nicht", url: "https://tickets.beispiel.test/#/tickets/2", users: ["t.technik", "a.schmidt"], dedupeKey: "tickets.assigned:2:t" };
  const foreign = await call("POST", "/api/internal/inbox", { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers") }, body });
  assert.equal(foreign.status, 403, "eine App schreibt nicht an settings vorbei");
  const noSecret = await call("POST", "/api/internal/inbox", { headers: { "X-Origin-App": "settings" }, body });
  assert.equal(noSecret.status, 401);
  for (const bad of [{ ...body, app: "gibtsnicht" }, { ...body, users: [] }, { ...body, url: "javascript:alert(1)" }, { ...body, title: "" }, { ...body, users: ["mit leerzeichen"] }]) {
    const r = await call("POST", "/api/internal/inbox", { headers: SETTINGS_ORIGIN, body: bad });
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
  }
  const ok = await call("POST", "/api/internal/inbox", { headers: SETTINGS_ORIGIN, body });
  assert.deepEqual(ok.data, { inserted: 2, ignored: 0 });
  const again = await call("POST", "/api/internal/inbox", { headers: SETTINGS_ORIGIN, body });
  assert.deepEqual(again.data, { inserted: 0, ignored: 2 });
  const doku = await call("POST", "/api/internal/inbox", { headers: SETTINGS_ORIGIN, body: { app: "doku", event: "doku.rmm_alert", title: "RMM-Alarm SRV-01", users: ["t.technik"] } });
  assert.equal(doku.data.inserted, 1);
});

test("GET /api/console/inbox: nur eigene Meldungen aus sichtbaren Modulen; gelesen markieren", async () => {
  const r = await call("GET", "/api/console/inbox", { headers: TECH });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items.map((i) => i.app), ["tickets"], "doku ist für diesen Nutzer nicht sichtbar");
  assert.equal(r.data.unread, 1);
  assert.equal(r.data.items[0].read, false);
  assert.equal(r.data.items[0].text, "Drucker druckt nicht");
  const admin = await call("GET", "/api/console/inbox", { headers: CONSOLE });
  assert.deepEqual(admin.data.items.map((i) => i.app), ["tickets"], "a.schmidt bekam nur die Zuweisung");

  const bell = await call("GET", "/api/console/bell", { headers: TECH });
  assert.equal(bell.data.unread, 1);

  // Fremde Zeile lässt sich nicht als gelesen markieren.
  const foreignId = admin.data.items[0].id;
  const nope = await call("POST", "/api/console/inbox/read", { headers: TECH, body: { ids: [foreignId] } });
  assert.equal(nope.data.changed, 0);
  const one = await call("POST", "/api/console/inbox/read", { headers: TECH, body: { ids: [r.data.items[0].id] } });
  assert.equal(one.data.changed, 1);
  assert.equal(one.data.unread, 0);
  const bad = await call("POST", "/api/console/inbox/read", { headers: TECH, body: { ids: ["x"] } });
  assert.equal(bad.status, 400);
  const all = await call("POST", "/api/console/inbox/read", { headers: CONSOLE, body: { all: true } });
  assert.equal(all.data.unread, 0);
});

test("inbox.list blättert über `before`, Aufbewahrung 90 Tage", () => {
  const db = getDb();
  const users = ["p.blatt"];
  for (let i = 0; i < 5; i++) inbox.push(db, { app: "tickets", event: "tickets.watch_update", label: null, title: `M${i}`, body: null, url: null, users, dedupe: null });
  const first = inbox.list(db, "p.blatt", { apps: ["tickets"], limit: 3 });
  assert.deepEqual(first.items.map((i) => i.title), ["M4", "M3", "M2"]);
  assert.equal(first.hasMore, true);
  const second = inbox.list(db, "p.blatt", { apps: ["tickets"], limit: 3, before: first.items[2].id });
  assert.deepEqual(second.items.map((i) => i.title), ["M1", "M0"]);
  assert.equal(second.hasMore, false);
  assert.deepEqual(inbox.list(db, "p.blatt", { apps: [] }).items, [], "ohne sichtbare Module nichts");
  db.prepare("UPDATE inbox_items SET created_at = ? WHERE username = 'p.blatt' AND title = 'M0'").run(Date.now() - 91 * 24 * HOUR);
  assert.equal(inbox.purgeInbox(db).purged, 1);
});

test("purgeAttentionState: alte Quittungen und abgelaufene Zurückstellungen gehen, frische bleiben", () => {
  const db = getDb();
  const t = Date.now();
  const ins = db.prepare("INSERT INTO attention_state (username, item_id, acked_at, acked_sig, snoozed_until, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  ins.run("z", "a:alt", t - ACK_RETENTION_MS - 1, "0000000000000000", null, t);
  ins.run("z", "a:frisch", t - 1000, "0000000000000000", null, t);
  ins.run("z", "a:abgelaufen", null, null, t - 1, t);
  ins.run("z", "a:laeuft", null, null, t + HOUR, t);
  assert.equal(purgeAttentionState(db, { now: t }).purged, 2);
  assert.deepEqual(db.prepare("SELECT item_id FROM attention_state WHERE username = 'z' ORDER BY item_id").all().map((r) => r.item_id), ["a:frisch", "a:laeuft"]);
});

test("Migration 11 legt inbox_items und attention_state an", () => {
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 11").get());
  for (const t of ["inbox_items", "attention_state"]) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
});

test("Bremse: /bell hat ein eigenes Kontingent — ein ausgeschöpftes Panel sperrt den Zähler nicht", async () => {
  const H = { ...TECH, "X-Authentik-Username": "r.rate" };
  let last = null;
  for (let i = 0; i < 61; i++) last = await call("GET", "/api/console/inbox", { headers: H });
  assert.equal(last.status, 429, "Panel-Kontingent (60/min) ist erschöpft");
  const bell = await call("GET", "/api/console/bell", { headers: H });
  assert.equal(bell.status, 200);
});

test("Bremse: /bell verträgt normales Klicken (120 Abfragen je Minute) ohne 429", async () => {
  const H = { ...TECH, "X-Authentik-Username": "r.bellflut" };
  for (let i = 0; i < 120; i++) {
    const r = await call("GET", "/api/console/bell", { headers: H });
    assert.equal(r.status, 200, `Abfrage ${i + 1}`);
  }
});
