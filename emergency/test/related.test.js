// „Verknüpft" (Paket objektref): GET /api/internal/related — Kunde → Notfallkarte vorhanden und
// Stand der letzten Freigabe. Auth wie attention (CUSTOMERS_INTERNAL_SECRET, sonst 404), ohne
// Aufrufer leer, ungültige Referenz 400.
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-related-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
process.env.PUBLIC_BASE_URL = "https://emergency.example.test";

const { createApp } = require("../server");
const { relatedGroups } = require("../lib/related");
const db = require("../lib/db").getDb();

const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";
const ACTOR = require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency", { "X-Console-Actor": "m.muster", "X-Console-Groups": "tool-emergency" }); // Dienst-Token (vf-w3b-auth)
let server;
let base;
let idA;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const ins = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)");
  idA = Number(ins.run("Alpha GmbH", A, "K-1", Date.now()).lastInsertRowid);
  const idB = Number(ins.run("Beta GmbH", B, "K-2", Date.now()).lastInsertRowid);
  for (const id of [idA, idB]) db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(id);
  db.prepare(
    `INSERT INTO handbook_releases (customer_id, version_no, version_label, approved_by, approved_on, note, released_by, released_at, content_hash, snapshot_json, snapshot_sha256)
     VALUES (?, 1, '1.0', 'Chefin', '2026-09-30', '', 'tester', ?, 'anders', '{}', 'x')`
  ).run(idA, Date.parse("2026-09-30T10:00:00Z"));
});
after(() => server.close());

async function related(ref, headers = ACTOR) {
  const res = await fetch(`${base}/api/internal/related?ref=${encodeURIComponent(ref)}`, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("related: falsches Secret 404, ungültige Referenz 400, ohne Aufrufer leer", async () => {
  assert.equal((await related(`emha:customers:customer:${A}`, { "X-Internal-Auth": "test" })).status, 404);
  assert.equal((await related("emha:customers:customer:kaputt")).status, 400);
  assert.deepEqual((await related(`emha:customers:customer:${A}`, require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency"))).data, { groups: [] });
});

test("related: freigegebene Notfallkarte mit Stand, Änderung seit der Freigabe als Wort", async () => {
  const r = await related(`emha:customers:customer:${A}`);
  assert.equal(r.status, 200);
  const g = r.data.groups[0];
  assert.equal(g.summary, "Notfallkarte vorhanden");
  assert.equal(g.items[0].state, "Stand 30.09.2026, seitdem geändert");
  assert.equal(g.items[0].tone, "warn");
  assert.equal(g.items[0].url, `https://emergency.example.test/#/kunden?customer=${A}`);
});

test("related: leeres Handbuch ohne Freigabe, unbekannter oder inaktiver Kunde → nichts", async () => {
  const b = await related(`emha:customers:customer:${B}`);
  // Ein frisch angelegtes Handbuch ist (fast) leer; enthält es nichts, gibt es keinen Chip-Teil.
  if (b.data.groups.length) assert.match(b.data.groups[0].summary, /nicht freigegeben/);
  assert.deepEqual((await related("emha:customers:customer:cccccccc-0000-0000-0000-000000000003")).data, { groups: [] });
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(idA);
  try {
    assert.deepEqual((await related(`emha:customers:customer:${A}`)).data, { groups: [] });
  } finally {
    db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(idA);
  }
  assert.deepEqual((await related("emha:doku:device:g1")).data, { groups: [] });
});

test("relatedGroups: aktuelle Freigabe → Stand als Wort und ok; ohne Inhalt nichts", () => {
  const customer = { name: "X", central_id: A };
  const current = relatedGroups({ customer, release: { released: true, current: true, latest: { releasedAt: Date.parse("2026-09-01T10:00:00Z") } }, percent: 80, baseUrl: "https://e.test" });
  assert.equal(current[0].items[0].state, "Stand 01.09.2026");
  assert.equal(current[0].items[0].tone, "ok");
  assert.deepEqual(relatedGroups({ customer, release: { released: false }, percent: 0, baseUrl: "https://e.test" }), []);
  assert.equal(relatedGroups({ customer, release: { released: false }, percent: 40, baseUrl: "https://e.test" })[0].summary, "Notfallhandbuch 40 %, nicht freigegeben");
});
