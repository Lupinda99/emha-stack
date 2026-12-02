// C18 (Audit-Nachprüfung 2026-12-02): Rollen hängen am exakten Benutzernamen. Die Spalte
// user_roles.username ist COLLATE NOCASE — ohne ausdrücklichen BINARY-Vergleich erbte ein Konto
// „TECHNIKER1" alle Rollen (inkl. rmm.*) von „techniker1". Bestehende Zuordnungen bleiben unverändert
// wirksam, solange der Name exakt passt (so schreibt sie die Oberfläche: Authentik-Benutzername).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { openDb } = require("../lib/db");
const R = require("../lib/roles");

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-roles-exact-"));
  return openDb(path.join(dir, "settings.sqlite"));
}

test("Groß/klein-Variante eines Benutzernamens erbt keine Rolle", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  const tech = R.listRoles(db).find((r) => !r.isDefault && r.permissions.some((k) => k.startsWith("rmm.")));
  assert.ok(tech, "Vorlage mit rmm.*-Rechten vorhanden");
  R.setUserRoles(db, "techniker1", [tech.id]);

  const own = R.effectivePermissions(db, "techniker1");
  assert.equal(own.source, "rollen");
  assert.deepEqual(own.roles, [tech.name]);

  for (const variant of ["TECHNIKER1", "Techniker1", "tEchniker1"]) {
    const eff = R.effectivePermissions(db, variant);
    assert.equal(eff.source, "standard", variant);
    assert.deepEqual(eff.roles, [], variant);
    assert.deepEqual(R.rolesOfUser(db, variant), [], variant);
  }
});

test("assignments() liefert die Zuordnung unter dem exakten Namen", () => {
  const db = tmpDb();
  R.ensureRolesSchema(db);
  const role = R.listRoles(db).find((r) => !r.isDefault);
  R.setUserRoles(db, "M.Muster", [role.id]);
  const a = R.assignments(db);
  assert.deepEqual(a["M.Muster"], [role.id]);
  assert.equal(a["m.muster"], undefined);
  assert.deepEqual(R.effectivePermissions(db, "M.Muster").roles, [role.name]);
});
