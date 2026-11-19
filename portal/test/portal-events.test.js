// Ereignisse aus dem Kundenportal (Ereignis-Rückgrat, 2026-10-01): Migration 5 legt die Outbox an,
// portal.login/portal.request landen darin und gehen über den vorhandenen Kundenstamm-Client
// (transport) hinaus — nur Ticketnummer und Kontaktname, keine Adresse, kein Titel.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { openDb, migrate } = require("../lib/db");
const lib = require("@emha/stack-core/stack-events");
const portalEvents = require("../lib/portal-events");

const quiet = { log() {}, warn() {}, error() {} };

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-events-"));
  const db = openDb(path.join(dir, "portal.sqlite"));
  migrate(db);
  return db;
}

test("Migration 5: Outbox-Tabelle event_outbox existiert", () => {
  const db = freshDb();
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_outbox'").get());
  assert.ok(db.prepare("SELECT version FROM schema_version WHERE version = 5").get());
});

test("portal.login und portal.request: Kunde, Kontakt, Ticketnummer — Versand über transport", async () => {
  const db = freshDb();
  const sent = [];
  const emitter = lib.createEventEmitter({
    app: "portal", adapter: lib.sqliteOutbox(db), log: quiet, reportIntervalMs: 0,
    transport: async (body) => { sent.push(body); return { ok: true, status: 200, body: { accepted: body.events.length } }; },
  });
  portalEvents.useForTests({ emitter });
  assert.ok(portalEvents.login({ customerId: "cu-1", contactId: "ct-7", name: "Erika Muster", via: "code" }));
  assert.ok(portalEvents.request({ customerId: "cu-1", contactId: "ct-7", ticketLabel: "T-2026-0042" }));
  assert.equal(portalEvents.login({ customerId: null, contactId: "x" }), null, "ohne Kunde kein Ereignis");
  const r = await emitter.flush();
  assert.equal(r.sent, 2);
  const [login, req] = sent[0].events;
  assert.equal(login.type, "portal.login");
  assert.equal(login.customer_id, "cu-1");
  assert.equal(login.subject.ref, "emha:portal:contact:ct-7");
  assert.equal(login.subject.label, "Erika Muster");
  assert.deepEqual(login.data, { via: "code" });
  assert.equal(req.type, "portal.request");
  assert.deepEqual(req.data, { ticket: "T-2026-0042" });
  assert.ok(!JSON.stringify(sent).includes("@"), "keine E-Mail-Adresse im Ereignis");
});

test("Ohne PORTAL_API_SECRET bzw. transport: keine Ereignisse, kein Wurf", () => {
  portalEvents.useForTests({ emitter: null });
  assert.equal(portalEvents.request({ customerId: "cu-1", ticketLabel: "T-1" }), null);
  assert.equal(portalEvents.start(freshDb(), { enabled: false, transport: async () => ({ ok: true }) }), null);
  assert.equal(portalEvents.start(freshDb(), { enabled: true }), null);
});
