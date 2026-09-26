// Kundenportal: Notfallkarte und Handbuch (Tiefe-Runde portal-inhalte, Audit A5 E3). Kunde A sieht
// nie etwas von Kunde B; ohne Schalter, ohne Freigabe oder mit Zugang „eigene Vorgänge“ gibt es
// nichts; geliefert wird nur die FREIGEGEBENE Fassung, nie der spätere Entwurf -- auch per PDF-URL.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-portal-"));
process.env.INTERNAL_SECRET = "test";
process.env.PORTAL_API_SECRET = "portal-api-secret";
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("../lib/portal-context");

let server;
let base;
let idA;
let idB;

const STAFF = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": "Tina Tester",
  "X-Authentik-Groups": "admins|tool-emergency",
};
function portal(customerCentralId, { scope = "all", secret = "portal-context-secret", auth = "portal-api-secret" } = {}) {
  return { "X-Internal-Auth": auth, "X-Portal-Context": portalContext.sign({ contactCentralId: `k-${customerCentralId}`, customerCentralId, scope }, secret) };
}

async function call(method, urlPath, { body, headers = STAFF } = {}) {
  const res = await fetch(base + urlPath, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = null; }
  return { status: res.status, data, buf, headers: res.headers };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  idA = (await call("POST", "/api/customers", { body: { name: "Alpha GmbH" } })).data.id;
  idB = (await call("POST", "/api/customers", { body: { name: "Beta GmbH" } })).data.id;
  getDb().prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-a", idA);
  getDb().prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-b", idB);
  await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Systemhaus Bereitschaft", name: "Hotline Alpha", phone: "0800 1111111", is_primary: true } });
  await call("POST", `/api/customers/${idB}/contacts`, { body: { role: "Systemhaus Bereitschaft", name: "Hotline Beta", phone: "0800 2222222", is_primary: true } });
});
after(() => server.close());

test("ohne Portal-Geheimnis 404; CUSTOMERS-/App-Geheimnis öffnet den Portalweg nicht", async () => {
  assert.equal((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a", { auth: "falsch" }) })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a", { auth: "test" }) })).status, 404);
});

test("Vorgabe aus: auch mit Freigabe nichts sichtbar", async () => {
  const rel = await call("POST", `/api/customers/${idA}/releases`, { body: { approvedBy: "GF Alpha" } });
  assert.equal(rel.status, 201);
  const r = await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a") });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: false });
  assert.equal((await call("GET", "/api/internal/portal/notfall/handbuch.pdf", { headers: portal("cust-a") })).status, 404);
});

test("Schalter an ohne Freigabe (Kunde B): nichts sichtbar", async () => {
  const on = await call("PUT", `/api/customers/${idB}/portal`, { body: { visible: true } });
  assert.equal(on.status, 200);
  assert.deepEqual(on.data, { portalVisible: true, released: false });
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-b") })).data, { available: false });
});

test("Schalter an + Freigabe: Kunde A sieht seine freigegebene Fassung, nie die von B", async () => {
  assert.equal((await call("PUT", `/api/customers/${idA}/portal`, { body: { visible: true } })).status, 200);
  const r = await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a") });
  assert.equal(r.data.available, true);
  assert.equal(r.data.versionLabel, "1.0");
  assert.deepEqual(r.data.contacts.map((c) => c.name), ["Hotline Alpha"]);
  assert.deepEqual(Object.keys(r.data.contacts[0]).sort(), ["availability", "name", "phone", "phoneAlt", "primary", "role"]);
  assert.ok(!JSON.stringify(r.data).includes("Beta"));
  const pdf = await call("GET", "/api/internal/portal/notfall/handbuch.pdf", { headers: portal("cust-a") });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
});

test("Entwurf nach der Freigabe bleibt unsichtbar -- das Portal zeigt die festgeschriebene Fassung", async () => {
  await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Neu", name: "Entwurfskontakt", phone: "0731 999" } });
  const r = await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a") });
  assert.deepEqual(r.data.contacts.map((c) => c.name), ["Hotline Alpha"]);
});

test("Zugang „eigene Vorgänge“, fremder/manipulierter Kontext, inaktiver Kunde: nichts", async () => {
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a", { scope: "own" }) })).data, { available: false });
  assert.equal((await call("GET", "/api/internal/portal/notfall/handbuch.pdf", { headers: portal("cust-a", { scope: "own" }) })).status, 404);
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a", { secret: "falsch" }) })).data, { available: false });
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("unbekannt") })).data, { available: false });
  getDb().prepare("UPDATE customers SET active = 0 WHERE id = ?").run(idA);
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a") })).data, { available: false });
  assert.equal((await call("GET", "/api/internal/portal/notfall/handbuch.pdf", { headers: portal("cust-a") })).status, 404);
  getDb().prepare("UPDATE customers SET active = 1 WHERE id = ?").run(idA);
});

test("Schalter aus: sofort weg, auch per PDF-URL; Änderung steht im Protokoll", async () => {
  const off = await call("PUT", `/api/customers/${idA}/portal`, { body: { visible: false } });
  assert.equal(off.data.portalVisible, false);
  assert.deepEqual((await call("GET", "/api/internal/portal/notfall", { headers: portal("cust-a") })).data, { available: false });
  assert.equal((await call("GET", "/api/internal/portal/notfall/handbuch.pdf", { headers: portal("cust-a") })).status, 404);
  const revs = await call("GET", `/api/customers/${idA}/revisions`);
  assert.ok(revs.data.revisions.some((r) => /Kundenportal/.test(r.summary)));
  assert.equal((await call("PUT", `/api/customers/${idA}/portal`, { body: { visible: "ja" } })).status, 400);
});
