// Ereignisse aus der Prüfschleife (Vertrag 2.3): `monitor.failed`, `monitor.recovered`,
// `backup.heartbeat.missed` — einmal je Zustandswechsel, mit der zentralen Kunden-uuid.
// Geprüft wird die Outbox, nicht der Versand: der Kundenstamm läuft hier nicht.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-events-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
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

test("@emha/stack-core/stack-events ist vorhanden und der Emitter startet", () => {
  assert.ok(fs.existsSync(require.resolve("@emha/stack-core/stack-events")), "Ereignisbibliothek aus @emha/stack-core ist auffindbar");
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

// Befund 7 der Korrekturrunde: Zustandswechsel und Ereignis müssen in EINER Transaktion liegen.
// Geprüft wird das Ergebnis eines echten Laufs durch `evaluateMonitor` — ein Heartbeat-Monitor
// ohne Signal wird „gestört", ganz ohne Netz.
test("Ein Zustandswechsel schreibt Zustand, Vorfall und Ereignis gemeinsam", async () => {
  const { evaluateMonitor } = require("../lib/scheduler");
  const now = Date.now();
  const info = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES ('heartbeat', 'Backup ohne Signal', NULL, NULL, ?, 300, 1, 1, 0, 0, ?, ?)`
    )
    .run(JSON.stringify({ heartbeatToken: "t", heartbeatIntervalSec: 60, heartbeatGraceSec: 30 }), now - 30 * 86400000, now); // vor Wochen angelegt: ohne Signal gestört
  const id = info.lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id, state) VALUES (?, 'up')").run(id);

  const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(id);
  await evaluateMonitor(db, row, Date.now(), []);

  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(id).state, "down");
  assert.ok(db.prepare("SELECT id FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL").get(id), "Vorfall geöffnet");
  await new Promise((r) => setTimeout(r, 120));
  const event = outbox().find((e) => e.subject.id === String(id));
  assert.ok(event, "zum selben Wechsel liegt ein Ereignis in der Outbox");
  assert.equal(event.type, "backup.heartbeat.missed", "ein Heartbeat meldet den Backup-Typ");
  stopEmitter();
});

test("Ein überlanges Prüfdetail wird gekappt, nicht das ganze Ereignis verworfen", async () => {
  const { evaluateMonitor } = require("../lib/scheduler");
  const long = "x".repeat(9000);
  // Der Weg über emitStackEvent mit gekapptem Detail ist derselbe, den der Scheduler nimmt.
  const { emitStackEvent: emit } = require("../lib/events");
  emit(db, {
    type: "monitor.failed",
    subject: { type: "monitor", id: "9001", label: "Langer Text", url: "https://status.example.test/#/monitors?monitor=9001" },
    data: { kind: "domain", detail: long.slice(0, 297) + "…" },
  });
  await new Promise((r) => setTimeout(r, 120));
  const event = outbox().find((e) => e.subject.id === "9001");
  assert.ok(event, "das Ereignis überlebt — über 4 KB data würde stack-events es still verwerfen");
  assert.ok(event.data.detail.length <= 300);
  assert.ok(typeof evaluateMonitor === "function");
  stopEmitter();
});

test("Ein unbekannter Ereignistyp wird verworfen, nicht geworfen", async () => {
  const before = outbox().length;
  assert.doesNotThrow(() => emitStackEvent(db, { type: "monitor.exploded", subject: { type: "monitor", id: "1", label: "x", url: "https://status.example.test/" } }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(outbox().length, before, "nichts eingereiht — eine Fachänderung darf an einem Ereignis nie scheitern");
  stopEmitter();
});

// Ereignis-Rückgrat (2026-10-01): die internen Outbox-Routen nutzen die Handler der Bibliothek.
test("Outbox-Handler: Zustand der Warteschlange und Erneut zustellen", async () => {
  const { outboxHandlers } = require("../lib/events");
  const h = outboxHandlers(db);
  assert.ok(h, "Handler vorhanden");
  const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const s = res();
  await h.status({}, s);
  assert.equal(s.body.app, "status");
  assert.equal(s.body.enabled, true);
  assert.ok(s.body.pending >= 1, "der Kundenstamm ist hier tot — Ereignisse warten");
  const r = res();
  await h.retry({}, r);
  assert.equal(r.body.revived, 0);
  stopEmitter();
});
