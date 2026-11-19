// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert revisions an settings — hinter
// CUSTOMERS_INTERNAL_SECRET wie /attention, Allowlist nur settings, Kontaktzeilen ohne Namen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-auditexport-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const L = require("@emha/stack-core/audit-export");

const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "emergency"); // Dienst-Token (vf-w3b-auth)
let server;
let base;
async function get(p, headers = SETTINGS) {
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run("Musterbau GmbH", 1, "kunde-zentral-3").lastInsertRowid;
  const ins = db.prepare("INSERT INTO revisions (customer_id, actor, summary, created_at, entity, entity_id, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  ins.run(cust, "a.schmidt", "System „Server 192.168.5.20“ geändert", 1000, "system", 2, JSON.stringify({ name: "Server" }), JSON.stringify({ name: "Server", admin_password: "x" }));
  ins.run(cust, "b.keller", "Kontakt „Anna Muster“ angelegt", 2000, "contact", 5, null, JSON.stringify({ name: "Anna Muster", phone: "0151" }));
});
after(() => server && server.close());

test("Geheimnis wie /attention (404), Aufrufer nur settings (403)", async () => {
  assert.equal((await get("/api/internal/audit-export", { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" })).status, 404);
  assert.equal((await get("/api/internal/audit-export", require("@emha/stack-core/service-auth-testkit").headers("doku", "emergency"))).status, 404, "fremder Absender scheitert an der Sperre (immer 404)");
});

test("Normalform: Zusammenfassung mit IP-Präfix, Feldnamen ohne Geheimnisfeld, Kontakt ohne Namen", async () => {
  const r = await get("/api/internal/audit-export");
  assert.equal(r.status, 200);
  const [sys, contact] = r.data.entries;
  assert.equal(sys.customerCentralId, "kunde-zentral-3");
  assert.equal(sys.action, "system.revision");
  assert.deepEqual(sys.detail, { zusammenfassung: "System „Server 192.168.5.0/24“ geändert", felder: ["name"] });
  assert.deepEqual(contact.detail, { felder: ["name", "phone"] });
  assert.ok(!JSON.stringify(r.data).includes("Anna Muster"));
  assert.deepEqual(L.decodeCursor(r.data.cursor), { revisions: 2 });
});
