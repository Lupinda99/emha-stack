// Oberflächen-API des zentralen Protokolls (P12): nur Admins, Filter, Prüfung, CSV, Abholen.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-auditcentral-");
require("@emha/stack-core/service-auth-testkit").off("settings", "portal"); // früher: PORTAL_AUDIT_SECRET nicht gesetzt → Portal nicht angebunden
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const L = require("@emha/stack-core/audit-export");
const { createCollector } = require("../lib/audit-collector");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});
const usersDirectory = { async listUsers() { return [{ username: "a.schmidt", email: "a.schmidt@example.test" }]; } };
const T0 = Date.parse("2026-09-20T09:00:00Z");
const rows = [
  L.normalizeEntry({ sourceId: "audit_log:1", ts: T0, actorRaw: "a.schmidt@example.test", customerCentralId: "kunde-a", entityType: "device", entityId: "7", action: "update", detail: { name: "Drucker Empfang" } }, { app: "doku" }),
  L.normalizeEntry({ sourceId: "audit_log:2", ts: T0 + 1000, actorRaw: "techniker@example.test", customerCentralId: "kunde-b", entityType: "credential", action: "secret-revealed", detail: { name: "Router" } }, { app: "doku" }),
];
const fakeFetch = async (url) => {
  const since = new URL(url).searchParams.get("since");
  const body = since ? { app: "doku", entries: [], cursor: since, hasMore: false } : { app: "doku", entries: rows, cursor: L.encodeCursor({ audit_log: 2 }), hasMore: false };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
const customersClient = { list: async () => ({ status: 200, data: { customers: [{ id: "kunde-a", name: "Musterbau GmbH" }] } }) };

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const collector = createCollector({
    db: getDb(), env: require("@emha/stack-core/service-auth-testkit").envFor("settings", { SERVICE_OFF: "portal" }), usersDirectory, fetch: fakeFetch,
    sources: [{ app: "doku", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }, { app: "portal", secretEnv: "PORTAL_AUDIT_SECRET" }],
  });
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() }, auditCollector: collector, customersClient });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("Nur Administratoren: alle Routen des zentralen Protokolls", async () => {
  for (const [m, url] of [["GET", "/api/audit/central"], ["GET", "/api/audit/central/meta"], ["GET", "/api/audit/central/export.csv"], ["POST", "/api/audit/verify"], ["POST", "/api/audit/central/collect"]]) {
    const r = await call(m, url, { headers: H.USER });
    assert.equal(r.status, 403, `${m} ${url}`);
  }
});

test("Abholen, Liste mit Filtern und Normalisierung, Stand je App", async () => {
  const c = await call("POST", "/api/audit/central/collect");
  assert.equal(c.status, 200);
  assert.equal(c.data.result.doku.imported, 2);
  const all = await call("GET", "/api/audit/central");
  assert.equal(all.status, 200);
  assert.equal(all.data.total, 2);
  assert.equal(all.data.entries[0].action, "secret-revealed");
  const mine = await call("GET", "/api/audit/central?actor=a.schmidt");
  assert.equal(mine.data.entries.length, 1);
  assert.equal(mine.data.entries[0].actorUsername, "a.schmidt");
  assert.equal((await call("GET", "/api/audit/central?customer=kunde-b")).data.entries.length, 1);
  assert.equal((await call("GET", "/api/audit/central?q=drucker")).data.entries.length, 1);
  const bad = await call("GET", "/api/audit/central?from=morgen");
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.from);
});

test("Meta: Quellen mit Stand, Aufbewahrung (Vorgabe an seit H1), Kundennamen", async () => {
  const m = await call("GET", "/api/audit/central/meta");
  assert.equal(m.status, 200);
  const portal = m.data.sources.find((s) => s.app === "portal");
  assert.equal(portal.configured, false);
  // Paket H1: Löschen älterer Einträge ist ab Werk an (nur mit Tagesanker), solange niemand es ausschaltet.
  assert.deepEqual(m.data.retention, { days: 730, deleteEnabled: true });
  assert.deepEqual(m.data.customers.find((c) => c.id === "kunde-a"), { id: "kunde-a", name: "Musterbau GmbH" });
  assert.deepEqual(m.data.customers.find((c) => c.id === "kunde-b"), { id: "kunde-b", name: "" });
  assert.ok(m.data.apps.includes("doku"));
  assert.equal(m.data.fts, true);
});

test("Kette prüfen: Ergebnis, Manipulation erkannt, Prüfung steht im eigenen Protokoll", async () => {
  const ok = await call("POST", "/api/audit/verify");
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.equal(ok.data.rows >= 2, true);
  getDb().prepare("UPDATE audit_central SET action = 'harmlos' WHERE source_id = 'audit_log:2'").run();
  const broken = await call("POST", "/api/audit/verify");
  assert.equal(broken.data.ok, false);
  assert.equal(typeof broken.data.firstBrokenId, "number");
  const own = await call("GET", "/api/audit?action=audit.central");
  assert.ok(own.data.entries.some((e) => e.action === "audit.central.verify" && e.after.ergebnis === "verändert"));
});

test("CSV-Export: Datei, gefiltert, mit Kettenende, Export steht im Protokoll", async () => {
  const res = await fetch(`${base}/api/audit/central/export.csv?app=doku`, { headers: H.ADMIN });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.match(res.headers.get("content-disposition"), /attachment; filename="protokoll-alle-apps-\d{4}-\d{2}-\d{2}\.csv"/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8-BOM für Excel");
  const text = buf.toString("utf8");
  assert.ok(text.includes("# Kettenende"));
  const own = await call("GET", "/api/audit?action=audit.central.export");
  assert.equal(own.data.entries[0].after.zeilen >= 2, true);
});
