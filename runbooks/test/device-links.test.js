// Optionales Gerät am Durchlauf + Fan-out für doku's Geräteakte (Ausbau-Runde 2026-09-24
// "Rückverweise", Auftrag Punkt 2): POST /api/runs mit deviceKey/deviceName, GET
// /api/internal/devices/runs (doku fragt das ab), GET /api/customers/:id/devices (Auswahlliste im
// Anlegen-Dialog, proxied zu doku).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-device-links-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
// Zeigt ins Leere: der Geräteproxy scheitert leise, das ist für den entsprechenden Test genau richtig.
process.env.DOKU_URL = "http://127.0.0.1:1";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

function userHeaders({ username = "mmustermann", name = "Max Mustermann", groups = "admins|tool-runbooks" } = {}) {
  const enc = (v) => Buffer.from(v, "utf8").toString("latin1");
  return { "X-Authentik-Username": enc(username), "X-Authentik-Name": enc(name), "X-Authentik-Email": enc("max@example.com"), "X-Authentik-Groups": enc(groups) };
}
let server;
let base;
async function call(method, p, body) {
  const headers = { "content-type": "application/json", "X-Internal-Auth": "test", ...userHeaders() };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function callInternal(method, p, secret = "central-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "central-secret" ? require("@emha/stack-core/service-auth-testkit").headers("doku", "runbooks") : v ? { "X-Internal-Auth": v } : {});
  const headers = authOf(secret);
  const res = await fetch(base + p, { method, headers });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const CENTRAL = "device-links-central-1";
let templateId;
let customerId;

test("Vorbereitung: Vorlage und Kunde mit zentraler Kennung", async () => {
  const tpl = await call("POST", "/api/templates", { name: "Serverwartung", steps: [{ title: "Backup prüfen" }] });
  templateId = tpl.data.id;
  customerId = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)").run("Kunde Gerät GmbH", Date.now(), CENTRAL).lastInsertRowid;
});

test("POST /api/runs: ungültiger deviceKey wird abgelehnt (400), nie stillschweigend verworfen", async () => {
  const r = await call("POST", "/api/runs", { templateId, customerId, deviceKey: "unfug" });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Gerät/);
});

test("POST /api/runs: mit Gerät gespeichert, in der Antwort und beim Laden wieder da", async () => {
  const created = await call("POST", "/api/runs", { templateId, customerId, deviceKey: "g5", deviceName: "Fileserver" });
  assert.equal(created.status, 201);
  assert.equal(created.data.deviceKey, "g5");
  assert.equal(created.data.deviceName, "Fileserver");
  const loaded = await call("GET", `/api/runs/${created.data.id}`);
  assert.equal(loaded.data.deviceKey, "g5");
  assert.equal(loaded.data.deviceName, "Fileserver");
});

test("POST /api/runs: ohne Gerät bleiben deviceKey/deviceName leer", async () => {
  const created = await call("POST", "/api/runs", { templateId, customerId });
  assert.equal(created.data.deviceKey, "");
  assert.equal(created.data.deviceName, "");
});

test("GET /api/internal/devices/runs: falsches/fehlendes Secret ist 404, nie 403", async () => {
  const url = `/api/internal/devices/runs?customer=${CENTRAL}&device=g5`;
  assert.equal((await callInternal("GET", url, "")).status, 404);
  assert.equal((await callInternal("GET", url, "falsch")).status, 404);
});

test("GET /api/internal/devices/runs: fehlende Parameter oder unbekannter Kunde liefern eine leere Liste statt eines Fehlers", async () => {
  assert.deepEqual((await callInternal("GET", `/api/internal/devices/runs?device=g5`)).data, { runs: [] });
  assert.deepEqual((await callInternal("GET", `/api/internal/devices/runs?customer=${CENTRAL}`)).data, { runs: [] });
  assert.deepEqual((await callInternal("GET", `/api/internal/devices/runs?customer=unbekannt&device=g5`)).data, { runs: [] });
});

test("GET /api/internal/devices/runs: findet Durchläufe desselben Kunden UND Geräts, andere Geräte/Kunden bleiben draußen", async () => {
  await call("POST", "/api/runs", { templateId, customerId, deviceKey: "g5", deviceName: "Fileserver", subject: "Für g5" });
  await call("POST", "/api/runs", { templateId, customerId, deviceKey: "g9", deviceName: "Anderes Gerät", subject: "Für g9" });
  const r = await callInternal("GET", `/api/internal/devices/runs?customer=${CENTRAL}&device=g5`);
  assert.equal(r.status, 200);
  assert.ok(r.data.runs.some((x) => x.title === "Serverwartung – Für g5"));
  assert.ok(!r.data.runs.some((x) => x.title === "Serverwartung – Für g9"), "ein anderes Gerät desselben Kunden darf nicht auftauchen");
  const first = r.data.runs[0];
  assert.ok("id" in first && "status" in first && "url" in first && "progress" in first);
});

test("GET /api/customers/:id/devices: unbekannter Kunde ist 404", async () => {
  const r = await call("GET", "/api/customers/999999/devices");
  assert.equal(r.status, 404);
});

test("GET /api/customers/:id/devices: doku nicht erreichbar liefert { available: false } statt eines Absturzes", async () => {
  const r = await call("GET", `/api/customers/${customerId}/devices`);
  assert.equal(r.status, 200);
  assert.equal(r.data.available, false);
});
