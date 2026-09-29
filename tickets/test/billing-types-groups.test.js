// Runde 2026-09-29: fest hinterlegte Abrechnungsarten mit Unterkategorie (Migration 32) und
// „Gruppen sind Zuständige, keine Tags" (Migration 33 + Sperre in der API).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-groups-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { openDb, migrate, SCHEMA, MIGRATIONS } = require("../lib/db");
const AT = require("../lib/activity-types");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let customerId;
let ticketId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker" } })).data.id;
});
after(() => server.close());

// Datenbank auf dem Stand vor dieser Runde (bis Migration 31) mit Altbestand.
function legacyDb() {
  const db = openDb(":memory:");
  db.exec(SCHEMA);
  const ins = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, 0)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 31)) { m.up(db); ins.run(m.version); }
  return db;
}

test("Migration 32: Liste fest, Altbestand unangetastet, Abrechnungsregeln bestehender Kürzel bleiben", () => {
  const db = legacyDb();
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, created_at, updated_at) VALUES (1, 1001, 90, 'T', 0, 0)").run();
  const entry = db.prepare("INSERT INTO time_entries (ticket_id, customer_id, author, minutes, billable, description, worked_on, created_at, activity_type, location) VALUES (1, 90, 'a', 30, 1, 'x', '2026-01-01', 0, ?, 'vor_ort')");
  entry.run("AZN");
  entry.run("ANF");
  db.prepare("UPDATE activity_types SET factor = 1.5, round_minutes = 15 WHERE code = 'AZ0'").run();
  migrate(db);
  const active = AT.list(db, { activeOnly: true });
  assert.deepEqual(active.map((t) => t.label), [
    "AZ0 – normale Arbeiten", "AZBeratung – Beratungen", "AZGarantie – Garantiefälle", "AZOhneBerechnung – ohne Berechnung",
    "AZTag – ganzer Tag auf einmal", "AZWartungsvertrag – Wartungsverträge", "intern", "MSPintern",
    "MSP Level 1", "MSP Level 2", "MSP Level 3", "RZ – Reisezeit",
  ]);
  // Takt/Faktor, die der Admin an AZ0 gesetzt hatte, bleiben.
  const az0 = AT.get(db, "AZ0");
  assert.equal(az0.factor, 1.5);
  assert.equal(az0.roundMinutes, 15);
  // AZN/ANF nur deaktiviert — die Tätigkeiten behalten ihre Zeitart und Unterkategorie.
  assert.equal(AT.get(db, "AZN").active, false);
  assert.deepEqual(db.prepare("SELECT activity_type, location FROM time_entries ORDER BY id").all(), [
    { activity_type: "AZN", location: "vor_ort" }, { activity_type: "ANF", location: "vor_ort" },
  ]);
  assert.doesNotThrow(() => migrate(db));
});

test("Unterkategorie: vier Werte je Abrechnungsart, Unbekanntes abgelehnt", async () => {
  const ok = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, activityType: "AZB", location: "werkstatt", description: "Beratung Werkstatt" } });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  const t = await call("GET", `/api/tickets/${ticketId}`);
  assert.equal(t.data.timeEntries[0].location, "werkstatt");
  const bad = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, activityType: "AZ0", location: "mond", description: "x" } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Fernwartung, Vor-Ort-Service, Vor-Ort-Service ohne Fahrzeit, Werkstatt-Service/);
  const meta = await call("GET", "/api/meta");
  assert.deepEqual(meta.data.subcategories.map((c) => c.value), ["remote", "vor_ort", "vor_ort_ohne_fahrzeit", "werkstatt"]);
});

test("Migration 33: Gruppen-Tag wird zur Gruppe, nur dort entfällt der Tag", () => {
  const db = legacyDb();
  const now = 0;
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  const werkstatt = db.prepare("SELECT id FROM teams WHERE name = 'Werkstatt'").get().id;
  const adhoc = db.prepare("SELECT id FROM teams WHERE name = 'Ad-hoc'").get().id;
  const tag = db.prepare("INSERT INTO tags (name, color, created_at) VALUES ('werkstatt', 'grau', ?)").run(now).lastInsertRowid;
  const other = db.prepare("INSERT INTO tags (name, color, created_at) VALUES ('Hardware', 'grau', ?)").run(now).lastInsertRowid;
  const mk = db.prepare("INSERT INTO tickets (id, number, customer_id, title, team_id, created_at, updated_at) VALUES (?, ?, 90, 'T', ?, 0, 0)");
  mk.run(1, 1001, null);
  mk.run(2, 1002, adhoc);
  const link = db.prepare("INSERT INTO ticket_tags (ticket_id, tag_id, created_at) VALUES (?, ?, 0)");
  link.run(1, tag); link.run(1, other); link.run(2, tag);
  migrate(db);
  assert.equal(db.prepare("SELECT team_id FROM tickets WHERE id = 1").get().team_id, werkstatt);
  assert.equal(db.prepare("SELECT team_id FROM tickets WHERE id = 2").get().team_id, adhoc);
  assert.deepEqual(db.prepare("SELECT ticket_id, tag_id FROM ticket_tags ORDER BY ticket_id, tag_id").all(), [
    { ticket_id: 1, tag_id: other }, { ticket_id: 2, tag_id: tag },
  ]);
});

test("Gruppen-Tags: markiert, nicht vergebbar, nicht neu anlegbar", async () => {
  const created = await call("POST", "/api/tags", { body: { name: "Werkstatt", color: "grau" } });
  assert.equal(created.status, 400);
  assert.match(created.data.error, /Gruppe/);
  // Altbestand (vor der Sperre angelegt) steht als Gruppe markiert in der Liste.
  const { getDb } = require("../lib/db");
  const legacy = getDb().prepare("INSERT INTO tags (name, color, created_at) VALUES ('Ad-hoc', 'grau', 0)").run().lastInsertRowid;
  const tags = await call("GET", "/api/tags");
  assert.equal(tags.data.tags.find((t) => t.id === legacy).group, true);
  const add = await call("POST", `/api/tickets/${ticketId}/tags`, { body: { tagId: legacy } });
  assert.equal(add.status, 400);
  const bulk = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [ticketId], changes: { addTagId: legacy } } });
  assert.equal(bulk.status, 400);
  assert.match(bulk.data.error, /Gruppe/);
});
