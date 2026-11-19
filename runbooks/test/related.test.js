// „Verknüpft" (Paket objektref): GET /api/internal/related — Kunde → laufende und zuletzt erledigte
// Durchläufe, Gerät → Durchläufe mit diesem Gerät. Auth wie attention (CUSTOMERS_INTERNAL_SECRET),
// ohne Aufrufer leer, ungültige Referenz 400.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-related-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
process.env.PUBLIC_BASE_URL = "https://runbooks.example.test";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

const C = "11111111-2222-3333-4444-555555555555";
const ACTOR = require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks", { "X-Console-Actor": "m.muster", "X-Console-Groups": "tool-runbooks" }); // Dienst-Token (vf-w3b-auth)
let server;
let base;
let openRun;
let doneRun;
let deviceRun;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const now = Date.now();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES ('Musterbau GmbH', ?, ?, 1)").run(now, C).lastInsertRowid;
  const ins = db.prepare("INSERT INTO runs (template_version, customer_id, title, subject, assignee, due_at, status, notes, created_by, created_at, completed_at, device_key, device_name) VALUES (1, ?, ?, '', '', ?, ?, '', 'x', ?, ?, ?, ?)");
  openRun = ins.run(cust, "Onboarding PC", now - 86400000, "offen", now, null, "", "").lastInsertRowid;
  doneRun = ins.run(cust, "Quartalswartung", null, "erledigt", now - 5000, now - 1000, "", "").lastInsertRowid;
  deviceRun = ins.run(cust, "Festplatte tauschen", now + 86400000, "in_arbeit", now, null, "g12", "PC-12").lastInsertRowid;
});
after(() => server.close());

async function related(ref, headers = ACTOR, extra = "") {
  const res = await fetch(`${base}/api/internal/related?ref=${encodeURIComponent(ref)}${extra}`, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("related: falsches Secret 404, ungültige Referenz 400, ohne Aufrufer leer", async () => {
  assert.equal((await related(`emha:customers:customer:${C}`, { "X-Internal-Auth": "test" })).status, 404);
  assert.equal((await related("emha:runbooks:run:x")).status, 400);
  const anon = await related(`emha:customers:customer:${C}`, require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks"));
  assert.deepEqual(anon.data, { groups: [] });
});

test("related: Kunde → laufende Durchläufe (Zahl), zuletzt erledigte als Einträge, Zustand als Wort", async () => {
  const r = await related(`emha:customers:customer:${C}`);
  assert.equal(r.status, 200);
  const g = r.data.groups.find((x) => x.key === "runs");
  assert.equal(g.count, 2);
  assert.equal(g.summary, "2 laufende Durchläufe");
  const byRef = Object.fromEntries(g.items.map((i) => [i.ref, i]));
  assert.equal(byRef[`emha:runbooks:run:${openRun}`].state, "überfällig");
  assert.equal(byRef[`emha:runbooks:run:${openRun}`].tone, "warn");
  assert.equal(byRef[`emha:runbooks:run:${deviceRun}`].state, "in Arbeit");
  assert.equal(byRef[`emha:runbooks:run:${doneRun}`].state, "erledigt");
  assert.equal(byRef[`emha:runbooks:run:${doneRun}`].tone, "ok");
  assert.equal(byRef[`emha:runbooks:run:${openRun}`].url, `https://runbooks.example.test/#/runs/${openRun}?customer=${C}`);
  assert.equal(g.moreUrl, `https://runbooks.example.test/#/runs?customer=${C}`);
});

test("related: Gerät → nur Durchläufe mit diesem Gerät; ohne Kunden nichts (Schlüssel je Kunde nicht eindeutig)", async () => {
  const r = await related("emha:doku:device:g12", ACTOR, `&customer=${C}`);
  const g = r.data.groups.find((x) => x.key === "runs");
  assert.deepEqual(g.items.map((i) => i.ref), [`emha:runbooks:run:${deviceRun}`]);
  assert.deepEqual((await related("emha:doku:device:g12")).data, { groups: [] });
  assert.deepEqual((await related("emha:doku:device:g13", ACTOR, `&customer=${C}`)).data, { groups: [] });
});

test("related: unbekannter Kunde und fremde Typen liefern nichts", async () => {
  assert.deepEqual((await related("emha:customers:customer:99999999-2222-3333-4444-555555555555")).data, { groups: [] });
  assert.deepEqual((await related("emha:tickets:ticket:1")).data, { groups: [] });
});
