// Gesundheitsscore (Paket D1): die datenbankfreien Teile von lib/health-score-store.js — Offline-
// Anteil aus den Stundenwerten und das Kundenmittel (ohne ausgenommene Geräte, ein Gerät mit zwei
// Agenten einmal). Der Rest läuft gegen Postgres in health-score-db.test.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const store = require("./health-score-store");

const NOW = Date.parse("2026-10-01T10:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();

test("Offline-Anteil: Stunden mit Messwerten gegen die erwarteten Stunden der Woche", () => {
  assert.equal(store.offlineShare(168, { enrolled_at: daysAgo(30) }, NOW), 0);
  assert.equal(Math.round(store.offlineShare(84, { enrolled_at: daysAgo(30) }, NOW) * 100), 50);
  // Erst seit zwei Tagen dabei: gemessen gegen 48 Stunden, nicht gegen die ganze Woche.
  assert.equal(store.offlineShare(48, { enrolled_at: daysAgo(2) }, NOW), 0);
  assert.equal(Math.round(store.offlineShare(24, { enrolled_at: daysAgo(2) }, NOW) * 100), 50);
});

test("Offline-Anteil: ohne Stundenwerte oder bei Agenten unter einem Tag keine Aussage", () => {
  assert.equal(store.offlineShare(0, { enrolled_at: daysAgo(30) }, NOW), null);
  assert.equal(store.offlineShare(10, { enrolled_at: daysAgo(0.5) }, NOW), null);
});

test("Kundenmittel: ohne ausgenommene Geräte, zwei Agenten eines Geräts zählen einmal mit dem schlechteren Wert", () => {
  const rows = [
    { customerId: 1, agentId: 1, deviceId: 10, score: 100, exempt: false },
    { customerId: 1, agentId: 2, deviceId: 10, score: 40, exempt: false },
    { customerId: 1, agentId: 3, deviceId: 11, score: 80, exempt: false },
    { customerId: 1, agentId: 4, deviceId: 12, score: 0, exempt: true },
    { customerId: 1, agentId: 5, deviceId: null, score: 90, exempt: false },
    { customerId: 2, agentId: 6, deviceId: 20, score: 30, exempt: true },
  ];
  const m = store.aggregateCustomers(rows);
  assert.deepEqual({ score: m.get(1).score, devices: m.get(1).devices }, { score: 70, devices: 3 });
  assert.ok(!m.has(2), "nur ausgenommene Geräte: kein Wert");
});
