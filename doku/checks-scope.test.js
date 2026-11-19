// Tests für den Geltungsbereich, die Ausnahmen und die Vorlagen der Checks (Tiefe-Runde R5) und die
// Eingabeprüfung der Wartungsfenster (R6). Rein, ohne Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const checks = require("./rmm/checks");
const policies = require("./rmm/policies");
const maintenance = require("./lib/maintenance");

const base = { id: 1, customer_id: 5, type: "cpu_percent", name: "CPU", params: { greaterThan: 90 }, severity: "warning", failure_threshold: 3 };
const dev = { customer_id: 5, location_id: 7, role: "windows-server" };

test("Geltungsbereich: Kunde, Rolle (auch Sammelrolle), Standort, Gruppe", () => {
  assert.equal(checks.checkApplies(base, dev), true);
  assert.equal(checks.checkApplies({ ...base, customer_id: 6 }, dev), false);
  assert.equal(checks.checkApplies({ ...base, customer_id: null }, dev), true);
  assert.equal(checks.checkApplies({ ...base, scope_role: "any-server" }, dev), true);
  assert.equal(checks.checkApplies({ ...base, scope_role: "any-workstation" }, dev), false);
  assert.equal(checks.checkApplies({ ...base, scope_role: "domain-controller" }, dev), false);
  assert.equal(checks.checkApplies({ ...base, scope_location_id: 7 }, dev), true);
  assert.equal(checks.checkApplies({ ...base, scope_location_id: 8 }, dev), false);
  assert.equal(checks.checkApplies({ ...base, scope_group_id: 3 }, dev), false, "unbekannte Gruppe trifft nichts");
  assert.equal(checks.checkApplies({ ...base, scope_group_id: 3 }, dev, { groupMatch: (g) => g === 3 }), true);
  for (const g of Object.values(checks.ROLE_GROUPS)) for (const r of g.roles) assert.ok(policies.ROLES[r], `Rolle ${r} gibt es`);
});

test("Ausnahme: ausnehmen → null, eigene Schwelle überschreibt nur Schwellenwerte", () => {
  assert.equal(checks.applyOverride(base, { mode: "exclude" }), null);
  const o = checks.applyOverride(base, { mode: "threshold", params: { greaterThan: 99 }, failure_threshold: 5 });
  assert.deepEqual([o.params.greaterThan, o.failure_threshold], [99, 5]);
  assert.equal(checks.applyOverride(base, null), base);
  assert.deepEqual(checks.validateOverride(base, { mode: "exclude", note: " x " }).value, { mode: "exclude", params: {}, failure_threshold: null, note: "x" });
  assert.match(checks.validateOverride(base, { mode: "threshold" }).error, /mindestens/);
  assert.match(checks.validateOverride(base, { mode: "threshold", params: { drive: "D:" } }).error, /nicht überschreiben/);
  assert.match(checks.validateOverride(base, { mode: "threshold", failure_threshold: 0 }).error, /Fehlerschwelle/);
  assert.match(checks.validateOverride(base, { mode: "quatsch" }).error, /Art/);
  const disk = { ...base, type: "disk_free_percent", params: { drive: "C:", lessThan: 10 } };
  assert.equal(checks.validateOverride(disk, { mode: "threshold", params: { lessThan: "5" } }).value.params.lessThan, 5);
});

test("Geltungsbereich prüfen: unbekannte Rolle, Standort ohne Kunde, SNMP ohne Rolle/Gruppe/Standort", () => {
  assert.equal(checks.validateScope({ ...base, scope_role: "any-server" }, policies.ROLES), null);
  assert.match(checks.validateScope({ ...base, scope_role: "toaster" }, policies.ROLES), /rolle/i);
  assert.match(checks.validateScope({ ...base, customer_id: null, scope_location_id: 3 }, policies.ROLES), /Standort/);
  assert.match(checks.validateScope({ ...base, type: "ups_on_battery", scope_group_id: 2 }, policies.ROLES), /SNMP/);
});

test("Vorlagen sind gültige Checks mit eindeutigen Schlüsseln und Formularfeldern für jeden Parameter", () => {
  const keys = new Set();
  for (const tpl of Object.values(checks.CHECK_TEMPLATES)) {
    // "" = alle Geräte (Vorlage Sicherheit, P1-1).
    assert.ok(tpl.scope_role === "" || checks.ROLE_GROUPS[tpl.scope_role]);
    for (const c of tpl.checks) {
      // Prüfskripte aus der Bibliothek (library) bekommen die Versionsnummer erst beim Anwenden.
      const params = c.library ? { ...c.params, versionId: 1 } : c.params;
      assert.equal(checks.validateCheck({ ...c, params: checks.normalizeParams(c.type, params) }), null, c.name);
      assert.ok(!keys.has(c.key), `doppelter Schlüssel ${c.key}`);
      keys.add(c.key);
    }
  }
  for (const def of Object.values(checks.CHECK_TYPES)) for (const p of Object.keys(def.params)) assert.ok(checks.PARAM_FIELDS[p], `Formularfeld für ${p}`);
});

test("Wartungsfenster prüfen: Bereich, Dauer, Ende nach Beginn, höchstens 30 Tage", () => {
  const now = new Date("2026-09-26T10:00:00Z");
  const ok = maintenance.validateWindow({ scope: "device", deviceId: 4, hours: 2, reason: "  Umzug " }, now);
  assert.equal(ok.value.endsAt.toISOString(), "2026-09-26T12:00:00.000Z");
  assert.equal(ok.value.reason, "Umzug");
  assert.match(maintenance.validateWindow({ scope: "rack", deviceId: 4, hours: 1 }, now).error, /Bereich/);
  assert.match(maintenance.validateWindow({ scope: "device", hours: 1 }, now).error, /Gerät/);
  assert.match(maintenance.validateWindow({ scope: "location", hours: 1 }, now).error, /Standort/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1 }, now).error, /Ende oder Dauer/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1, until: "2026-09-26T09:00:00Z" }, now).error, /nach dem Beginn/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1, hours: 24 * 31 }, now).error, /30 Tage/);
  assert.match(maintenance.validateWindow({ scope: "customer", customerId: 1, hours: 1, startsAt: "2026-09-25T00:00:00Z" }, now).error, /Vergangenheit/);
});
