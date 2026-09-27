// customer-list.test.js — Sortierung/Filter der doku-Kundenliste (public/customer-list.js),
// ohne Browser und ohne Datenbank (läuft ungated wie deep-link.test.js).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sortCustomers, filterCustomers, FIELDS } = require("./public/customer-list");

const risk = (openAlerts, agentsOffline, extra = {}) => ({ openAlerts, agentsOffline, agentsTotal: agentsOffline + 2, expiring: 0, ...extra });
const rows = [
  { id: 1, name: "Anton GmbH", number: "K-1002", risk: risk(0, 0), score: 90 },
  { id: 2, name: "Berta AG", number: "K-1001", risk: risk(1, 5), score: 40 },
  { id: 3, name: "Cäsar KG", number: null, risk: risk(3, 0, { lastActivityAt: "2026-09-27T10:00:00.000Z" }), score: 70 },
  { id: 4, name: "Dora", number: "K-1003", risk: undefined, score: undefined },
  { id: 5, name: "Emil", number: "K-1004", risk: risk(0, 0, { expiring: 2 }), score: 10 },
];
const ids = (list) => list.map((r) => r.id);

test("Dringlichkeit: Alarme/offline zuerst, dann Abläufe, dann Name; ungeladene zuletzt", () => {
  assert.deepEqual(ids(sortCustomers(rows, "urgency", "asc")), [3, 2, 5, 1, 4]);
});

test("unbekanntes Feld fällt auf Dringlichkeit zurück", () => {
  assert.deepEqual(ids(sortCustomers(rows, "quatsch", "asc")), ids(sortCustomers(rows, "urgency", "asc")));
});

test("Name auf- und absteigend, Umlaute nach deutscher Regel", () => {
  assert.deepEqual(ids(sortCustomers(rows, "name", "asc")), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids(sortCustomers(rows, "name", "desc")), [5, 4, 3, 2, 1]);
});

test("Kundennummer: ohne Nummer ans Ende", () => {
  assert.deepEqual(ids(sortCustomers(rows, "number", "asc")), [2, 1, 4, 5, 3]);
});

test("Zahlenspalten beginnen absteigend (Arbeit oben)", () => {
  assert.equal(FIELDS.alerts.firstDir, "desc");
  assert.deepEqual(ids(sortCustomers(rows, "alerts", "desc")).slice(0, 2), [3, 2]);
  assert.deepEqual(ids(sortCustomers(rows, "devices", "desc"))[0], 2);
  assert.deepEqual(ids(sortCustomers(rows, "score", "asc")).slice(0, 2), [4, 5]);
});

test("sortiert eine Kopie, die Eingabe bleibt unverändert", () => {
  const before = ids(rows);
  sortCustomers(rows, "name", "desc");
  assert.deepEqual(ids(rows), before);
});

test("Filter über Name und Kundennummer, ohne Groß/Klein", () => {
  assert.deepEqual(ids(filterCustomers(rows, "berta")), [2]);
  assert.deepEqual(ids(filterCustomers(rows, "k-100")), [1, 2, 4, 5]);
  assert.equal(filterCustomers(rows, "  ").length, rows.length);
});
