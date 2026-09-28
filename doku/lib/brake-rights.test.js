"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { killSwitchRightsNeeded, missingRight } = require("./brake-rights");

const has = (...rights) => (r) => rights.includes(r);

test("Patch-Notbremse: ziehen mit Freigaberecht ODER Funktionsschalter, lösen nur mit „Notaus lösen“", () => {
  const pull = killSwitchRightsNeeded({ flag: "patch_rollout", killSwitch: true, release: false });
  const release = killSwitchRightsNeeded({ flag: "patch_rollout", killSwitch: true, release: true });
  assert.equal(missingRight(pull, has("rmm.patch.approve")), null);
  assert.equal(missingRight(pull, has("rmm.flags.edit")), null);
  assert.equal(missingRight(pull, has("rmm.view")), "rmm.flags.edit");
  assert.equal(missingRight(release, has("rmm.patch.approve")), "rmm.notaus.loesen");
  assert.equal(missingRight(release, has("rmm.flags.edit")), "rmm.notaus.loesen");
  assert.equal(missingRight(release, has("rmm.patch.approve", "rmm.notaus.loesen")), null);
});
test("Andere Notaus-Schalter: nur Funktionsschalter-Recht, Lösen mit „Notaus lösen“", () => {
  const pull = killSwitchRightsNeeded({ flag: "agent_commands", killSwitch: true, release: false });
  assert.equal(missingRight(pull, has("rmm.patch.approve")), "rmm.flags.edit");
  const release = killSwitchRightsNeeded({ flag: "agent_commands", killSwitch: true, release: true });
  assert.equal(missingRight(release, has("rmm.flags.edit")), "rmm.notaus.loesen");
  const plain = killSwitchRightsNeeded({ flag: "reboot_command", killSwitch: false, release: true });
  assert.equal(missingRight(plain, has("rmm.flags.edit")), null);
});
