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

test("seit dem Agent-Ausbau ist kein Flag mehr nur geplant — auto_remediation wirkt (rmm-monitor.js)", () => {
  const { FLAGS } = require("./feature-flags");
  assert.equal(FLAGS.auto_remediation.planned, undefined);
  assert.equal(FLAGS.reboot_command.planned, undefined);
  assert.equal(FLAGS.service_restart_command.planned, undefined);
});

// --- Notaus (Sicherheitsbericht 1.18, AP-2) -------------------------------------------------

// Der Notaus wird immer mit denselben zwei Sonderregeln aufgelöst — hier einmal gebündelt, damit
// kein Test versehentlich die gewöhnliche Flag-Semantik prüft und sich darüber freut.
const NOTAUS = { fallback: true, veto: true };

// Seit P1-2 (Notaus in Stufen) und P1-3 (Patch-Notbremse) sind es genau drei: agent_commands
// („alles"), automation_commands („nur Skripte und Automatik") und patch_rollout.
const NOTAUS_FLAGS = ["agent_commands", "automation_commands", "patch_rollout"];
test("nur die Notaus-Flags haben Standard AN und Veto", () => {
  const { FLAGS } = require("./feature-flags");
  for (const name of NOTAUS_FLAGS) {
    assert.equal(FLAGS[name].defaultEnabled, true, name);
    assert.equal(FLAGS[name].killSwitch, true, name);
    assert.equal(FLAGS[name].planned, undefined, name);
  }
  for (const [name, def] of Object.entries(FLAGS)) {
    if (NOTAUS_FLAGS.includes(name)) continue;
    assert.notEqual(def.defaultEnabled, true, `${name} darf nicht standardmäßig an sein`);
    assert.notEqual(def.killSwitch, true, `${name} darf kein Veto-Flag sein`);
  }
});

test("ohne Zeile ist der Notaus AN — eine fehlende Zeile darf die Flotte nicht anhalten", () => {
  assert.equal(resolve([], ctx, NOTAUS), true);
  assert.equal(resolve(null, ctx, NOTAUS), true);
  // Für alle anderen Flags gilt weiterhin: ohne Zeile aus.
  assert.equal(resolve([], ctx), false);
});

// Befund A5 (Review 1): ein Notaus ist ein Veto, kein Vorrang.
test("Notaus: ein AUS gewinnt gegen jedes engere AN", () => {
  const rows = [
    { scope: "global", scope_id: null, enabled: false },
    { scope: "customer", scope_id: 7, enabled: true },
    { scope: "location", scope_id: 3, enabled: true },
    { scope: "device", scope_id: 42, enabled: true },
  ];
  assert.equal(resolve(rows, ctx, NOTAUS), false);
  // … auf jeder Ebene einzeln.
  for (const veto of [
    { scope: "customer", scope_id: 7, enabled: false },
    { scope: "location", scope_id: 3, enabled: false },
    { scope: "device", scope_id: 42, enabled: false },
  ]) {
    assert.equal(resolve([{ scope: "global", scope_id: null, enabled: true }, veto], ctx, NOTAUS), false, veto.scope);
  }
  // Ohne die Veto-Regel (gewöhnliches Flag) gewinnt weiterhin die spezifischste Ebene.
  assert.equal(resolve(rows, ctx, { fallback: true }), true);
});

test("Notaus je Kunde, Standort und Gerät trifft nur die jeweilige Ebene", () => {
  const perCustomer = [{ scope: "customer", scope_id: 7, enabled: false }];
  assert.equal(resolve(perCustomer, ctx, NOTAUS), false);
  assert.equal(resolve(perCustomer, { customerId: 9, locationId: 3, deviceId: 42 }, NOTAUS), true);

  const perLocation = [{ scope: "location", scope_id: 3, enabled: false }];
  assert.equal(resolve(perLocation, ctx, NOTAUS), false);
  assert.equal(resolve(perLocation, { customerId: 7, locationId: 4, deviceId: 42 }, NOTAUS), true);

  const perDevice = [{ scope: "device", scope_id: 42, enabled: false }];
  assert.equal(resolve(perDevice, ctx, NOTAUS), false);
  assert.equal(resolve(perDevice, { customerId: 7, locationId: 3, deviceId: 43 }, NOTAUS), true);
});

// Befund A8 (Review 1): Number(null) === Number(null) ist 0 === 0.
test("eine Ebenen-Zeile ohne scope_id passt auf nichts — auch nicht auf Kunde 0", () => {
  for (const scope of ["customer", "location", "device"]) {
    const rows = [{ scope: "global", scope_id: null, enabled: true }, { scope, scope_id: null, enabled: false }];
    // Kontext ohne Kunde/Standort/Gerät: früher schlug die NULL-Kundenzeile die globale.
    assert.equal(resolve(rows, { customerId: null, locationId: null, deviceId: null }, NOTAUS), true, scope);
    assert.equal(resolve(rows, {}, NOTAUS), true, scope);
    assert.equal(resolve(rows, ctx, NOTAUS), true, scope);
  }
  // Kunde 0 gibt es nicht (SERIAL beginnt bei 1), aber die Regel soll auch dafür halten.
  assert.equal(resolve([{ scope: "customer", scope_id: null, enabled: false }], { customerId: 0 }, NOTAUS), true);
  // Umgekehrt: eine echte Zeile für Kunde 7 trifft weiterhin.
  assert.equal(resolve([{ scope: "customer", scope_id: 7, enabled: false }], ctx, NOTAUS), false);
});

test("offSentence: deutscher Satz mit Namen statt internem Schlüssel (Live-Check B10)", () => {
  const { offSentence } = require("./feature-flags");
  const s = offSentence("reboot_command");
  assert.match(s, /^„Neustart-Befehl“ ist für dieses Gerät nicht freigeschaltet/);
  assert.doesNotMatch(s, /reboot_command/);
  assert.equal(offSentence("patch_rollout"), "Patch-Ausrollung ist angehalten (Notbremse).");
  assert.match(offSentence("gibt_es_nicht"), /^Diese Funktion ist/);
});
