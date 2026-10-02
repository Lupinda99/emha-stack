// Kennzahlen der Befehlswarteschlange (lib/queue-metrics.js) ohne Datenbank: was die Kachel „doku Befehlswarteschlange“ von
// status zählt (Nachbesserung Welle H, Prod-Check Hinweis c). Die Abfragen gegen echte Zeilen prüft queue-metrics-db.test.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const demoCustomers = require("./demo-customers");
const { queueGauges } = require("./queue-metrics");

// Datenbank-Attrappe: erste Abfrage = wartende Befehle je Kunde, zweite = Demo-Marke (lib/demo-customers.js among).
function fakeDb({ queued, demo = [] }) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM rmm_commands/.test(sql)) return { rows: queued };
      if (/FROM audit_log/.test(sql)) return { rows: demo.filter((id) => (params[0] || []).includes(id)).map((id) => ({ customer_id: id })) };
      throw new Error(`unerwartete Abfrage: ${sql}`);
    },
  };
}
const group = (customer_id, n, oldest) => ({ customer_id, n, oldest });

test.beforeEach(() => demoCustomers.reset());

test("leere Warteschlange: 0 wartend, ältester 0 – und keine Abfrage nach der Demo-Marke", async () => {
  const db = fakeDb({ queued: [] });
  assert.deepEqual(await queueGauges(db), { queued: 0, oldest: 0 });
  assert.equal(db.calls.length, 1);
});

test("Befehle echter Kunden zählen: Summe der Kunden, ältester ist der älteste von allen", async () => {
  const db = fakeDb({ queued: [group(1, 3, 120), group(2, 2, 900)] });
  assert.deepEqual(await queueGauges(db), { queued: 5, oldest: 900 });
});

test("Befehle an Agenten von Demo-Kunden zählen nicht – auch nicht als ältester (sie warten per Definition ewig)", async () => {
  const db = fakeDb({ queued: [group(1, 3, 120), group(7, 24, 5760)], demo: [7] });
  assert.deepEqual(await queueGauges(db), { queued: 3, oldest: 120 });
  // Nur Demo-Kunden: die Kachel steht auf „leer“, nicht auf „24 wartend, ältester seit 96 min“.
  const onlyDemo = fakeDb({ queued: [group(7, 24, 5760)], demo: [7] });
  assert.deepEqual(await queueGauges(onlyDemo), { queued: 0, oldest: 0 });
});

test("Die Demo-Marke wird über lib/demo-customers.js gefragt – dieselbe wie Check-Lauf und Benachrichtigungen", async () => {
  const db = fakeDb({ queued: [group(7, 1, 60)], demo: [7] });
  await queueGauges(db);
  const ask = db.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.ok(ask, "Marke nicht gefragt");
  assert.deepEqual(ask.params[0], [7]);
  assert.equal(ask.params[1], demoCustomers.MARKER_ACTOR);
  assert.equal(ask.params[2], demoCustomers.MARKER_TYPE);
});

test("Nur wartend im engen Sinn: Status queued und noch gültig (expires_at) – ein abgelaufener Befehl zählt nicht", async () => {
  const db = fakeDb({ queued: [] });
  await queueGauges(db);
  const sql = db.calls[0].sql;
  assert.match(sql, /status = 'queued'/);
  assert.match(sql, /expires_at >= now\(\)/, "abgelaufene Befehle (vom Aufräumlauf noch nicht gesetzt) zählen nicht");
  assert.match(sql, /GROUP BY customer_id/);
  assert.doesNotMatch(sql, /held|awaiting_signature|delivered/);
});

test("Ein Fehler der Datenbank geht weiter (die Route antwortet dann mit 500 – status sieht „gestört“ statt einer falschen 0)", async () => {
  const db = { async query() { throw new Error("Datenbank weg"); } };
  await assert.rejects(() => queueGauges(db), /Datenbank weg/);
});

test("/metrics in server.js nutzt die Kennzahlen aus lib/queue-metrics.js und behält die Namen, die status liest", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const i = server.indexOf('app.get("/metrics"');
  const route = server.slice(i, server.indexOf("\n});", i));
  assert.match(route, /queueMetrics\.queueGauges\(pool\)/);
  assert.match(route, /commands_queued: q\.queued,/);
  assert.match(route, /commands_oldest_queued_seconds: q\.oldest,/);
  assert.doesNotMatch(route, /FROM rmm_commands/, "die Abfrage steht nur noch in lib/queue-metrics.js");
});

// status ist ein anderer Dienst: seine Datei gibt es im doku-Container der CI nicht, dann überspringt sich der Test sichtbar.
const STATUS_CHECK = path.join(__dirname, "..", "..", "status", "lib", "internal-checks.js");
test("status liest genau diese beiden Namen (Kachel „doku Befehlswarteschlange“, gestört ab 10 min)", { skip: !fs.existsSync(STATUS_CHECK) }, () => {
  const text = fs.readFileSync(STATUS_CHECK, "utf8");
  assert.match(text, /num\("commands_queued"\)/);
  assert.match(text, /num\("commands_oldest_queued_seconds"\)/);
  assert.match(text, /oldest < 600/);
});
