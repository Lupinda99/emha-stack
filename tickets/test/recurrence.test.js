// Paket D2 wiederkehrend (2026-10-01): Erkennung wiederkehrender Störungen (lib/recurrence.js) —
// Normalisierung und Ähnlichkeit, beide Arten mit ihren Zeitfenstern, Idempotenz, Ignorieren,
// Eltern/Kind-Regeln, Attention-Eintrag und Migration 53.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“

const { openDb, migrate, UNASSIGNED_CUSTOMER } = require("../lib/db");
const VIS = require("../lib/visibility");
const R = require("../lib/recurrence");

const DAY = 86400000;
const NOW = Date.UTC(2026, 9, 1, 10, 0, 0); // 2026-10-01, ISO-Woche 40

function freshDb() {
  const db = openDb(":memory:");
  migrate(db);
  return db;
}
let number = 5000;
function customer(db, name, centralId = null) {
  return db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run(name, NOW, centralId).lastInsertRowid;
}
function ticket(db, customerId, title, { daysAgo = 1, category = "Störung", status = "offen", source = "intern", parentId = null, deviceKey = null } = {}) {
  const at = NOW - daysAgo * DAY;
  const device = deviceKey ? JSON.stringify({ app: "doku", deviceId: deviceKey.slice(1), key: deviceKey, name: "PC-01", customerCentralId: "c-1" }) : null;
  return db
    .prepare("INSERT INTO tickets (number, customer_id, title, status, category, source, parent_id, device_ref_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(++number, customerId, title, status, category, source, parentId, device, at, at).lastInsertRowid;
}
function alertRow(db, ticketId, source, externalId, daysAgo, { title = "Dienst Spooler gestoppt", fireCount = 1, active = 1 } = {}) {
  const at = NOW - daysAgo * DAY;
  db.prepare(
    `INSERT INTO ticket_alerts (ticket_id, source, external_id, grouped, severity, title, state, fire_count, first_at, last_at, active)
     VALUES (?, ?, ?, 0, 'warning', ?, 'firing', ?, ?, ?, ?)`
  ).run(ticketId, source, externalId, title, fireCount, at, at, active);
}
function refire(db, ticketId, source, externalId, daysAgo) {
  db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'alarm_erneut', ?, ?)")
    .run(ticketId, JSON.stringify({ quelle: source, alarm: externalId, anzahl: 2 }), NOW - daysAgo * DAY);
}

// --- Normalisierung und Ähnlichkeit ---------------------------------------------------------------

test("normalizeTitle: Kleinbuchstaben, Ticketnummern, Zahlen, Satzzeichen und Antwortpräfixe weg", () => {
  assert.equal(R.normalizeTitle("AW: [T-1043] Drucker 3 im Büro druckt NICHT!!"), "drucker im büro druckt nicht");
  assert.equal(R.normalizeTitle("Ticket 12: Outlook #4711 startet nicht"), "outlook startet nicht");
  assert.equal(R.normalizeTitle("WG: Re: VPN-Verbindung bricht ab (2x)"), "vpn verbindung bricht ab x");
  assert.equal(R.normalizeTitle(""), "");
  assert.equal(R.normalizeTitle(null), "");
});

test("similarity: ähnliche Titel ≥ 0,6 (Wortmenge oder Trigramme)", () => {
  assert.equal(R.similarity("Outlook startet nicht (T-1043)", "Outlook startet nicht"), 1);
  assert.ok(R.similarity("Drucker im Büro druckt nicht", "Drucker Büro druckt nicht mehr") >= R.SIMILARITY_MIN);
  assert.ok(R.similarity("VPN-Verbindung bricht ab", "VPN Verbindung bricht ständig ab") >= R.SIMILARITY_MIN);
  // Beugung: die Wortmenge allein läge bei 0,5, die Trigramme tragen.
  assert.ok(R.similarity("Drucker druckt nicht", "Drucker druckte nicht") >= R.SIMILARITY_MIN);
});

test("similarity: verschiedene Anliegen bleiben unter 0,6", () => {
  assert.ok(R.similarity("Drucker druckt nicht", "Scanner scannt nicht") < R.SIMILARITY_MIN);
  assert.ok(R.similarity("Outlook startet nicht", "Outlook-Signatur ändern") < R.SIMILARITY_MIN);
  assert.ok(R.similarity("Neuer Benutzer anlegen", "Drucker druckt nicht") < R.SIMILARITY_MIN);
  assert.equal(R.similarity("", "Drucker"), 0);
  assert.equal(R.similarity("12345", "T-12345"), 0, "nur Zahlen ergeben keinen Titel");
});

// --- Service Desk: Anfrage wiederholt -------------------------------------------------------------

test("Anfrage wiederholt: gleicher Kunde, gleiche Kategorie, ähnlicher Titel ≥ 3 in 60 Tagen", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH");
  const ids = [
    ticket(db, c, "Drucker im Büro druckt nicht", { daysAgo: 40 }),
    ticket(db, c, "Drucker Büro druckt nicht mehr", { daysAgo: 20 }),
    ticket(db, c, "Neuer Benutzer anlegen", { daysAgo: 15 }),
    ticket(db, c, "AW: Drucker im Büro druckt nicht", { daysAgo: 2 }),
  ];
  const found = R.detectDeskPatterns(db, { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "anfrage");
  assert.equal(found[0].customerId, c);
  assert.equal(found[0].category, "Störung");
  assert.equal(found[0].count, 3);
  assert.deepEqual(found[0].ticketIds, [ids[0], ids[1], ids[3]]);
  assert.equal(found[0].windowDays, R.DESK_WINDOW_DAYS);
});

test("Anfrage wiederholt: Zeitfenster, Kategorie, Kunde, Alarm- und Problem-Tickets zählen nicht", () => {
  const db = freshDb();
  const a = customer(db, "Musterbau GmbH");
  const b = customer(db, "Kanzlei Muster");
  ticket(db, a, "Outlook startet nicht", { daysAgo: 70 }); // außerhalb von 60 Tagen
  ticket(db, a, "Outlook startet nicht", { daysAgo: 10 });
  ticket(db, a, "Outlook startet nicht", { daysAgo: 5, category: "Anfrage" }); // andere Kategorie
  ticket(db, b, "Outlook startet nicht", { daysAgo: 4 }); // anderer Kunde
  ticket(db, a, "Outlook startet nicht", { daysAgo: 3, source: "monitoring" }); // Alarm-Ticket
  ticket(db, a, "Outlook startet nicht", { daysAgo: 2, category: R.PROBLEM_CATEGORY }); // Problem-Ticket
  ticket(db, a, "Outlook startet nicht", { daysAgo: 1 });
  assert.equal(R.detectDeskPatterns(db, { now: NOW }).length, 0, "nur zwei passende Tickets");
  ticket(db, a, "outlook startet nicht!", { daysAgo: 0.5 });
  const found = R.detectDeskPatterns(db, { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].count, 3);
});

test("Anfrage wiederholt: der Sammelkunde „Unzugeordnet“ und zusammengeführte Dubletten zählen nicht", () => {
  const db = freshDb();
  const u = db.prepare("SELECT id FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER).id;
  for (let i = 0; i < 3; i++) ticket(db, u, "Mail kommt nicht an", { daysAgo: i + 1 });
  const c = customer(db, "Musterbau GmbH");
  const t1 = ticket(db, c, "VPN bricht ab", { daysAgo: 3 });
  const t2 = ticket(db, c, "VPN bricht ab", { daysAgo: 2 });
  const dup = ticket(db, c, "VPN bricht ab", { daysAgo: 1, status: "geschlossen" });
  db.prepare("INSERT INTO ticket_links (a_id, b_id, kind, created_at) VALUES (?, ?, 'duplikat', ?)").run(dup, t2, NOW);
  assert.equal(R.detectDeskPatterns(db, { now: NOW }).length, 0);
  assert.ok(t1);
});

// --- RMM/Monitoring: Alarm wiederholt -------------------------------------------------------------

test("Alarm wiederholt: gleicher Schlüssel ≥ 3 in 30 Tagen (neue Alarmzeilen und „erneut ausgelöst“)", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH", "c-1");
  const key = "check:7:device:12";
  const t1 = ticket(db, c, "Dienst Spooler gestoppt", { daysAgo: 25, source: "monitoring", category: "Alarm", status: "geloest", deviceKey: "g12" });
  alertRow(db, t1, "doku-rmm", key, 25, { active: 0 });
  const t2 = ticket(db, c, "Dienst Spooler gestoppt", { daysAgo: 9, source: "monitoring", category: "Alarm", deviceKey: "g12" });
  alertRow(db, t2, "doku-rmm", key, 9);
  assert.equal(R.detectAlarmPatterns(db, { now: NOW }).length, 0, "zwei Vorkommen reichen nicht");
  refire(db, t2, "doku-rmm", key, 3);
  const found = R.detectAlarmPatterns(db, { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "alarm");
  assert.equal(found[0].key, `doku-rmm|${key}`);
  assert.equal(found[0].count, 3);
  assert.equal(found[0].windowDays, R.ALARM_WINDOW_DAYS);
  assert.equal(found[0].customerId, c);
  assert.equal(found[0].deviceKey, "g12");
  assert.equal(found[0].title, "Dienst Spooler gestoppt");
  assert.deepEqual(found[0].ticketIds, [t1, t2]);
});

test("Alarm wiederholt: älter als 30 Tage, reine Wiederholungen des Senders und Sammeltickets zählen nicht", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH", "c-1");
  const t1 = ticket(db, c, "Festplatte fast voll", { daysAgo: 45, source: "monitoring", category: "Alarm" });
  alertRow(db, t1, "doku-rmm", "check:1:device:1", 45, { active: 0 });
  refire(db, t1, "doku-rmm", "check:1:device:1", 40);
  const t2 = ticket(db, c, "Festplatte fast voll", { daysAgo: 5, source: "monitoring", category: "Alarm" });
  alertRow(db, t2, "doku-rmm", "check:1:device:1", 5, { fireCount: 40 }); // 40× gemeldet, nie erholt
  const storm = ticket(db, c, "Alarmsturm", { daysAgo: 1, source: "monitoring", category: "Alarm" });
  for (let i = 0; i < 3; i++) alertRow(db, storm, "sammel", `kunde:${c}`, 1 + i / 10, { active: i === 2 ? 1 : 0 });
  assert.equal(R.detectAlarmPatterns(db, { now: NOW }).length, 0);
});

test("Alarm wiederholt: derselbe Schlüssel bei zwei Kunden ergibt kein gemeinsames Muster, die Ansicht zeigt nur eigene Vorfälle", () => {
  const db = freshDb();
  const a = customer(db, "Musterbau GmbH", "c-1");
  const b = customer(db, "Fremd AG", "c-2");
  const key = "disk-full";
  const ta1 = ticket(db, a, "Festplatte voll", { daysAgo: 20, source: "monitoring", category: "Alarm", status: "geloest" });
  alertRow(db, ta1, "webhook", key, 20, { active: 0 });
  const ta2 = ticket(db, a, "Festplatte voll", { daysAgo: 10, source: "monitoring", category: "Alarm", status: "geloest" });
  alertRow(db, ta2, "webhook", key, 10, { active: 0 });
  const tb = ticket(db, b, "Festplatte voll bei Fremd", { daysAgo: 2, source: "monitoring", category: "Alarm" });
  alertRow(db, tb, "webhook", key, 2);
  assert.equal(R.detectAlarmPatterns(db, { now: NOW }).length, 0, "2 + 1 Vorkommen bei zwei Kunden sind kein Muster");
  refire(db, ta2, "webhook", key, 5);
  const found = R.detectAlarmPatterns(db, { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].customerId, a);
  assert.deepEqual(found[0].ticketIds, [ta1, ta2]);
  // Altbestand: eine Zeile mit einem fremden Vorfall zeigt ihn nicht an.
  R.runAll(db, { now: NOW });
  const row = db.prepare("SELECT * FROM ticket_recurrences WHERE customer_id = ?").get(a);
  db.prepare("UPDATE ticket_recurrences SET ticket_ids_json = ? WHERE id = ?").run(JSON.stringify([ta1, ta2, tb]), row.id);
  const view = R.viewRecurrence(db, R.getRecurrence(db, row.id));
  assert.deepEqual(view.incidents.map((i) => i.id).sort(), [ta1, ta2].sort());
});

// --- Fortschreiben: idempotent ----------------------------------------------------------------------

test("runAll legt Muster an, ein zweiter Lauf ändert nichts (idempotent)", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH", "c-1");
  for (const d of [30, 20, 10]) ticket(db, c, "Outlook startet nicht", { daysAgo: d });
  const key = "check:7:device:12";
  const t = ticket(db, c, "Dienst Spooler gestoppt", { daysAgo: 9, source: "monitoring", category: "Alarm" });
  alertRow(db, t, "doku-rmm", key, 9);
  refire(db, t, "doku-rmm", key, 6);
  refire(db, t, "doku-rmm", key, 3);
  const created = [];
  const first = R.runAll(db, { now: NOW, onCreated: (row) => created.push(row) });
  assert.equal(first.created, 2);
  assert.equal(created.length, 2);
  assert.deepEqual(created.map((r) => r.kind).sort(), ["alarm", "anfrage"]);
  const before = db.prepare("SELECT * FROM ticket_recurrences ORDER BY id").all();
  const second = R.runAll(db, { now: NOW + 60000, onCreated: (row) => created.push(row) });
  assert.equal(second.created, 0);
  assert.equal(second.changed, 0);
  assert.equal(created.length, 2, "kein zweites Ereignis");
  assert.deepEqual(db.prepare("SELECT * FROM ticket_recurrences ORDER BY id").all(), before);
});

test("Fortschreiben: ein viertes Vorkommen erhöht den Zähler derselben Zeile, die Vorfallliste wächst", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH");
  for (const d of [30, 20, 10]) ticket(db, c, "VPN-Verbindung bricht ab", { daysAgo: d });
  R.runAll(db, { now: NOW });
  const newest = ticket(db, c, "VPN Verbindung bricht ständig ab", { daysAgo: 0 });
  const out = R.checkTicket(db, newest, { now: NOW });
  assert.equal(out.created, 0);
  assert.equal(out.changed, 1);
  const rows = db.prepare("SELECT * FROM ticket_recurrences").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 4);
  assert.ok(JSON.parse(rows[0].ticket_ids_json).includes(newest));
  const marker = R.recurrenceForTicket(db, newest);
  assert.equal(marker.id, rows[0].id);
});

test("checkTicket: ein Alarm-Ticket läuft nicht über die Anfrage-Erkennung", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH");
  const ids = [30, 20, 10].map((d) => ticket(db, c, "Dienst gestoppt", { daysAgo: d, source: "monitoring", category: "Alarm" }));
  assert.deepEqual(R.checkTicket(db, ids[2], { now: NOW }), { created: 0, changed: 0 });
});

// --- Ignorieren ---------------------------------------------------------------------------------------

test("Ignorieren braucht einen Grund; ein ignoriertes Muster bleibt ignoriert und zeigt keinen Marker", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH");
  const ids = [30, 20, 10].map((d) => ticket(db, c, "Outlook startet nicht", { daysAgo: d }));
  R.runAll(db, { now: NOW });
  const rec = R.recurrenceForTicket(db, ids[0]);
  assert.ok(rec);
  assert.match(R.validateDismiss({}).error, /Grund/);
  assert.match(R.validateDismiss({ reason: "  " }).error, /Grund/);
  assert.equal(R.validateDismiss({ reason: "Bekannt, Hardware bestellt" }).value.reason, "Bekannt, Hardware bestellt");
  R.dismiss(db, rec.id, { reason: "Bekannt, Hardware bestellt", actor: "a.schmidt", now: NOW });
  assert.equal(R.recurrenceForTicket(db, ids[0]), null);
  ticket(db, c, "Outlook startet nicht", { daysAgo: 0 });
  R.runAll(db, { now: NOW });
  const row = R.getRecurrence(db, rec.id);
  assert.ok(row.dismissed_at, "neues Vorkommen holt das Muster nicht zurück");
  assert.equal(row.dismiss_reason, "Bekannt, Hardware bestellt");
  assert.equal(row.count, 4);
  assert.equal(R.listRecurrences(db, { scope: SYSTEM }).length, 0);
  assert.equal(R.listRecurrences(db, { scope: SYSTEM, dismissed: true }).length, 1);
  R.restore(db, rec.id, { now: NOW });
  assert.equal(R.listRecurrences(db, { scope: SYSTEM }).length, 1);
});

test("listRecurrences: Filter Kunde und Art", () => {
  const db = freshDb();
  const a = customer(db, "Musterbau GmbH");
  const b = customer(db, "Kanzlei Muster");
  for (const d of [3, 2, 1]) ticket(db, a, "Outlook startet nicht", { daysAgo: d });
  for (const d of [3, 2, 1]) ticket(db, b, "Scanner scannt nicht", { daysAgo: d });
  R.runAll(db, { now: NOW });
  assert.equal(R.listRecurrences(db, { scope: SYSTEM }).length, 2);
  assert.equal(R.listRecurrences(db, { scope: SYSTEM, customerId: a }).length, 1);
  assert.equal(R.listRecurrences(db, { scope: SYSTEM, kind: "alarm" }).length, 0);
  assert.equal(R.listRecurrences(db, { scope: SYSTEM, kind: "anfrage", customerId: b })[0].title, "Scanner scannt nicht");
});

// --- Eltern/Kind ------------------------------------------------------------------------------------

test("checkParent: kein Zyklus, kein Kind als Eltern, kein Eltern als Kind, gleicher Kunde, offen", () => {
  const db = freshDb();
  const a = customer(db, "Musterbau GmbH");
  const b = customer(db, "Kanzlei Muster");
  const get = (id) => db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
  const problem = ticket(db, a, "Problem: Drucker", { category: R.PROBLEM_CATEGORY });
  const child = ticket(db, a, "Drucker druckt nicht", { parentId: problem });
  const loose = ticket(db, a, "Drucker druckt wieder nicht");
  const foreign = ticket(db, b, "Fremder Drucker");
  const solved = ticket(db, a, "Problem: alt", { category: R.PROBLEM_CATEGORY, status: "geloest" });

  assert.equal(R.checkParent(db, get(loose), get(problem)).ok, true);
  assert.equal(R.checkParent(db, get(child), get(problem)).ok, true, "schon eingehängt: kein Fehler");
  assert.match(R.checkParent(db, get(loose), get(loose)).error, /selbst/);
  assert.match(R.checkParent(db, get(foreign), get(problem)).error, /selben Kunden/);
  assert.match(R.checkParent(db, get(loose), get(child)).error, /Einzelfall/, "ein Kind kann kein Eltern sein");
  assert.match(R.checkParent(db, get(problem), get(loose)).error, /Einzelfälle/, "ein Eltern kann kein Kind werden");
  assert.match(R.checkParent(db, get(problem), get(child)).error, /Einzelf/, "Zyklus Eltern → eigenes Kind");
  assert.equal(R.checkParent(db, get(loose), get(solved)).status, 409);
  assert.equal(R.checkParent(db, get(loose), null).status, 404);
  assert.deepEqual(R.childrenOf(db, problem).map((t) => t.id), [child]);
});

// --- Attention ----------------------------------------------------------------------------------------

test("attentionItems: „Wiederkehrende Störung bei <Kunde>“, Schwere info, dedupeKey mit Woche", () => {
  const db = freshDb();
  const c = customer(db, "Musterbau GmbH", "c-1");
  const ids = [10, 5, 1].map((d) => ticket(db, c, "Outlook startet nicht", { daysAgo: d }));
  R.runAll(db, { now: NOW });
  const items = R.attentionItems(db, { scope: SYSTEM, now: NOW, baseUrl: "https://tickets.example.test" });
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.severity, "info");
  assert.equal(it.problem, "Wiederkehrende Störung bei Musterbau GmbH");
  assert.match(it.dedupeKey, /2026-W40$/);
  assert.equal(it.id, it.dedupeKey);
  assert.deepEqual(it.customer, { id: "c-1", name: "Musterbau GmbH" });
  assert.match(it.object.url, /#\/wiederkehrend\?id=\d+&customer=c-1$/);
  assert.deepEqual(it.ticketIds.sort(), ids.sort());
  // Mit Problem-Ticket oder ignoriert: kein Eintrag mehr.
  const rec = R.recurrenceForTicket(db, ids[0]);
  const p = ticket(db, c, "Problem: Outlook", { category: R.PROBLEM_CATEGORY });
  db.prepare("UPDATE ticket_recurrences SET problem_ticket_id = ? WHERE id = ?").run(p, rec.id);
  assert.equal(R.attentionItems(db, { scope: SYSTEM, now: NOW, baseUrl: "" }).length, 0);
});

test("isoWeek: Kalenderwoche nach ISO 8601", () => {
  assert.equal(R.isoWeek(Date.UTC(2026, 9, 1)), "2026-W40");
  assert.equal(R.isoWeek(Date.UTC(2027, 0, 1)), "2026-W53");
  assert.equal(R.isoWeek(Date.UTC(2026, 0, 1)), "2026-W01");
});

// --- Migration 53 ---------------------------------------------------------------------------------------

test("Migration 53: tickets.parent_id, ticket_recurrences, Kundenbezug für Papierkorb/Zusammenführen", () => {
  const db = freshDb();
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 53").get());
  const cols = db.prepare("PRAGMA table_info(tickets)").all().map((c) => c.name);
  assert.ok(cols.includes("parent_id"));
  const rc = db.prepare("PRAGMA table_info(ticket_recurrences)").all().map((c) => c.name);
  for (const name of ["id", "customer_id", "kind", "key", "title", "count", "first_at", "last_at", "ticket_ids_json", "problem_ticket_id", "dismissed_at", "dismiss_reason"]) {
    assert.ok(rc.includes(name), name);
  }
  assert.ok(VIS.CUSTOMER_REFS.some(([t, c]) => t === "ticket_recurrences" && c === "customer_id"));
  // Ein gelöschtes Problem-Ticket nimmt seine Kinder nicht mit.
  const c = customer(db, "Musterbau GmbH");
  const p = ticket(db, c, "Problem", { category: R.PROBLEM_CATEGORY });
  const k = ticket(db, c, "Kind", { parentId: p });
  db.prepare("DELETE FROM tickets WHERE id = ?").run(p);
  assert.equal(db.prepare("SELECT parent_id FROM tickets WHERE id = ?").get(k).parent_id, null);
});
