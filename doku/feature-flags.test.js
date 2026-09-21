// Tests für feature-flags.js — die Ebenenlogik aus Kap. 154.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolve } = require("./feature-flags");

const ctx = { customerId: 7, locationId: 3, deviceId: 42 };

test("ohne Zeilen ist ein Flag aus", () => assert.equal(resolve([], ctx), false));

test("global gilt überall", () => {
  assert.equal(resolve([{ scope: "global", scope_id: null, enabled: true }], ctx), true);
});

test("spezifischere Ebene gewinnt — in beide Richtungen", () => {
  const rows = [
    { scope: "global", scope_id: null, enabled: false },
    { scope: "customer", scope_id: 7, enabled: true },
  ];
  assert.equal(resolve(rows, ctx), true);
  rows.push({ scope: "location", scope_id: 3, enabled: false });
  assert.equal(resolve(rows, ctx), false);
  rows.push({ scope: "device", scope_id: 42, enabled: true });
  assert.equal(resolve(rows, ctx), true);
});

test("Zeilen anderer Kunden, Standorte und Geräte zählen nicht", () => {
  const rows = [
    { scope: "customer", scope_id: 8, enabled: true },
    { scope: "device", scope_id: 43, enabled: true },
  ];
  assert.equal(resolve(rows, ctx), false);
});

test("Gerät ohne Standort: Standortregel greift nicht, Kundenregel schon", () => {
  const rows = [{ scope: "location", scope_id: 3, enabled: true }, { scope: "customer", scope_id: 7, enabled: false }];
  assert.equal(resolve(rows, { customerId: 7, locationId: null, deviceId: 42 }), false);
});

test("unbekannte Ebene und kaputte IDs sind harmlos", () => {
  assert.equal(resolve([{ scope: "galaxy", scope_id: 1, enabled: true }], ctx), false);
  assert.equal(resolve([{ scope: "customer", scope_id: "7", enabled: true }], ctx), true);
});

test("auto_remediation ist als geplant markiert, die wirksamen Flags nicht", () => {
  const { FLAGS } = require("./feature-flags");
  assert.equal(FLAGS.auto_remediation.planned, true);
  assert.equal(FLAGS.reboot_command.planned, undefined);
  assert.equal(FLAGS.service_restart_command.planned, undefined);
});
