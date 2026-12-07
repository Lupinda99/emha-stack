// Paket P7 auto-vorgaenge in status: „Ticket bei Störung" als Dreistufe (Kundenvorgabe / immer /
// nie, monitors.ticket_mode, Migration 15) statt an/aus; „Kundenvorgabe" folgt dem Kundenschalter
// „Automatische Vorgänge" aus customers (lib/customer-automation.js), Monitor ohne Kunde nur „immer".
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-auto-vorgaenge-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.TICKETS_URL = "http://tickets.test:3000";
require("@emha/stack-core/service-auth-testkit").on("status", "tickets", "doku");
require("@emha/stack-core/service-auth-testkit").off("status", "settings");
delete process.env.STATUS_SMTP_HOST;

const Database = require("better-sqlite3");
const { getDb, migrate, MIGRATIONS } = require("../lib/db");
const { evaluateMonitor } = require("../lib/scheduler");
const ticketAlerts = require("../lib/ticket-alerts");
const { createApp } = require("../server");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

// Kundenschalter wie aus customers; ohne Eintrag: Ausfall ohne bekannten Wert → Vorgabe an.
const switches = new Map();
const lookups = [];
ticketAlerts.setAutomation({
  async get(centralId) {
    lookups.push(centralId);
    if (!switches.has(centralId)) return { autoTickets: true, autoResolve: true, source: "default" };
    return { autoTickets: switches.get(centralId), autoResolve: true, source: "fresh" };
  },
});
after(() => ticketAlerts.setAutomation(null));

let calls = [];
beforeEach(() => {
  calls = [];
  lookups.length = 0;
  ticketAlerts.setFetch(async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 9, number: 1009, label: "T-1009", url: "https://tickets.example.test/#/tickets/9" } }) };
  });
});

const custOn = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Musterbau Status', 'cent-on', 1, 0)").run().lastInsertRowid;
const custOff = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Kanzlei Status', 'cent-off', 1, 0)").run().lastInsertRowid;
const custDown = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Praxis Status', 'cent-down', 1, 0)").run().lastInsertRowid;
switches.set("cent-on", true);
switches.set("cent-off", false);

let seq = 0;
function insertMonitor({ mode, customerId = null }) {
  seq += 1;
  const now = Date.now();
  const id = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, ticket_mode, created_at, updated_at)
       VALUES ('heartbeat', ?, ?, NULL, ?, 300, 1, 1, 0, 0, ?, ?, ?)`
    )
    .run(`HB ${seq}`, customerId, JSON.stringify({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 60 }), mode, now - 30 * 86400000, now) /* vor Wochen angelegt: ohne Signal gestört */.lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(id);
  return id;
}
function beat(id) {
  db.prepare("INSERT INTO heartbeat_state (monitor_id, last_beat_at) VALUES (?, ?) ON CONFLICT(monitor_id) DO UPDATE SET last_beat_at = excluded.last_beat_at").run(id, Date.now());
}
async function outage(id) {
  await evaluateMonitor(db, { id }, Date.now(), []);
  return calls.filter((c) => c.body.externalId === `monitor:${id}` && c.body.state === "firing").length;
}

// --- Migration 15 -----------------------------------------------------------------------------------
test("Migration 15: an → immer, aus → Kundenvorgabe, alte Spalte weg; Versionsliste aufsteigend", () => {
  const mem = new Database(":memory:");
  migrate(mem);
  const cols = () => mem.prepare("PRAGMA table_info(monitors)").all().map((c) => c.name);
  assert.ok(cols().includes("ticket_mode"));
  assert.ok(!cols().includes("create_ticket"), "create_ticket ist entfernt");
  // Stand vor 15 nachbauen und die Migration erneut laufen lassen.
  mem.exec("ALTER TABLE monitors ADD COLUMN create_ticket INTEGER NOT NULL DEFAULT 0; ALTER TABLE monitors DROP COLUMN ticket_mode;");
  const now = Date.now();
  const ins = mem.prepare("INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, create_ticket, created_at, updated_at) VALUES ('http', ?, 'https://x', '{}', 60, 1, 1, 0, 0, ?, ?, ?)");
  const on = ins.run("an", 1, now, now).lastInsertRowid;
  const off = ins.run("aus", 0, now, now).lastInsertRowid;
  MIGRATIONS.find((m) => m.version === 15).up(mem);
  const mode = (id) => mem.prepare("SELECT ticket_mode FROM monitors WHERE id = ?").get(id).ticket_mode;
  assert.equal(mode(on), "always");
  assert.equal(mode(off), "inherit");
  assert.ok(!cols().includes("create_ticket"));
  assert.throws(() => mem.prepare("UPDATE monitors SET ticket_mode = 'manchmal' WHERE id = ?").run(on), /CHECK/);
  const list = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(list, [...list].sort((a, b) => a - b));
  assert.ok(list.includes(15));
});

// --- Auflösung: 3 Stufen × Kundenschalter an/aus × customers nicht erreichbar ----------------------------
test("immer: Ticket, auch wenn der Kundenschalter aus ist (ohne Abfrage)", async () => {
  assert.equal(await outage(insertMonitor({ mode: "always", customerId: custOff })), 1);
  assert.equal(await outage(insertMonitor({ mode: "always", customerId: custOn })), 1);
  assert.equal(lookups.length, 0, "„immer“ fragt customers nicht");
});

test("nie: kein Ticket, auch wenn der Kundenschalter an ist", async () => {
  assert.equal(await outage(insertMonitor({ mode: "never", customerId: custOn })), 0);
  assert.equal(await outage(insertMonitor({ mode: "never", customerId: custDown })), 0);
});

test("Kundenvorgabe: folgt dem Schalter (an → Ticket, aus → keins), customers nicht erreichbar → Vorgabe an", async () => {
  assert.equal(await outage(insertMonitor({ mode: "inherit", customerId: custOn })), 1);
  assert.equal(await outage(insertMonitor({ mode: "inherit", customerId: custOff })), 0);
  assert.equal(await outage(insertMonitor({ mode: "inherit", customerId: custDown })), 1);
  assert.deepEqual([...new Set(lookups)].sort(), ["cent-down", "cent-off", "cent-on"]);
});

test("Kundenvorgabe ohne Kunde: kein Ticket (ohne Kunde nur „immer“)", async () => {
  assert.equal(await outage(insertMonitor({ mode: "inherit", customerId: null })), 0);
  assert.equal(await outage(insertMonitor({ mode: "always", customerId: null })), 1);
});

test("Erholung: gemeldet, wenn es ein Ticket gibt — auch wenn der Kundenschalter inzwischen aus ist", async () => {
  const id = insertMonitor({ mode: "inherit", customerId: custOn });
  assert.equal(await outage(id), 1);
  switches.set("cent-on", false);
  try {
    beat(id);
    await evaluateMonitor(db, { id }, Date.now(), []);
    assert.equal(calls.filter((c) => c.body.externalId === `monitor:${id}` && c.body.state === "resolved").length, 1);
    // Ohne Ticket und mit Schalter aus: weder Störung noch Erholung.
    const quiet = insertMonitor({ mode: "inherit", customerId: custOn });
    assert.equal(await outage(quiet), 0);
    beat(quiet);
    await evaluateMonitor(db, { id: quiet }, Date.now(), []);
    assert.equal(calls.filter((c) => c.body.externalId === `monitor:${quiet}`).length, 0);
  } finally {
    switches.set("cent-on", true);
  }
});

// --- Routen -----------------------------------------------------------------------------------------
async function withApp(fn) {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh" };
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try { await fn(call); } finally { server.close(); }
}

test("Routen: ticketMode anlegen (Vorgabe Kundenvorgabe), ungültig → 400, Pausieren behält, alter Schalter createTicket", async () => {
  await withApp(async (call) => {
    const body = { kind: "heartbeat", name: "HB Dreistufe", intervalSeconds: 300, config: { heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 } };
    assert.equal((await call("POST", "/api/monitors", { ...body, ticketMode: "manchmal" })).status, 400);
    assert.equal((await call("POST", "/api/monitors", { ...body, createTicket: "ja" })).status, 400);
    const plain = (await call("POST", "/api/monitors", body)).data;
    assert.equal((await call("GET", `/api/monitors/${plain.id}`)).data.ticketMode, "inherit", "neuer Monitor: Kundenvorgabe");
    const created = (await call("POST", "/api/monitors", { ...body, name: "HB nie", ticketMode: "never" })).data;
    let m = (await call("GET", `/api/monitors/${created.id}`)).data;
    assert.equal(m.ticketMode, "never");
    assert.equal(m.createTicket, undefined, "die alte Angabe gibt es in der Antwort nicht mehr");
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, active: false })).status, 200);
    assert.equal((await call("GET", `/api/monitors/${created.id}`)).data.ticketMode, "never", "Pausieren lässt die Stufe");
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, createTicket: true })).status, 200);
    assert.equal((await call("GET", `/api/monitors/${created.id}`)).data.ticketMode, "always", "alter Schalter an → immer");
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, ticketMode: "inherit", createTicket: true })).status, 200);
    assert.equal((await call("GET", `/api/monitors/${created.id}`)).data.ticketMode, "inherit", "ticketMode gewinnt vor dem alten Schalter");
  });
});

test("GET /api/automation: Kundenschalter für die Auswahl „Kundenvorgabe (derzeit an/aus)“", async () => {
  await withApp(async (call) => {
    assert.deepEqual((await call("GET", `/api/automation?customerId=${custOn}`)).data, { customerId: custOn, autoTickets: true, source: "fresh" });
    assert.deepEqual((await call("GET", `/api/automation?customerId=${custOff}`)).data, { customerId: custOff, autoTickets: false, source: "fresh" });
    assert.deepEqual((await call("GET", "/api/automation")).data, { customerId: null, autoTickets: null, source: "none" });
    assert.equal((await call("GET", "/api/automation?customerId=abc")).status, 400);
    assert.equal((await call("GET", "/api/automation?customerId=999999")).status, 404);
  });
});

// --- Oberfläche: Auswahl mit drei Wörtern --------------------------------------------------------------
function uiFunction(name) {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} fehlt in public/app.js`);
  const end = src.indexOf("\n}\n", start);
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const consts = src.match(/const TICKET_MODE_WORDS = \{[^}]*\};/);
  assert.ok(consts, "TICKET_MODE_WORDS fehlt");
  // eslint-disable-next-line no-new-func
  return new Function("escapeHtml", `${consts[0]}\n${src.slice(start, end + 2)}\nreturn ${name};`)(escapeHtml);
}

test("Monitor-Editor: Auswahl Kundenvorgabe/immer/nie, bei Kundenvorgabe „(derzeit an)“ bzw. „(derzeit aus)“", () => {
  const options = uiFunction("ticketModeOptionsHtml");
  const on = options("inherit", true);
  assert.equal((on.match(/<option /g) || []).length, 3);
  assert.match(on, /<option value="inherit" selected>Kundenvorgabe \(derzeit an\)<\/option>/);
  assert.match(on, /<option value="always">immer<\/option>/);
  assert.match(on, /<option value="never">nie<\/option>/);
  assert.match(options("inherit", false), /Kundenvorgabe \(derzeit aus\)/);
  assert.match(options("always", null), /Kundenvorgabe \(ohne Kunde: kein Ticket\)/);
  assert.match(options("always", null), /<option value="always" selected>/);
  assert.match(options("never", undefined), /<option value="inherit">Kundenvorgabe<\/option>/, "Zustand noch unbekannt: ohne Zusatz");
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(src, /<select id="mf-ticket-mode">/);
  assert.match(src, /ticketMode: overlay\.querySelector\("#mf-ticket-mode"\)\.value/);
  assert.doesNotMatch(src, /mf-create-ticket/, "der alte Schalter ist ersetzt");
  const words = uiFunction("ticketModeText");
  assert.equal(words({ ticketMode: "always" }), "bei Störung: immer");
  assert.equal(words({ ticketMode: "never" }), "bei Störung: nie");
  assert.equal(words({ ticketMode: "inherit" }), "bei Störung: Kundenvorgabe");
});
