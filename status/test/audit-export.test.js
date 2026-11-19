// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert die Handlungen aus alert_log an
// settings — hinter CUSTOMERS_INTERNAL_SECRET wie /attention, Allowlist nur settings.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-auditexport-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const { actorFrom } = require("../lib/audit-source");
const L = require("@emha/stack-core/audit-export");

const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "status"); // Dienst-Token (vf-w3b-auth)
let server;
let base;
async function get(p, headers = SETTINGS) {
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  const db = getDb();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run("Musterbau GmbH", 1, "kunde-zentral-5").lastInsertRowid;
  const mon = db.prepare("INSERT INTO monitors (kind, name, customer_id, target, created_at, updated_at) VALUES ('http', 'Webseite', ?, 'https://example.test', 1, 1)").run(cust).lastInsertRowid;
  const log = db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, ?, ?, 1, ?)");
  log.run(mon, "down", 1000, null);
  log.run(mon, "ack", 2000, "quittiert von Anna Schmidt (a.schmidt) bis 01.10.2026, 12:00 — Passwort: Geheim1");
  log.run(mon, "unack", 3000, "Quittierung aufgehoben von Ben Keller");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("actorFrom: Username in Klammern, sonst Name", () => {
  assert.equal(actorFrom("Monitor „X“ (#3, http) gelöscht von Anna Schmidt (a.schmidt)"), "a.schmidt");
  assert.equal(actorFrom("eskaliert an Team B von Ben Keller"), "Ben Keller");
  assert.equal(actorFrom("B. Keller (b.keller) ist zuständig (gesetzt von Anna Schmidt)"), "Anna Schmidt");
  assert.equal(actorFrom("Ticket verknüpft: T-12 (Anna Schmidt)"), "Anna Schmidt");
  assert.equal(actorFrom(null), null);
});

test("Geheimnis wie /attention (404), Aufrufer nur settings (403)", async () => {
  assert.equal((await get("/api/internal/audit-export", { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" })).status, 404);
  assert.equal((await get("/api/internal/audit-export", require("@emha/stack-core/service-auth-testkit").headers("lookup", "status"))).status, 404, "fremder Absender scheitert an der Sperre (immer 404)");
});

test("Nur Handlungen, Akteur aus dem Text, Kunde zentral, Geheimnis gescrubbt", async () => {
  const r = await get("/api/internal/audit-export");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.entries.map((e) => e.action), ["alarm.ack", "alarm.unack"]);
  const [ack, unack] = r.data.entries;
  assert.equal(ack.actorRaw, "a.schmidt");
  assert.equal(unack.actorRaw, "Ben Keller");
  assert.equal(ack.customerCentralId, "kunde-zentral-5");
  assert.equal(ack.detail.monitor, "Webseite");
  assert.match(ack.detail.text, /Passwort: \[entfernt\]/);
  assert.deepEqual(L.decodeCursor(r.data.cursor), { alert_log: 3 });
});
