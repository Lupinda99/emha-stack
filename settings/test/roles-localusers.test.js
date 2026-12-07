"use strict";
// Agent 2.9, Abgleich Nr. 32: das Recht „Lokale Benutzer verwalten“ (rmm.localusers.manage) steht im Katalog,
// aber in keiner Vorlage — Vorgabe nur Admins. Damit ordnet es syncCatalog auch keiner bestehenden Rolle zu.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TEMPLATES } = require("../lib/roles");
const { ALL_KEYS, STANDARD_KEYS } = require("@emha/stack-core/stack-perms");

test("rmm.localusers.manage: im Katalog, kein Standardrecht, in keiner Vorlage", () => {
  assert.ok(ALL_KEYS.includes("rmm.localusers.manage"));
  assert.equal(STANDARD_KEYS.includes("rmm.localusers.manage"), false);
  for (const t of TEMPLATES) assert.equal(t.permissions.includes("rmm.localusers.manage"), false, t.name);
  // Die Vollzugriff-Vorlage behält alle übrigen RMM-Rechte.
  const full = TEMPLATES.find((t) => t.name === "Techniker mit RMM-Vollzugriff");
  assert.ok(full.permissions.includes("rmm.script.run"));
  assert.ok(full.permissions.includes("rmm.secrets.backup"));
});
