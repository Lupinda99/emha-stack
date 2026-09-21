const { test } = require("node:test");
const assert = require("node:assert/strict");

const { computeCompleteness, isOnCallRole, validUntilInFuture } = require("../lib/completeness");

const NOW = Date.UTC(2026, 8, 21, 12, 0, 0); // 2026-09-21 12:00 UTC

function full() {
  return {
    contacts: [
      { role: "Systemhaus Bereitschaft", name: "Hotline" },
      { role: "IT-Verantwortlicher Kunde", name: "Peter" },
    ],
    systems: [{ criticality: "hoch", recovery_steps: "1. Einschalten" }],
    scenarios: [{ kind: "ransomware" }, { kind: "stromausfall" }, { kind: "internetausfall" }],
    meta: { valid_until: "2027-01-01", approved_by: "GF" },
  };
}

test("vollständiger Datensatz ergibt 100 % und complete = true", () => {
  const r = computeCompleteness(full(), NOW);
  assert.equal(r.percent, 100);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 8);
  assert.ok(r.items.every((i) => i.ok));
  assert.ok(r.items.every((i) => typeof i.key === "string" && typeof i.label === "string"));
});

test("leerer Datensatz ergibt 0 %", () => {
  const r = computeCompleteness({}, NOW);
  assert.equal(r.percent, 0);
  assert.equal(r.complete, false);
  assert.ok(r.items.every((i) => !i.ok));
});

test("weniger als zwei Kontakte schlägt contacts_min fehl", () => {
  const d = full();
  d.contacts = [d.contacts[0]];
  const r = computeCompleteness(d, NOW);
  assert.equal(r.items.find((i) => i.key === "contacts_min").ok, false);
  assert.equal(r.items.find((i) => i.key === "contact_oncall").ok, true);
});

test("ohne Bereitschafts-Rolle schlägt contact_oncall fehl", () => {
  const d = full();
  d.contacts = [{ role: "Geschäftsführung" }, { role: "IT-Verantwortlicher" }];
  const r = computeCompleteness(d, NOW);
  assert.equal(r.items.find((i) => i.key === "contact_oncall").ok, false);
  assert.equal(isOnCallRole("Systemhaus Bereitschaft"), true);
  assert.equal(isOnCallRole("BEREITSCHAFT 24/7"), true);
  assert.equal(isOnCallRole("Notdienst"), true);
  assert.equal(isOnCallRole("Geschäftsführung"), false);
});

test("kritisches System braucht Kritikalität hoch UND Wiederanlaufschritte", () => {
  const d = full();
  d.systems = [{ criticality: "hoch", recovery_steps: "   " }];
  assert.equal(computeCompleteness(d, NOW).items.find((i) => i.key === "system_critical").ok, false);
  d.systems = [{ criticality: "mittel", recovery_steps: "1. Start" }];
  assert.equal(computeCompleteness(d, NOW).items.find((i) => i.key === "system_critical").ok, false);
  d.systems = [{ criticality: "mittel", recovery_steps: "x" }, { criticality: "hoch", recovery_steps: "1. Start" }];
  assert.equal(computeCompleteness(d, NOW).items.find((i) => i.key === "system_critical").ok, true);
});

test("jedes der drei Pflicht-Szenarien wird einzeln geprüft", () => {
  const d = full();
  d.scenarios = [{ kind: "ransomware" }, { kind: "datenverlust" }];
  const r = computeCompleteness(d, NOW);
  assert.equal(r.items.find((i) => i.key === "scenario_ransomware").ok, true);
  assert.equal(r.items.find((i) => i.key === "scenario_stromausfall").ok, false);
  assert.equal(r.items.find((i) => i.key === "scenario_internetausfall").ok, false);
  assert.equal(r.percent, 75);
});

test("valid_until muss in der Zukunft liegen", () => {
  assert.equal(validUntilInFuture("2027-01-01", NOW), true);
  assert.equal(validUntilInFuture("2026-09-21", NOW), true, "heutiger Tag zählt noch als gültig");
  assert.equal(validUntilInFuture("2026-09-20", NOW), false);
  assert.equal(validUntilInFuture("", NOW), false);
  assert.equal(validUntilInFuture(null, NOW), false);
  assert.equal(validUntilInFuture("kein Datum", NOW), false);
  // Tagesgrenze: bis zur letzten Sekunde des Tages (UTC) gültig, ab Mitternacht des Folgetags nicht mehr —
  // unabhängig von der Zeitzone des Servers.
  assert.equal(validUntilInFuture("2026-09-21", Date.UTC(2026, 8, 21, 23, 59, 59)), true);
  assert.equal(validUntilInFuture("2026-09-21", Date.UTC(2026, 8, 22, 0, 0, 0)), false);
  assert.equal(validUntilInFuture("2026-12-31", Date.UTC(2026, 11, 31, 22, 0, 0)), true, "Jahreswechsel");
  assert.equal(validUntilInFuture("2026-12-31", Date.UTC(2027, 0, 1, 0, 0, 0)), false);
  const d = full();
  d.meta.valid_until = "2020-01-01";
  assert.equal(computeCompleteness(d, NOW).items.find((i) => i.key === "valid_until").ok, false);
});

test("approved_by muss gesetzt sein", () => {
  const d = full();
  d.meta.approved_by = "  ";
  assert.equal(computeCompleteness(d, NOW).items.find((i) => i.key === "approved_by").ok, false);
  d.meta = null;
  const r = computeCompleteness(d, NOW);
  assert.equal(r.items.find((i) => i.key === "approved_by").ok, false);
  assert.equal(r.items.find((i) => i.key === "valid_until").ok, false);
});
