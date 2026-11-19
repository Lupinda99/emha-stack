// Ereignisse aus know (Ereignis-Rückgrat, 2026-10-01): knowledge.created/updated/review_due landen
// in der Outbox — mit Kunden-uuid nur bei Sichtbarkeit „kunde", ref emha:know:entry:<id>, ohne
// Inhalt. Pool und Outbox sind Attrappen.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const lib = require("@emha/stack-core/stack-events");
const knowEvents = require("../lib/know-events");

function memoryAdapter() {
  const rows = new Map();
  return {
    rows,
    init() {},
    enqueue(row) { if (!rows.has(row.event_id)) rows.set(row.event_id, { ...row, attempts: 0, dead_at: null }); return row; },
    due() { return []; },
    remove() {},
    fail() {},
    counts() { return { pending: rows.size, dead: 0 }; },
  };
}
let adapter;
const outbox = () => [...adapter.rows.values()].map((r) => JSON.parse(r.payload_json));
const quiet = { log() {}, warn() {}, error() {} };

beforeEach(() => {
  adapter = memoryAdapter();
  const emitter = lib.createEventEmitter({ app: "know", adapter, log: quiet, reportIntervalMs: 0 });
  knowEvents.useForTests({ emitter, base: "https://know.example.test" });
});

test("Eintrag angelegt: knowledge.created mit ref, Link und Kunde nur bei Sichtbarkeit kunde", () => {
  knowEvents.entryChanged("knowledge.created", { id: 12, title: "VPN neu einrichten", category: "Netzwerk", visibility: "kunde", customer_central_id: "c-1", context: "GEHEIM", solution_steps: [] }, "a.schmidt@example");
  knowEvents.entryChanged("knowledge.created", { id: 13, title: "Drucker", visibility: "intern", customer_central_id: "c-1" }, "a.schmidt@example");
  const [kunde, intern] = outbox();
  assert.equal(kunde.type, "knowledge.created");
  assert.equal(kunde.customer_id, "c-1");
  assert.equal(kunde.subject.ref, "emha:know:entry:12");
  assert.equal(kunde.subject.url, "https://know.example.test/?entry=12");
  assert.deepEqual(kunde.data, { entry: "VPN neu einrichten", category: "Netzwerk", visibility: "kunde" });
  assert.deepEqual(kunde.actor, { kind: "user", name: "a.schmidt@example" });
  assert.ok(!JSON.stringify(kunde).includes("GEHEIM"), "kein Inhalt im Ereignis");
  assert.equal(intern.customer_id, null, "interne Einträge gehören in keine Kunden-Zeitleiste");
});

test("Eintrag geändert: knowledge.updated; überlanger Titel wird gekürzt statt verworfen", () => {
  knowEvents.entryChanged("knowledge.updated", { id: 14, title: "x".repeat(900), visibility: "alle" }, "");
  const [e] = outbox();
  assert.equal(e.type, "knowledge.updated");
  assert.equal(e.data.entry.length, 200);
  assert.equal(e.actor.kind, "system");
});

test("Prüfung fällig: je Eintrag und Fälligkeit einmal (Merkzettel), mit dueSince", async () => {
  const notices = new Set();
  const due = [
    { id: 20, title: "Backup prüfen", category: "Backup", visibility: "kunde", customer_central_id: "c-2", due_since: new Date("2026-09-30T08:00:00Z") },
    { id: 21, title: "Firewall-Regeln", category: "Netzwerk", visibility: "intern", customer_central_id: null, due_since: new Date("2026-09-01T08:00:00Z") },
  ];
  const pool = {
    async query(sql, params) {
      if (/FROM entries e LEFT JOIN review_intervals/.test(sql)) return { rows: due.filter((d) => !notices.has(`${d.id}:${d.due_since.toISOString().slice(0, 10)}`)) };
      if (/INSERT INTO entry_review_notices/.test(sql)) {
        const k = `${params[0]}:${params[1]}`;
        if (notices.has(k)) return { rowCount: 0 };
        notices.add(k);
        return { rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  const r1 = await knowEvents.runReviewDue(pool);
  assert.equal(r1.emitted, 2);
  const r2 = await knowEvents.runReviewDue(pool);
  assert.equal(r2.emitted, 0, "nicht bei jedem Wartungslauf erneut");
  const [a, b] = outbox();
  assert.equal(a.type, "knowledge.review_due");
  assert.equal(a.data.dueSince, "2026-09-30");
  assert.equal(a.customer_id, "c-2");
  assert.equal(b.customer_id, null);
});

test("Ohne Emitter oder bei kaputter Datenbank: kein Wurf, nichts in der Outbox", async () => {
  knowEvents.useForTests({ emitter: null });
  assert.equal(knowEvents.entryChanged("knowledge.created", { id: 1, title: "x" }, "u"), null);
  assert.deepEqual(await knowEvents.runReviewDue({ query: async () => { throw new Error("weg"); } }), { emitted: 0 });
  const emitter = lib.createEventEmitter({ app: "know", adapter: memoryAdapter(), log: quiet, reportIntervalMs: 0 });
  knowEvents.useForTests({ emitter });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(await knowEvents.runReviewDue({ query: async () => { throw new Error("weg"); } }), { emitted: 0 });
  } finally {
    console.warn = warn;
  }
  assert.equal(typeof knowEvents.outboxHandlers().status, "function");
});
