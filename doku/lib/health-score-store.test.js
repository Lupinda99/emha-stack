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

// --- Offline-Anteil ohne Wartungsfenster (Wartung-Delta, Paket G1) ------------------------------------------
//
// Ein Gerät, das für eine Migration ein ganzes Wochenende bewusst aus war, ist nicht „unzuverlässig“: die Stunden
// innerhalb eines Wartungsfensters zählen weder als erwartet noch als online. Stunde k = die k-te volle Stunde vor
// jetzt (k = 1 ist die letzte); covering(a, b) ist ein Fenster, das genau die Stunden a bis b (a ≥ b) überdeckt.

const HOUR = 3600000;
const top = Math.floor(NOW / HOUR) * HOUR;
const hourStart = (k) => top - k * HOUR;
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const onlineAt = (ks) => ks.map((k) => new Date(hourStart(k)).toISOString());
const covering = (a, b) => ({ from: new Date(hourStart(a)).toISOString(), to: new Date(hourStart(b - 1)).toISOString() });
const OLD = { enrolled_at: daysAgo(30) };
const share = (onlineHours, windows, agent = OLD) => store.offlineShare(onlineHours.length, agent, NOW, { windows, hourStarts: onlineAt(onlineHours) });

test("Offline-Anteil mit Fenstern: 40 Stunden bewusst aus, alle im Wartungsfenster → kein Abzug (ohne Fenster wären es 24 %)", () => {
  const offline = range(60, 99);
  const onlineHours = range(1, 168).filter((k) => !offline.includes(k));
  assert.equal(onlineHours.length, 128);
  assert.ok(store.offlineShare(onlineHours.length, OLD, NOW) > 0.2, "ohne Fenster über der Schwelle von 20 %");
  assert.equal(share(onlineHours, [covering(99, 60)]), 0);
});

test("Offline-Anteil mit Fenstern: nur der Teil im Fenster fällt heraus, der Rest zählt", () => {
  const offline = range(60, 99);
  const onlineHours = range(1, 168).filter((k) => !offline.includes(k));
  // Das Fenster deckt nur die älteren 30 dieser Stunden ab (70–99); 10 Stunden (60–69) bleiben unerklärt.
  const got = share(onlineHours, [covering(99, 70)]);
  assert.equal(Math.round(got * 1000), Math.round((10 / 138) * 1000)); // erwartet 168 − 30 = 138, online 128
});

test("Offline-Anteil mit Fenstern: Stunden mit Messwerten im Fenster fallen auf beiden Seiten heraus", () => {
  const onlineHours = range(51, 168); // Stunden 1–50 aus
  const got = share(onlineHours, [covering(168, 120)]); // 49 Stunden im Fenster, in denen das Gerät lief
  assert.equal(Math.round(got * 1000), Math.round((50 / 119) * 1000)); // erwartet 119, online außerhalb 118 − 49 = 69
  assert.equal(Math.round(store.offlineShare(onlineHours.length, OLD, NOW) * 1000), Math.round((50 / 168) * 1000), "ohne Fenster 50/168");
});

test("Offline-Anteil mit Fenstern: eine Stunde, die das Fenster auch nur berührt, zählt als Fensterzeit; Fenster ohne Überlappung ändern nichts", () => {
  const offline = range(10, 20);
  const onlineHours = range(1, 168).filter((k) => !offline.includes(k));
  // Beginn mitten in Stunde 21, Ende mitten in Stunde 10 → berührt 21 bis 10.
  const w = { from: new Date(hourStart(21) + 20 * 60000).toISOString(), to: new Date(hourStart(10) + 10 * 60000).toISOString() };
  assert.equal(share(onlineHours, [w]), 0);
  const plain = store.offlineShare(onlineHours.length, OLD, NOW);
  const far = { from: new Date(NOW - 20 * 86400000).toISOString(), to: new Date(NOW - 19 * 86400000).toISOString() };
  assert.equal(share(onlineHours, [far]), plain);
  const empty = { from: new Date(NOW - 3 * HOUR).toISOString(), to: new Date(NOW - 3 * HOUR).toISOString() };
  assert.equal(share(onlineHours, [empty]), plain, "ein Fenster der Länge null überdeckt nichts");
});

test("Offline-Anteil mit Fenstern: bleiben weniger als 24 Stunden übrig oder wurde nur im Fenster gemessen → keine Aussage", () => {
  assert.equal(share(range(1, 30), [covering(168, 31)]), 0, "30 verbleibende Stunden, alle online");
  assert.equal(share(range(1, 11), [covering(168, 12)]), null, "11 verbleibende Stunden: zu wenig");
  assert.equal(share(range(60, 99), [covering(99, 60)]), null, "außerhalb des Fensters nie gemessen: keine Aussage statt 100 %");
});

test("Offline-Anteil mit Fenstern: junger Agent rechnet nur seine Stunden, Fenster davon gehen ab", () => {
  const young = { enrolled_at: daysAgo(3) }; // 72 erwartete Stunden
  const offline = range(10, 33);
  const onlineHours = range(1, 72).filter((k) => !offline.includes(k));
  assert.equal(Math.round(store.offlineShare(onlineHours.length, young, NOW) * 100), 33);
  assert.equal(share(onlineHours, [covering(33, 10)], young), 0);
  assert.equal(share(range(1, 10), [covering(8, 2)], { enrolled_at: daysAgo(0.5) }), null, "unter einem Tag alt: keine Aussage");
});

test("Offline-Anteil: ohne Fenster oder ohne Stundenliste bleibt die bisherige Rechnung (Aufrufer ohne Fenster ändern sich nicht)", () => {
  assert.equal(store.offlineShare(84, OLD, NOW, { windows: [] }), store.offlineShare(84, OLD, NOW));
  assert.equal(store.offlineShare(84, OLD, NOW, { windows: [covering(100, 60)] }), store.offlineShare(84, OLD, NOW), "Fenster ohne Stundenliste: wie bisher");
  assert.equal(store.offlineShare(0, OLD, NOW, { windows: [covering(100, 60)], hourStarts: [] }), null, "ohne Stundenwerte keine Aussage");
});
