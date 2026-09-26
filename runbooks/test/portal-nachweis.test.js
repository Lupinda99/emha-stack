// Wartungsnachweise im Kundenportal (Tiefe-Runde portal-inhalte, Audit A5 R10). Kunde A sieht nie
// Durchläufe von Kunde B; nicht freigegebene, nicht erledigte oder wieder geöffnete Durchläufe
// bleiben unsichtbar -- auch per Direkt-Kennung und PDF-URL. Keine Notizen, Links oder Namen.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-portal-"));
process.env.INTERNAL_SECRET = "test";
process.env.PORTAL_API_SECRET = "portal-api-secret";
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("../lib/portal-context");

let server;
let base;
const STAFF = { "X-Internal-Auth": "test", "X-Authentik-Username": "mmustermann", "X-Authentik-Name": "Max Mustermann", "X-Authentik-Groups": "admins|tool-runbooks" };
function portal(customerCentralId, { scope = "all", secret = "portal-context-secret", auth = "portal-api-secret" } = {}) {
  return { "X-Internal-Auth": auth, "X-Portal-Context": portalContext.sign({ contactCentralId: `k-${customerCentralId}`, customerCentralId, scope }, secret) };
}
async function call(method, p, { body, headers = STAFF } = {}) {
  const res = await fetch(base + p, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = null; }
  return { status: res.status, data, buf, headers: res.headers };
}

let runA;
let runB;
let runOpen;

async function completedRun(templateId, customerId, subject) {
  const r = await call("POST", "/api/runs", { body: { templateId, customerId, subject } });
  let run = r.data;
  for (const s of run.steps) {
    run = (await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { body: { done: true, note: "INTERNE NOTIZ", proofUrl: "https://intern.example/beleg" } })).data;
  }
  assert.equal(run.status, "erledigt");
  return run;
}

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // Kunden direkt wie in api.test.js (ohne Kundenstamm), mit zentraler Kennung.
  const ins = getDb().prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)");
  const custA = Number(ins.run("Alpha GmbH", Date.now(), "cust-a").lastInsertRowid);
  const custB = Number(ins.run("Beta GmbH", Date.now(), "cust-b").lastInsertRowid);
  const tpl = (await call("POST", "/api/templates", { body: { name: "Monatswartung", steps: [{ title: "Updates einspielen" }, { title: "Sicherung prüfen" }] } })).data.id;
  runA = await completedRun(tpl, custA, "Server Alpha");
  runB = await completedRun(tpl, custB, "Server Beta");
  runOpen = (await call("POST", "/api/runs", { body: { templateId: tpl, customerId: custA, subject: "offen" } })).data;
});
after(() => server.close());

test("Vorgabe aus: nichts im Portal", async () => {
  assert.equal(runA.portalVisible, false);
  const r = await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a") });
  assert.deepEqual(r.data, { nachweise: [] });
});

test("offener Durchlauf lässt sich nicht freigeben (409)", async () => {
  const r = await call("PATCH", `/api/runs/${runOpen.id}/portal`, { body: { visible: true } });
  assert.equal(r.status, 409);
  assert.equal((await call("PATCH", `/api/runs/${runA.id}/portal`, { body: { visible: "ja" } })).status, 400);
});

test("freigegeben: Kunde A sieht seinen Nachweis ohne Notizen/Links/Namen, nie den von B", async () => {
  const on = await call("PATCH", `/api/runs/${runA.id}/portal`, { body: { visible: true } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal(on.data.portalVisible, true);
  await call("PATCH", `/api/runs/${runB.id}/portal`, { body: { visible: true } });

  const list = await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a") });
  assert.equal(list.data.nachweise.length, 1);
  const item = list.data.nachweise[0];
  assert.deepEqual(Object.keys(item).sort(), ["completedAt", "deviceName", "ref", "templateName", "title"]);
  const refA = item.ref;
  assert.ok(!/^\d+$/.test(refA), "opake Kennung statt fortlaufender Id");

  const detail = await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}`, { headers: portal("cust-a") });
  assert.equal(detail.status, 200);
  const text = JSON.stringify(detail.data);
  assert.ok(!text.includes("INTERNE NOTIZ"));
  assert.ok(!text.includes("intern.example"));
  assert.ok(!text.includes("Max Mustermann"));
  assert.deepEqual(detail.data.steps.map((s) => s.status), ["erledigt", "erledigt"]);
  assert.deepEqual(Object.keys(detail.data.steps[0]).sort(), ["doneAt", "position", "status", "statusWord", "title"]);

  const pdf = await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}/nachweis.pdf`, { headers: portal("cust-a") });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");

  // Kunde B: eigene Liste, As Kennung → 404 (Detail und PDF).
  const listB = await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-b") });
  assert.equal(listB.data.nachweise.length, 1);
  assert.notEqual(listB.data.nachweise[0].ref, refA);
  assert.equal((await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}`, { headers: portal("cust-b") })).status, 404);
  assert.equal((await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}/nachweis.pdf`, { headers: portal("cust-b") })).status, 404);
});

test("Zugang „eigene Vorgänge“, falsches Geheimnis, manipulierter Kontext: nichts", async () => {
  const refA = (await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a") })).data.nachweise[0].ref;
  assert.deepEqual((await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a", { scope: "own" }) })).data, { nachweise: [] });
  assert.equal((await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}`, { headers: portal("cust-a", { scope: "own" }) })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a", { auth: "test" }) })).status, 404, "App-Geheimnis öffnet den Portalweg nicht");
  assert.deepEqual((await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a", { secret: "falsch" }) })).data, { nachweise: [] });
  // Direkt über die interne Id statt der Kennung: 404.
  assert.equal((await call("GET", `/api/internal/portal/wartung/${runA.id}`, { headers: portal("cust-a") })).status, 404);
});

test("wieder geöffnet oder Kunde inaktiv: unsichtbar; Schalter aus: sofort weg", async () => {
  const refA = (await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a") })).data.nachweise[0].ref;
  getDb().prepare("UPDATE runs SET status = 'in_arbeit' WHERE id = ?").run(runA.id);
  assert.equal((await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}`, { headers: portal("cust-a") })).status, 404);
  getDb().prepare("UPDATE runs SET status = 'erledigt' WHERE id = ?").run(runA.id);
  getDb().prepare("UPDATE customers SET active = 0 WHERE central_id = 'cust-a'").run();
  assert.deepEqual((await call("GET", "/api/internal/portal/wartung", { headers: portal("cust-a") })).data, { nachweise: [] });
  getDb().prepare("UPDATE customers SET active = 1 WHERE central_id = 'cust-a'").run();
  const off = await call("PATCH", `/api/runs/${runA.id}/portal`, { body: { visible: false } });
  assert.equal(off.data.portalVisible, false);
  assert.equal((await call("GET", `/api/internal/portal/wartung/${encodeURIComponent(refA)}/nachweis.pdf`, { headers: portal("cust-a") })).status, 404);
  const events = await call("GET", `/api/runs/${runA.id}/events`);
  assert.ok(events.data.events.some((e) => e.action === "run_portal"));
});
