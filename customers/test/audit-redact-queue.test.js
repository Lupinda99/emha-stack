// Paket H1 „Härtung klein“, Punkt 3: Endgültiges Löschen im Kundenstamm → settings schwärzt die Details
// des Kunden im zentralen Protokoll in allen Apps. purgeCustomerRow merkt die Kennung im selben
// Schreibvorgang vor (meta), retry() meldet sie mit Dienst-Token (nie mit einem Geheimnis) und trägt
// erst nach Bestätigung aus. Ohne eigenen Dienstschlüssel wird gar nicht erst gefragt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CUSTOMERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-redact-queue-"));
process.env.INTERNAL_SECRET = "test";

const { getDb, newId } = require("../lib/db");
const Q = require("../lib/audit-redact-queue");
const { purgeCustomerRow } = require("../lib/trash");

const db = getDb();
const quiet = { warn: () => {}, error: () => {}, log: () => {} };
const reset = () => db.prepare("DELETE FROM meta WHERE key = ?").run(Q.KEY);

const saved = {};
before(() => {
  for (const k of ["SERVICE_KEY_CUSTOMERS", "SETTINGS_URL", "CUSTOMERS_INTERNAL_SECRET"]) saved[k] = process.env[k];
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  process.env.SERVICE_KEY_CUSTOMERS = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  process.env.SETTINGS_URL = "http://settings.test:3000";
  require("@emha/stack-core/service-auth-testkit").on("customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
});
after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

test("queue: idempotent, leere Kennung ignoriert", () => {
  reset();
  Q.queue(db, "kunde-a");
  Q.queue(db, "kunde-a");
  Q.queue(db, "");
  Q.queue(db, null);
  assert.deepEqual(Q.pending(db), ["kunde-a"]);
});

test("purgeCustomerRow merkt die Kennung im selben Schreibvorgang vor", () => {
  reset();
  const id = newId();
  const now = Date.now();
  db.prepare("INSERT INTO customers (id, name, name_norm, created_at, updated_at, version, deleted_at) VALUES (?, ?, ?, ?, ?, 1, ?)")
    .run(id, "Weg GmbH", "weg gmbh", now, now, now - 40 * 86400000);
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(id);
  db.transaction(() => purgeCustomerRow(db, row, { actor: "admin", app: "customers", now }))();
  assert.deepEqual(Q.pending(db), [id]);
});

test("retry: meldet an settings mit Dienst-Token (Absender customers), ohne Geheimnis; Erfolg trägt aus", async () => {
  reset();
  Q.queue(db, "kunde-b");
  const seen = [];
  const r = await Q.retry(db, {
    log: quiet,
    fetchImpl: async (url, opts) => { seen.push({ url, opts }); return new Response(JSON.stringify({ redacted: 4, scope: "alle" }), { status: 200 }); },
  });
  assert.deepEqual(r, { sent: 1, failed: 0, lastError: null });
  assert.equal(seen[0].url, "http://settings.test:3000/api/internal/audit/redact");
  assert.equal(seen[0].opts.method, "POST");
  assert.deepEqual(JSON.parse(seen[0].opts.body), { customerCentralId: "kunde-b" });
  assert.ok(seen[0].opts.headers["X-Service-Token"]);
  assert.equal(seen[0].opts.headers["X-Internal-Auth"], undefined);
  assert.deepEqual(Q.pending(db), []);
});

test("retry: settings lehnt ab oder ist weg → bleibt vorgemerkt", async () => {
  reset();
  Q.queue(db, "kunde-c");
  assert.equal((await Q.retry(db, { log: quiet, fetchImpl: async () => new Response("", { status: 503 }) })).lastError, "http-503");
  assert.equal((await Q.retry(db, { log: quiet, fetchImpl: async () => { throw new TypeError("fetch failed"); } })).lastError, "nicht-erreichbar");
  assert.deepEqual(Q.pending(db), ["kunde-c"]);
});

test("retry: ohne eigenen Dienstschlüssel keine Anfrage", async () => {
  reset();
  Q.queue(db, "kunde-d");
  const key = process.env.SERVICE_KEY_CUSTOMERS;
  delete process.env.SERVICE_KEY_CUSTOMERS;
  try {
    let asked = 0;
    const r = await Q.retry(db, { log: quiet, fetchImpl: async () => { asked++; return new Response("{}", { status: 200 }); } });
    assert.deepEqual(r, { sent: 0, failed: 1, lastError: "kein-dienstschluessel" });
    assert.equal(asked, 0);
    assert.deepEqual(Q.pending(db), ["kunde-d"]);
  } finally {
    process.env.SERVICE_KEY_CUSTOMERS = key;
  }
});
