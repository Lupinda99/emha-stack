// Schnellaktionen am Gerät: nur anbieten, was wirklich geht — Recht, Agent/Richtlinie, Notaus.
const test = require("node:test");
const assert = require("node:assert/strict");
const { plan, QUICK_ACTIONS } = require("./quick-actions");

const all = () => true;
const byKey = (items) => Object.fromEntries(items.map((i) => [i.key, i]));

test("alles erlaubt: jede Schnellaktion geht, Neustart und Herunterfahren sind als gefährlich markiert", () => {
  const items = byKey(plan({ may: all, remote: { configured: true, installed: true } }));
  assert.equal(Object.keys(items).length, QUICK_ACTIONS.length);
  for (const i of Object.values(items)) assert.equal(i.ok, true, i.key);
  assert.equal(items.reboot.danger, true);
  assert.equal(items.shutdown.danger, true);
  assert.equal(items.services.danger, false);
  assert.equal(items.remote.installed, true);
});

test("ohne Recht: nicht angeboten, mit Grund", () => {
  const items = byKey(plan({ may: (p) => p !== "rmm.command.reboot", remote: { configured: true } }));
  assert.equal(items.reboot.ok, false);
  assert.equal(items.shutdown.ok, false);
  assert.match(items.reboot.reason, /Recht/);
  assert.equal(items.services.ok, true);
});

test("Grund aus der Befehlsprüfung (Feature Flag, Richtlinie, Agent) gewinnt", () => {
  const items = byKey(plan({ may: all, remote: { configured: true }, refusals: { REBOOT: "Neustart ist nicht freigeschaltet.", RUN_SCRIPT: "Die Richtlinie erlaubt das nicht." } }));
  assert.equal(items.reboot.ok, false);
  assert.equal(items.reboot.reason, "Neustart ist nicht freigeschaltet.");
  assert.equal(items.script.reason, "Die Richtlinie erlaubt das nicht.");
  assert.equal(items.shutdown.ok, true);
});

test("Notaus: „alles“ hält jeden Befehl an, „Skripte“ nur Terminal und Skripte", () => {
  const allStop = byKey(plan({ may: all, remote: { configured: true }, halt: { all: true } }));
  assert.equal(allStop.services.ok, false);
  assert.match(allStop.services.reason, /Notaus/);
  const scripts = byKey(plan({ may: all, remote: { configured: true }, halt: { scripts: true } }));
  assert.equal(scripts.terminal.ok, false);
  assert.equal(scripts.script.ok, false);
  assert.equal(scripts.services.ok, true);
  assert.equal(scripts.reboot.ok, true);
});

test("Fernsteuerung: Server nicht eingerichtet oder gesperrt → nicht angeboten", () => {
  assert.equal(byKey(plan({ may: all, remote: { configured: false } })).remote.ok, false);
  const blocked = byKey(plan({ may: all, remote: { configured: true, refusal: "Die Richtlinie sperrt die Fernsteuerung." } })).remote;
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /Richtlinie/);
  assert.equal(byKey(plan({ may: all, remote: { configured: true, installed: false } })).remote.installed, false);
});
