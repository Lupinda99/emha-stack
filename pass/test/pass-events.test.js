// Ereignis secret.viewed (Ereignis-Rückgrat, 2026-10-01): beim Abruf eines Einmal-Geheimnisses
// landet ein Ereignis in der Outbox — nur Hash der Link-Kennung, Bezeichnung und Zähler.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("pass", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel (vf-w3b-auth); früher war hier kein Dienst-Geheimnis gesetzt
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const lib = require("@emha/stack-core/stack-events");
const passEvents = require("../lib/pass-events");

const quiet = { log() {}, warn() {}, error() {} };

test("secret.viewed: Hash statt Link-Kennung, Bezeichnung, Zähler, verbraucht", () => {
  const db = new Database(":memory:");
  const adapter = lib.sqliteOutbox(db);
  adapter.init();
  passEvents.useForTests({ emitter: lib.createEventEmitter({ app: "pass", adapter, log: quiet, reportIntervalMs: 0 }) });
  const id = "Zm9vYmFyLWdlaGVpbWUtbGluay1rZW5udW5nLTE5Mg";
  assert.ok(passEvents.viewed({ id, label: "WLAN Gäste", read_count: 1, max_reads: 1, consumed_at: 123 }));
  const [row] = db.prepare("SELECT payload_json FROM event_outbox").all();
  const e = JSON.parse(row.payload_json);
  assert.equal(e.type, "secret.viewed");
  assert.equal(e.subject.id, passEvents.linkHash(id));
  assert.equal(e.subject.id.length, 16);
  assert.equal(e.subject.label, "WLAN Gäste");
  assert.deepEqual(e.data, { reads: 1, maxReads: 1, consumed: true });
  assert.ok(!row.payload_json.includes(id), "die Link-Kennung ist der Zugang und gehört nie ins Ereignis");
});

test("Ohne Dienst-Schlüssel keine Ereignisse, kein Wurf", () => require("@emha/stack-core/service-auth-testkit").without("pass", async () => {
  passEvents.useForTests({ emitter: null });
  assert.equal(passEvents.viewed({ id: "x", read_count: 1 }), null);
  assert.equal(passEvents.start(new Database(":memory:"), { log: quiet }), null);
}));
