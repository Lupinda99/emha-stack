// Wartungsmodus (lib/maintenance.js), reiner Teil — Paket G1 „Wartung-Delta“: Serienzeilen sind keine
// Fenster (SQL-Wächter), „Patches bevorzugt“ wird streng geprüft, die Zustandsworte aktiv · geplant · Serie ·
// beendet stehen für jede Zeile fest. Die Abfragen selbst laufen gegen Postgres in maintenance-series-db.test.js.
// Läuft ohne node_modules und ohne Datenbank.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const maintenance = require("./maintenance");

const NOW = new Date("2026-10-02T08:00:00Z");
const base = { scope: "device", deviceId: 4, hours: 2 };

test("SQL-Wächter: ACTIVE_SQL gilt nur für konkrete Fenster — die Serienzeile (recurrence) ist keins", () => {
  const sql = maintenance.ACTIVE_SQL("mw");
  assert.match(sql, /mw\.recurrence IS NULL/);
  assert.match(sql, /mw\.ended_at IS NULL AND mw\.starts_at <= now\(\) AND mw\.ends_at > now\(\)/);
  assert.match(maintenance.ACTIVE_SQL("m", "$1::timestamptz"), /m\.starts_at <= \$1::timestamptz AND m\.ends_at > \$1::timestamptz/);
  assert.match(maintenance.DEVICE_IN_MAINTENANCE_SQL("gd"), /mw\.recurrence IS NULL/, "die eine Wahrheit gilt für jede Abfrage über das Gerät");
});

test("Fenster prüfen: Patches bevorzugt fehlt = aus, true/false gehen durch, alles andere wird abgelehnt", () => {
  assert.equal(maintenance.validateWindow(base, NOW).value.preferPatching, false);
  assert.equal(maintenance.validateWindow({ ...base, preferPatching: null }, NOW).value.preferPatching, false);
  assert.equal(maintenance.validateWindow({ ...base, preferPatching: true }, NOW).value.preferPatching, true);
  assert.equal(maintenance.validateWindow({ ...base, preferPatching: false }, NOW).value.preferPatching, false);
  for (const bad of ["true", 1, "ja", {}, []]) {
    assert.match(maintenance.validateWindow({ ...base, preferPatching: bad }, NOW).error || "", /Patches bevorzugt/, JSON.stringify(bad));
  }
});

test("Fenster prüfen: die bisherigen Regeln gelten unverändert (Bereich, Ziel, Dauer, Vergangenheit, 30 Tage)", () => {
  const ok = maintenance.validateWindow({ ...base, reason: "  Umzug " }, NOW);
  assert.equal(ok.value.endsAt.toISOString(), "2026-10-02T10:00:00.000Z");
  assert.equal(ok.value.reason, "Umzug");
  assert.equal(ok.value.deviceId, 4);
  assert.match(maintenance.validateWindow({ scope: "rack", hours: 1 }, NOW).error, /Bereich/);
  assert.match(maintenance.validateWindow({ scope: "device", hours: 1 }, NOW).error, /Gerät/);
  assert.match(maintenance.validateWindow({ scope: "location", hours: 1 }, NOW).error, /Standort/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1 }, NOW).error, /Ende oder Dauer/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1, hours: 24 * 31 }, NOW).error, /30 Tage/);
  assert.match(maintenance.validateWindow({ ...base, startsAt: "2026-10-02T07:00:00Z" }, NOW).error, /Vergangenheit/);
  assert.equal(maintenance.validateWindow({ ...base, reason: "x".repeat(400) }, NOW).value.reason.length, 300);
});

test("Ziel prüfen: dasselbe Muster für Fenster und Serien", () => {
  assert.deepEqual(maintenance.validateTarget({ scope: "location", locationId: "7" }).value, { scope: "location", customerId: null, locationId: 7, deviceId: null });
  assert.match(maintenance.validateTarget({ scope: "customer", customerId: 0 }).error, /Kunde/);
  assert.match(maintenance.validateTarget({ scope: "" }).error, /Bereich/);
});

test("Zustandsworte: aktiv · geplant · beendet für konkrete Fenster, Zeichen und Wort gehören zusammen", () => {
  const w = (over) => ({ recurrence: null, starts_at: "2026-10-02T07:00:00Z", ends_at: "2026-10-02T09:00:00Z", ended_at: null, ...over });
  assert.equal(maintenance.stateOf(w(), NOW).word, "aktiv");
  assert.equal(maintenance.stateOf(w({ starts_at: "2026-10-02T09:00:00Z", ends_at: "2026-10-02T11:00:00Z" }), NOW).word, "geplant");
  assert.equal(maintenance.stateOf(w({ starts_at: "2026-10-02T05:00:00Z", ends_at: "2026-10-02T07:00:00Z" }), NOW).word, "beendet");
  assert.equal(maintenance.stateOf(w({ ended_at: "2026-10-02T07:30:00Z" }), NOW).word, "beendet", "von Hand beendet");
  assert.equal(maintenance.stateOf(w({ starts_at: "2026-10-02T09:00:00Z", ends_at: "2026-10-02T11:00:00Z", ended_at: "2026-10-02T07:59:00Z" }), NOW).word, "beendet", "beendet, bevor es begann");
  assert.equal(maintenance.stateOf(w({ ends_at: "2026-10-02T08:00:00Z" }), NOW).word, "beendet", "Ende genau jetzt gilt schon als vorbei (ends_at > now)");
  for (const s of Object.values(maintenance.STATES)) assert.ok(s.word && s.sign, s.key);
});

test("Zustandswort Serie: läuft die Serie, beendet sie sich von Hand oder ist ihr Enddatum vorbei", () => {
  const s = (over) => ({ recurrence: { weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null }, starts_at: "2026-09-01T00:00:00Z", ends_at: "2026-09-01T03:00:00Z", ended_at: null, ...over });
  assert.equal(maintenance.stateOf(s(), NOW).word, "Serie");
  assert.equal(maintenance.stateOf(s({ ended_at: "2026-10-01T10:00:00Z" }), NOW).word, "beendet");
  const withUntil = (until) => s({ recurrence: { ...s().recurrence, until } });
  assert.equal(maintenance.stateOf(withUntil("2026-10-02"), NOW).word, "Serie", "Enddatum heute: heute kann noch ein Termin kommen");
  assert.equal(maintenance.stateOf(withUntil("2026-10-01"), NOW).word, "beendet");
  // Berliner Kalendertag: 00:30 Uhr am 2. Oktober ist in UTC noch der 1.
  assert.equal(maintenance.stateOf(withUntil("2026-10-01"), new Date("2026-10-01T22:30:00Z")).word, "beendet");
  // Die Buchführungs-Spalten der Serienzeile (Zeitraum der ersten Dauer) spielen für das Wort keine Rolle.
  assert.equal(maintenance.stateOf(s({ starts_at: "2026-10-02T07:00:00Z", ends_at: "2026-10-02T09:00:00Z" }), NOW).word, "Serie");
});
