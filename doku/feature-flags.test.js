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

// --- Notaus (Sicherheitsbericht 1.18, AP-2) -------------------------------------------------

test("agent_commands ist das einzige Flag mit Standard AN", () => {
  const { FLAGS } = require("./feature-flags");
  assert.equal(FLAGS.agent_commands.defaultEnabled, true);
  assert.equal(FLAGS.agent_commands.planned, undefined);
  for (const [name, def] of Object.entries(FLAGS)) {
    if (name !== "agent_commands") assert.notEqual(def.defaultEnabled, true, `${name} darf nicht standardmäßig an sein`);
  }
});

test("ohne Zeile ist der Notaus AN — eine fehlende Zeile darf die Flotte nicht anhalten", () => {
  assert.equal(resolve([], ctx, true), true);
  assert.equal(resolve(null, ctx, true), true);
  // Für alle anderen Flags gilt weiterhin: ohne Zeile aus.
  assert.equal(resolve([], ctx), false);
});

test("Notaus global: eine Zeile hält alles an, eine engere Zeile nimmt einzelne wieder heraus", () => {
  const rows = [{ scope: "global", scope_id: null, enabled: false }];
  assert.equal(resolve(rows, ctx, true), false);
  rows.push({ scope: "customer", scope_id: 7, enabled: true });
  assert.equal(resolve(rows, ctx, true), true);
  // Ein anderer Kunde bleibt angehalten.
  assert.equal(resolve(rows, { customerId: 8, locationId: null, deviceId: 1 }, true), false);
});

test("Notaus je Kunde, Standort und Gerät trifft nur die jeweilige Ebene", () => {
  const perCustomer = [{ scope: "customer", scope_id: 7, enabled: false }];
  assert.equal(resolve(perCustomer, ctx, true), false);
  assert.equal(resolve(perCustomer, { customerId: 9, locationId: 3, deviceId: 42 }, true), true);

  const perLocation = [{ scope: "location", scope_id: 3, enabled: false }];
  assert.equal(resolve(perLocation, ctx, true), false);
  assert.equal(resolve(perLocation, { customerId: 7, locationId: 4, deviceId: 42 }, true), true);

  const perDevice = [{ scope: "device", scope_id: 42, enabled: false }];
  assert.equal(resolve(perDevice, ctx, true), false);
  assert.equal(resolve(perDevice, { customerId: 7, locationId: 3, deviceId: 43 }, true), true);
});
