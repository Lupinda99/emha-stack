// Ereignisse aus der Prüfschleife (Vertrag 2.3): `monitor.failed`, `monitor.recovered`,
// `backup.heartbeat.missed` — einmal je Zustandswechsel, mit der zentralen Kunden-uuid.
// Geprüft wird die Outbox, nicht der Versand: der Kundenstamm läuft hier nicht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-events-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.CUSTOMERS_INTERNAL_SECRET = "cust-secret";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // absichtlich tot — Versand darf scheitern
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { emitStackEvent, emitterAvailable, stopEmitter } = require("../lib/events");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

function outbox() {
  try {
    return db.prepare("SELECT event_id, payload_json FROM event_outbox ORDER BY created_at ASC").all().map((r) => JSON.parse(r.payload_json));
  } catch {
    return []; // Tabelle gibt es erst, wenn der Emitter gestartet ist
  }
}

test("lib/stack-events.js ist vorhanden und der Emitter startet", () => {
  assert.ok(fs.existsSync(path.join(__dirname, "..", "lib", "stack-events.js")), "Kopie der Ereignisbibliothek liegt in status/lib/");
  assert.equal(emitterAvailable(db), true, "mit CUSTOMERS_INTERNAL_SECRET wird ein Emitter gebaut");
});

test("monitor.failed landet vollständig in der Outbox", async () => {
  const ok = emitStackEvent(db, {
    type: "monitor.failed",
    customerId: "11111111-2222-3333-4444-555555555555",
    subject: { type: "monitor", id: "42", label: "Website Beispiel", url: "https://status.example.test/#/monitors?monitor=42" },
    data: { kind: "http", detail: "HTTP 502" },
  });
  assert.equal(ok, true);
  // start() legt die Tabelle asynchron an; ein Tick reicht, der Insert selbst ist synchron.
  await new Promise((r) => setTimeout(r, 120));
  const rows = outbox();
  const event = rows.find((e) => e.type === "monitor.failed");
  assert.ok(event, "Ereignis liegt in der Outbox");
  assert.equal(event.schema, "stack.event/1");
  assert.equal(event.customer_id, "11111111-2222-3333-4444-555555555555");
  assert.equal(event.actor.kind, "system");
  assert.equal(event.subject.label, "Website Beispiel");
  assert.match(event.ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(!JSON.stringify(event).includes("cust-secret"), "kein Geheimnis im Rumpf");
});

test("backup.heartbeat.missed und monitor.recovered sind gültige Typen", async () => {
  emitStackEvent(db, { type: "backup.heartbeat.missed", customerId: null, subject: { type: "backup", id: "7", label: "Tägliches Backup", url: "https://status.example.test/#/monitors?monitor=7" }, data: { kind: "heartbeat", detail: "überfällig" } });
  emitStackEvent(db, { type: "monitor.recovered", customerId: null, subject: { type: "monitor", id: "42", label: "Website Beispiel", url: "https://status.example.test/#/monitors?monitor=42" }, data: { kind: "http", detail: "HTTP 200" } });
  await new Promise((r) => setTimeout(r, 120));
  const types = outbox().map((e) => e.type);
  assert.ok(types.includes("backup.heartbeat.missed"));
  assert.ok(types.includes("monitor.recovered"));
  stopEmitter();
});

test("Ein unbekannter Ereignistyp wird verworfen, nicht geworfen", async () => {
  const before = outbox().length;
  assert.doesNotThrow(() => emitStackEvent(db, { type: "monitor.exploded", subject: { type: "monitor", id: "1", label: "x", url: "https://status.example.test/" } }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(outbox().length, before, "nichts eingereiht — eine Fachänderung darf an einem Ereignis nie scheitern");
  stopEmitter();
});
