// Tests für command-state.js — Katalog, Zustandsautomat, Versionsvergleich.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cs = require("./command-state");

test("Zustandsübergänge folgen Kap. 103", () => {
  assert.equal(cs.canTransition("queued", "delivered"), true);
  assert.equal(cs.canTransition("delivered", "running"), true);
  assert.equal(cs.canTransition("delivered", "success"), true); // schneller Befehl ohne running
  assert.equal(cs.canTransition("running", "success"), true);
  assert.equal(cs.canTransition("running", "failed"), true);
  assert.equal(cs.canTransition("success", "running"), false);  // abgeschlossen ist final
  assert.equal(cs.canTransition("expired", "delivered"), false);
  assert.equal(cs.canTransition("queued", "cancelled"), true);
  assert.equal(cs.canTransition("running", "cancelled"), false); // läuft schon
  assert.equal(cs.canTransition("nonsense", "success"), false);
});

test("Parameter werden gegen den Katalog geprüft", () => {
  assert.equal(cs.validateParams("REBOOT", {}), null);
  assert.equal(cs.validateParams("RUN_INVENTORY", undefined), null);
  assert.equal(cs.validateParams("RESTART_SERVICE", { service: "Spooler" }), null);
  assert.match(cs.validateParams("RESTART_SERVICE", {}), /service/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "a; b" }), /Dienstname/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "Spooler", extra: 1 }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("REBOOT", { force: true }), /Unbekannter Parameter/);
  assert.match(cs.validateParams("RUN_POWERSHELL", {}), /Unbekannter Befehlstyp/);
  assert.match(cs.validateParams("RESTART_SERVICE", { service: "x".repeat(81) }), /Dienstname/);
});

test("Versionsvergleich ist numerisch, nicht alphabetisch", () => {
  assert.equal(cs.compareVersions("1.10.0", "1.9.2"), 1);
  assert.equal(cs.compareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(cs.compareVersions("1.2", "1.2.1"), -1);
});

test("Versionsstatus nach Kap. 153", () => {
  const m = { current_version: "1.5.0", recommended_version: "1.4.0", minimum_version: "1.2.0" };
  assert.equal(cs.versionStatus("1.5.0", m), "current");
  assert.equal(cs.versionStatus("1.6.0", m), "current");
  assert.equal(cs.versionStatus("1.4.2", m), "update_available");
  assert.equal(cs.versionStatus("1.3.0", m), "outdated");
  assert.equal(cs.versionStatus("1.1.9", m), "unsupported");
  assert.equal(cs.versionStatus("", m), "unsupported");
});

test("leere Matrix (frisch migriert) nennt jede Version current statt alles zu blockieren", () => {
  assert.equal(cs.versionStatus("1.3.0", { current_version: "", recommended_version: "", minimum_version: "1.0.0" }), "current");
});
