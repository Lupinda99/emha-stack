// Paket H1 „Härtung klein“, Punkt 3: Schwärzen im zentralen Protokoll beim endgültigen Löschen eines
// Kunden und Aufbewahrung „an“ als Vorgabe. Die Hash-Kette bleibt gültig (sie läuft über
// detail_sha256), die Schwärzung gilt auch für später eingesammelte Zeilen, und der interne Endpunkt
// nimmt nur Dienst-Token von doku (eigene Kopie) und dem Kundenstamm (alle Apps) an.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { openDb, kvSet } = require("../lib/db");
const C = require("../lib/audit-central");

const T0 = Date.parse("2026-09-01T08:00:00Z");
const KUNDE = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
const ANDERER = "11111111-2222-4333-8444-555555555555";

const fresh = () => openDb(":memory:");
const entry = (app, n, customer = KUNDE) => ({
  sourceId: `${app}:${n}`, ts: T0 + n * 1000, app, actorRaw: "anna@example.test", customerCentralId: customer,
  entityType: "kunde", entityId: String(n), action: "updated", detail: { text: `Eintrag ${n} Firma Muster, Herr Beispiel` },
});
const rows = (db, where = "1 = 1", ...args) => db.prepare(`SELECT * FROM audit_central WHERE ${where} ORDER BY id`).all(...args);

test("redact mit app: nur die Kopie dieser App wird geschwärzt, die Kette bleibt gültig", async () => {
  const db = fresh();
  C.append(db, "doku", [entry("doku", 1), entry("doku", 2), entry("doku", 3, ANDERER)], { now: T0 });
  C.append(db, "tickets", [entry("tickets", 1)], { now: T0 });
  assert.equal(C.redact(db, { customerCentralId: KUNDE, app: "doku", now: T0, requestedBy: "doku" }), 2);
  assert.deepEqual(rows(db, "detail IS NULL").map((r) => r.source_id), ["doku:1", "doku:2"]);
  assert.ok(rows(db, "source_id = 'tickets:1'")[0].detail, "andere App unberührt");
  assert.ok(rows(db, "source_id = 'doku:3'")[0].detail, "anderer Kunde unberührt");
  const v = await C.verify(db);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.redacted, 2);
});

test("redact ohne app: alle Apps; zweiter Aufruf schwärzt nichts mehr", async () => {
  const db = fresh();
  C.append(db, "doku", [entry("doku", 1)], { now: T0 });
  C.append(db, "customers", [entry("customers", 1)], { now: T0 });
  assert.equal(C.redact(db, { customerCentralId: KUNDE, now: T0, requestedBy: "customers" }), 2);
  assert.equal(C.redact(db, { customerCentralId: KUNDE, now: T0, requestedBy: "customers" }), 0);
  const mark = db.prepare("SELECT * FROM audit_central_redactions").all();
  assert.deepEqual(mark.map((m) => [m.customer_central_id, m.app, m.rows, m.requested_by]), [[KUNDE, "", 2, "customers"]]);
  assert.equal((await C.verify(db)).ok, true);
});

test("Schwärzung gilt auch für später eingesammelte Zeilen (alle Apps bzw. nur die eine App)", async () => {
  const db = fresh();
  C.append(db, "doku", [entry("doku", 1)], { now: T0 });
  C.redact(db, { customerCentralId: KUNDE, app: "doku", now: T0 });
  C.append(db, "doku", [entry("doku", 2)], { now: T0 + 1 });
  C.append(db, "tickets", [entry("tickets", 2)], { now: T0 + 1 });
  const late = rows(db, "source_id = 'doku:2'")[0];
  assert.equal(late.detail, null);
  assert.equal(late.redacted_at, T0 + 1);
  assert.equal(late.detail_sha256, crypto.createHash("sha256").update(JSON.stringify(entry("doku", 2).detail)).digest("hex"), "Fingerabdruck vom Original");
  assert.ok(rows(db, "source_id = 'tickets:2'")[0].detail, "nur doku war geschwärzt");

  C.redact(db, { customerCentralId: KUNDE, now: T0 + 2 });
  C.append(db, "customers", [entry("customers", 3)], { now: T0 + 3 });
  assert.equal(rows(db, "source_id = 'customers:3'")[0].detail, null, "nach „alle Apps“ kommt jede Zeile geschwärzt an");
  const v = await C.verify(db);
  assert.equal(v.ok, true, JSON.stringify(v));
  // Die Volltextsuche findet den geschwärzten Text nicht mehr.
  assert.equal(C.list(db, C.parseFilters({ q: "Beispiel" }).filters).entries.length, 0);
});

test("validateRedact: nur die zentrale Kennung, sonst abgelehnt", () => {
  assert.deepEqual(C.validateRedact({ customerCentralId: KUNDE }), { value: { customerCentralId: KUNDE } });
  for (const b of [null, [], {}, { customerCentralId: "" }, { customerCentralId: 5 }, { customerCentralId: "a b" }, { customerCentralId: "x".repeat(65) },
    { customerCentralId: KUNDE, app: "tickets" }]) {
    assert.ok(C.validateRedact(b).error, JSON.stringify(b));
  }
});

test("Aufbewahrung: Vorgabe an (730 Tage), ausdrücklich aus bleibt aus", () => {
  const db = fresh();
  assert.deepEqual(C.retentionSettings(db), { days: 730, deleteEnabled: true });
  kvSet(db, "audit_central_delete_enabled", false);
  assert.equal(C.retentionSettings(db).deleteEnabled, false);
  kvSet(db, "audit_central_delete_enabled", true);
  assert.equal(C.retentionSettings(db).deleteEnabled, true);
});

// --- POST /api/internal/audit/redact ------------------------------------------------------------------
function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const KEYS = Object.fromEntries(["settings", "doku", "customers", "tickets"].map((a) => [a, pair()]));
const H = require("./helper");
H.setup("settings-redact-");
process.env.SERVICE_KEY_SETTINGS = KEYS.settings.priv;
process.env.SERVICE_PUBKEYS = Object.entries(KEYS).map(([a, k]) => `${a}:${k.pub}`).join(",");
const sa = require("@emha/stack-core/service-auth");
const { createApp } = require("../server");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "settings", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

let server;
let base;
let db;
const call = H.caller(() => base);
before(async () => {
  server = await H.listen(createApp({ directory: H.fakeDirectory(), deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
  db = require("../lib/db").getDb();
});
after(() => server && server.close());

const post = (headers, body = { customerCentralId: KUNDE }) => call("POST", "/api/internal/audit/redact", { headers, body });

test("Route: doku schwärzt nur die doku-Kopie, mit Protokolleintrag „dienst:doku“", async () => {
  C.append(db, "doku", [entry("doku", 11)], { now: T0 });
  C.append(db, "tickets", [entry("tickets", 11)], { now: T0 });
  const r = await post(T("doku"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { redacted: 1, scope: "doku" });
  assert.equal(rows(db, "source_id = 'doku:11'")[0].detail, null);
  assert.ok(rows(db, "source_id = 'tickets:11'")[0].detail);
  const log = db.prepare("SELECT * FROM audit WHERE action = 'audit.central.redact' ORDER BY id DESC").get();
  assert.equal(log.actor, "dienst:doku");
  assert.match(log.after_json, /"bereich":"doku"/);
});

test("Route: der Kundenstamm schwärzt alle Apps", async () => {
  const r = await post(T("customers"));
  assert.equal(r.status, 200);
  assert.equal(r.data.scope, "alle");
  assert.equal(rows(db, "source_id = 'tickets:11'")[0].detail, null);
});

test("Route: andere Dienste, das alte Geheimnis und Aufrufe ohne Nachweis werden abgelehnt", async () => {
  C.append(db, "tickets", [entry("tickets", 12, ANDERER)], { now: T0 });
  assert.equal((await post(T("tickets"), { customerCentralId: ANDERER })).status, 403);
  assert.equal((await post(H.INTERNAL, { customerCentralId: ANDERER })).status, 403);
  assert.equal((await post({}, { customerCentralId: ANDERER })).status, 403);
  assert.ok(rows(db, "source_id = 'tickets:12'")[0].detail, "nichts geschwärzt");
});

test("Route: ungültige Anfrage → 400, nichts geschwärzt", async () => {
  assert.equal((await post(T("doku"), { customerCentralId: "" })).status, 400);
  assert.equal((await post(T("doku"), { customerCentralId: ANDERER, alles: true })).status, 400);
  assert.ok(rows(db, "source_id = 'tickets:12'")[0].detail);
});
