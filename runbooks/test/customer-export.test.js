// GET /api/internal/export?customer=<central> (Paket P13 on-offboarding): Durchläufe eines Kunden
// mit Schritten als JSON + CSV für das Export-Paket der Kundenakte. Zwei Kunden: nichts vom anderen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-export-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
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
  const now = Date.now();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)");
  const ca = cust.run("Lauf A GmbH", now, A).lastInsertRowid;
  const cb = cust.run("Lauf B AG", now, B).lastInsertRowid;
  const run = db.prepare("INSERT INTO runs (template_version, customer_id, title, status, notes, created_by, created_at) VALUES (1, ?, ?, ?, ?, 't.lang', ?)");
  const ra = run.run(ca, "Neuer Mitarbeiter A", "erledigt", "Kennwort: Start123! vergeben", now).lastInsertRowid;
  const rb = run.run(cb, "Geheimer Lauf B", "offen", "", now).lastInsertRowid;
  const step = db.prepare("INSERT INTO run_steps (run_id, position, title, done, done_by, values_json) VALUES (?, ?, ?, ?, ?, ?)");
  step.run(ra, 1, "Konto anlegen", 1, "t.lang", JSON.stringify({ benutzer: "m.muster", wlan_passwort: "Fritz7590", erledigt_pin: true }));
  step.run(rb, 1, "Schritt B", 0, null, "{}");
});
after(() => server && server.close());

async function get(p, { secret = "console-secret", caller = "customers" } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "console-secret" ? require("@emha/stack-core/service-auth-testkit").headers(caller, "runbooks") : v ? { "X-Internal-Auth": v } : {});
  const headers = {};
  Object.assign(headers, authOf(secret));
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("Export A: nur Durchläufe von A, Schritte dabei, Kennwort entfernt", async () => {
  const r = await get(`/api/internal/export?customer=${A}`);
  assert.equal(r.status, 200);
  const parsed = KIT.parseEnvelope(r.data, { app: "runbooks", customer: A });
  assert.equal(parsed.error, undefined);
  const files = new Map(parsed.value.files.map((f) => [f.path, f.buffer.toString("utf8")]));
  assert.ok(files.has("laeufe.json") && files.has("laeufe.csv"));
  const runs = JSON.parse(files.get("laeufe.json"));
  assert.deepEqual(runs.map((x) => x.titel), ["Neuer Mitarbeiter A"]);
  assert.deepEqual(runs[0].schritte.map((s) => s.titel), ["Konto anlegen"]);
  const all = [...files.values()].join("\n");
  assert.ok(!all.includes("Geheimer Lauf B") && !all.includes("Schritt B"));
  assert.ok(!all.includes("Start123!"));
  // Formularfeld „WLAN-Passwort": Wert ohne Stichwort davor, fällt über den Feldschlüssel weg.
  assert.ok(!all.includes("Fritz7590"));
  assert.equal(runs[0].schritte[0].werte.benutzer, "m.muster");
  assert.equal(runs[0].schritte[0].werte.wlan_passwort, "[entfernt]");
  assert.equal(runs[0].schritte[0].werte.erledigt_pin, true);
});

test("unbekannter Kunde → found=false; Schutz: Geheimnis, Aufrufer, Kennung", async () => {
  const r = await get("/api/internal/export?customer=cccccccc-3333-4333-8333-cccccccccccc");
  assert.equal(r.status, 200);
  assert.equal(r.data.found, false);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { secret: "test" })).status, 404);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { caller: "tickets" })).status, 404, "fremder Absender: wie ein unbekannter Pfad");
  assert.equal((await get("/api/internal/export?customer=..")).status, 400);
});
