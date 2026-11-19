// GET /api/internal/export?customer=<central> (Paket P13 on-offboarding): Notfallhandbuch EINES
// Kunden als JSON (+ PDF, wenn die Schriften da sind — im Image immer; lokal unter Windows fehlen
// sie, dann steht das PDF begründet unter „skipped"). Zwei Kunden: nichts vom anderen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-export-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const KIT = require("@emha/stack-core/customer-export-kit");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
let server;
let base;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const cust = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)");
  const ca = cust.run("Notfall A GmbH", A, Date.now()).lastInsertRowid;
  const cb = cust.run("Notfall B AG", B, Date.now()).lastInsertRowid;
  db.prepare("INSERT INTO contacts (customer_id, role, name, phone) VALUES (?, 'geschaeftsfuehrung', ?, ?)").run(ca, "Anna Notfall", "+49 30 1111");
  db.prepare("INSERT INTO contacts (customer_id, role, name, phone) VALUES (?, 'geschaeftsfuehrung', ?, ?)").run(cb, "Bernd Geheim", "+49 30 2222");
  db.prepare("INSERT INTO systems (customer_id, name, criticality) VALUES (?, ?, 'hoch')").run(ca, "Server A");
  db.prepare("INSERT INTO systems (customer_id, name, criticality) VALUES (?, ?, 'hoch')").run(cb, "Server B");
});
after(() => server && server.close());

async function get(p, { secret = "console-secret", caller = "customers" } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "console-secret" ? require("@emha/stack-core/service-auth-testkit").headers(caller, "emergency") : v ? { "X-Internal-Auth": v } : {});
  const headers = {};
  Object.assign(headers, authOf(secret));
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("Export A: Notfallhandbuch als JSON (+ PDF oder begründet übersprungen), nichts von B", async () => {
  const r = await get(`/api/internal/export?customer=${A}`);
  assert.equal(r.status, 200);
  const parsed = KIT.parseEnvelope(r.data, { app: "emergency", customer: A });
  assert.equal(parsed.error, undefined);
  const files = new Map(parsed.value.files.map((f) => [f.path, f]));
  const json = JSON.parse(files.get("notfallhandbuch.json").buffer.toString("utf8"));
  assert.equal(json.kunde.name, "Notfall A GmbH");
  assert.deepEqual(json.kontakte.map((c) => c.name), ["Anna Notfall"]);
  assert.deepEqual(json.systeme.map((s) => s.name), ["Server A"]);
  const pdf = files.get("Notfallhandbuch.pdf");
  if (pdf) assert.equal(pdf.buffer.subarray(0, 5).toString(), "%PDF-");
  else assert.ok(r.data.skipped.some((s) => s.path === "Notfallhandbuch.pdf" && s.reason), "PDF fehlt ohne Begründung");
  const all = [...files.values()].map((f) => f.buffer.toString("latin1")).join("\n");
  assert.ok(!all.includes("Bernd Geheim") && !all.includes("Server B"));
});

test("unbekannter Kunde → found=false; Schutz", async () => {
  const r = await get("/api/internal/export?customer=cccccccc-3333-4333-8333-cccccccccccc");
  assert.equal(r.status, 200);
  assert.equal(r.data.found, false);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { secret: "test" })).status, 404);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { caller: "doku" })).status, 404, "fremder Absender: wie ein unbekannter Pfad");
});
