// Schwärzen im zentralen Protokoll nach dem endgültigen Löschen (Paket H1, Punkt 3) ohne Datenbank:
// Kennung vormerken, an settings melden (Dienst-Token, nie das alte Geheimnis), erst nach Erfolg
// austragen, sonst Fehlversuch zählen. Die Tabelle selbst prüft audit-redact-db.test.js.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const R = require("./audit-redact");

const ID = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";

function fakeDb(queued = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT central_id FROM audit_redact_queue/.test(sql)) return { rows: queued.map((id) => ({ central_id: id })) };
      return { rows: [], rowCount: 1 };
    },
  };
}
const quiet = { warn() {} };

const saved = {};
before(() => {
  for (const k of ["SERVICE_KEY_DOKU", "SETTINGS_URL", "SETTINGS_INTERNAL_SECRET"]) saved[k] = process.env[k];
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  process.env.SERVICE_KEY_DOKU = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  process.env.SETTINGS_URL = "http://settings.test:3000";
  require("@emha/stack-core/service-auth-testkit").install("doku");
});
after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

test("queue: nur eine zentrale Kennung, idempotent; ohne Kennung nichts", async () => {
  const db = fakeDb();
  assert.equal(await R.queue(db, ID), true);
  assert.match(db.calls[0].sql, /INSERT INTO audit_redact_queue \(central_id\) VALUES \(\$1\) ON CONFLICT \(central_id\) DO NOTHING/);
  assert.deepEqual(db.calls[0].params, [ID]);
  for (const bad of [null, "", "a b", "x".repeat(70), "../etc"]) assert.equal(await R.queue(db, bad), false, String(bad));
  assert.equal(db.calls.length, 1);
});

test("flush: meldet je Kennung an settings mit Dienst-Token, ohne altes Geheimnis; Erfolg trägt aus", async () => {
  const db = fakeDb([ID]);
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    return new Response(JSON.stringify({ redacted: 3, scope: "doku" }), { status: 200 });
  };
  const r = await R.flush(db, { fetchImpl, log: quiet });
  assert.deepEqual(r, { sent: 1, failed: 0, lastError: null });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "http://settings.test:3000/api/internal/audit/redact");
  assert.equal(seen[0].opts.method, "POST");
  assert.deepEqual(JSON.parse(seen[0].opts.body), { customerCentralId: ID });
  assert.ok(seen[0].opts.headers["X-Service-Token"], "Dienst-Token gesetzt");
  assert.equal(seen[0].opts.headers["X-Internal-Auth"], undefined, "kein breites Geheimnis");
  assert.ok(db.calls.some((c) => /DELETE FROM audit_redact_queue WHERE central_id = \$1/.test(c.sql) && c.params[0] === ID));
});

test("flush: settings lehnt ab oder ist weg → bleibt vorgemerkt, Fehlversuch mit Grund", async () => {
  for (const [fetchImpl, reason] of [
    [async () => new Response("nein", { status: 403 }), "http-403"],
    [async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { name: "TypeError" }); }, "nicht-erreichbar"],
    [async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); }, "zeitueberschreitung"],
  ]) {
    const db = fakeDb([ID]);
    const warnings = [];
    const r = await R.flush(db, { fetchImpl, log: { warn: (m) => warnings.push(m) } });
    assert.equal(r.failed, 1);
    assert.equal(r.lastError, reason);
    assert.ok(!db.calls.some((c) => /DELETE FROM audit_redact_queue/.test(c.sql)), "nicht ausgetragen");
    const upd = db.calls.find((c) => /UPDATE audit_redact_queue SET attempts = attempts \+ 1/.test(c.sql));
    assert.deepEqual(upd.params, [ID, reason]);
    assert.match(warnings[0], /1 Schwärzung\(en\) im zentralen Protokoll noch offen/);
    assert.ok(!warnings[0].includes(ID), "Log ohne Kennung");
  }
});

test("flush: ohne Tabelle (Migration noch nicht da) still nichts", async () => {
  const db = { async query() { throw new Error('relation "audit_redact_queue" does not exist'); } };
  assert.deepEqual(await R.flush(db, { fetchImpl: async () => { throw new Error("nie"); }, log: quiet }), { sent: 0, failed: 0, lastError: null });
});

test("flush: ohne eigenen Dienstschlüssel keine Anfrage, Kennungen bleiben vorgemerkt", async () => {
  const key = process.env.SERVICE_KEY_DOKU;
  delete process.env.SERVICE_KEY_DOKU;
  try {
    const db = fakeDb([ID]);
    let asked = 0;
    const warnings = [];
    const r = await R.flush(db, { fetchImpl: async () => { asked++; return new Response("{}", { status: 200 }); }, log: { warn: (m) => warnings.push(m) } });
    assert.deepEqual(r, { sent: 0, failed: 1, lastError: "kein-dienstschluessel" });
    assert.equal(asked, 0);
    assert.ok(!db.calls.some((c) => /DELETE FROM audit_redact_queue/.test(c.sql)));
    assert.match(warnings[0], /kein Dienstschlüssel \(SERVICE_KEY_DOKU\)/);
  } finally {
    process.env.SERVICE_KEY_DOKU = key;
  }
});
