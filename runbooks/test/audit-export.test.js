// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert audit_log an settings — hinter
// CUSTOMERS_INTERNAL_SECRET wie /attention, Allowlist nur settings, nur Feldnamen statt Werten.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-auditexport-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const L = require("@emha/stack-core/audit-export");

let server;
let base;
const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "runbooks"); // Dienst-Token (vf-w3b-auth)
async function get(p, headers = SETTINGS) {
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run("Musterbau GmbH", Date.now(), "kunde-zentral-7").lastInsertRowid;
  const ins = db.prepare("INSERT INTO audit_log (run_id, step_id, entity, entity_id, action, reason, before_json, after_json, actor, at, customer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  ins.run(null, null, "step", 4, "step.update", "Kennwort: Sommer2026!", JSON.stringify({ done: false, token: "a" }), JSON.stringify({ done: true, note: "erledigt" }), "a.schmidt", 1000, cust);
  ins.run(null, null, "rule", 9, "rule.delete", null, null, null, "b.keller", 2000, null);
});
after(() => server.close());

test("Geheimnis wie /attention (404), Aufrufer nur settings (403)", async () => {
  assert.equal((await get("/api/internal/audit-export", { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" })).status, 404);
  assert.equal((await get("/api/internal/audit-export", require("@emha/stack-core/service-auth-testkit").headers("tickets", "runbooks"))).status, 404, "fremder Absender scheitert an der Sperre (immer 404)");
});

test("Normalform: Kunde zentral, Feldnamen ohne Werte, Begründung gescrubbt, Cursor", async () => {
  const r = await get("/api/internal/audit-export");
  assert.equal(r.status, 200);
  assert.equal(r.data.entries.length, 2);
  const [a, b] = r.data.entries;
  assert.equal(a.customerCentralId, "kunde-zentral-7");
  assert.equal(a.entityType, "step");
  assert.equal(a.entityId, "4");
  assert.deepEqual(a.detail, { lauf: null, schritt: null, grund: "Kennwort: [entfernt]", felder: ["done", "note"] });
  assert.ok(!JSON.stringify(r.data).includes("erledigt"));
  assert.equal(b.customerCentralId, null);
  assert.deepEqual(L.decodeCursor(r.data.cursor), { audit_log: 2 });
  const again = await get(`/api/internal/audit-export?since=${r.data.cursor}`);
  assert.equal(again.data.entries.length, 0);
});
