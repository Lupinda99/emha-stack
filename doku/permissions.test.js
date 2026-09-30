// Tests für permissions.js — die Rechte-Matrix, an der jede RMM-Aktion serverseitig hängt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { permissionsFor, ALL_PERMISSIONS } = require("./permissions");

test("admins können alles (Superuser-Bypass)", () => {
  const p = permissionsFor(["admins"]);
  for (const name of ALL_PERMISSIONS) assert.equal(p.has(name), true, name);
});

test("ohne jede Gruppe: schreiben und Passwörter wie bisher, aber keine RMM-Aktion", () => {
  const p = permissionsFor([]);
  assert.equal(p.has("doku.write"), true);
  assert.equal(p.has("doku.secrets"), true);
  assert.equal(p.has("rmm.view"), true);
  assert.equal(p.has("rmm.command.inventory"), false);
  assert.equal(p.has("rmm.agent.link"), false);
});

test("rmm-operator darf Inventar, Dienst und Zuordnung — nicht Neustart oder Sperren", () => {
  const p = permissionsFor(["rmm-operator"]);
  assert.equal(p.has("rmm.command.inventory"), true);
  assert.equal(p.has("rmm.command.service"), true);
  assert.equal(p.has("rmm.agent.link"), true);
  assert.equal(p.has("rmm.command.reboot"), false);
  assert.equal(p.has("rmm.agent.revoke"), false);
  assert.equal(p.has("rmm.flags.edit"), false);
});

test("rmm-operator darf Alarme quittieren und daraus ein Ticket anlegen (rmm.alerts.ack), die reine Gruppe tool-doku nicht", () => {
  assert.equal(permissionsFor(["rmm-operator"]).has("rmm.alerts.ack"), true);
  assert.equal(permissionsFor(["rmm-admin"]).has("rmm.alerts.ack"), true);
  assert.equal(permissionsFor(["tool-doku"]).has("rmm.alerts.ack"), false);
});

test("rmm-admin darf zusätzlich Neustart, Sperren, Quarantäne, Flags", () => {
  const p = permissionsFor(["rmm-admin"]);
  for (const name of ["rmm.command.reboot", "rmm.agent.revoke", "rmm.agent.quarantine", "rmm.flags.edit", "rmm.checks.edit"])
    assert.equal(p.has(name), true, name);
});

test("doku-readonly nimmt alles Schreibende weg, auch rmm — Ansehen bleibt", () => {
  const p = permissionsFor(["rmm-admin", "doku-readonly"]);
  assert.equal(p.has("doku.write"), false);
  assert.equal(p.has("rmm.command.inventory"), false);
  assert.equal(p.has("rmm.agent.revoke"), false);
  assert.equal(p.has("rmm.view"), true);
  assert.equal(p.has("doku.secrets"), true);
});

test("doku-no-secrets nimmt nur die Passwörter", () => {
  const p = permissionsFor(["rmm-operator", "doku-no-secrets"]);
  assert.equal(p.has("doku.secrets"), false);
  assert.equal(p.has("doku.write"), true);
  assert.equal(p.has("rmm.command.inventory"), true);
});

test("unbekannte Gruppen und kaputte Eingaben sind harmlos", () => {
  assert.equal(permissionsFor(["tool-doku", "irgendwas"]).has("rmm.command.inventory"), false);
  assert.equal(permissionsFor(null).has("doku.write"), true);
});

test("permissionsFromRoles nimmt das Set aus lib/stack-perms.js an (vorher 500 für Nutzer mit Rolle)", () => {
  const { permissionsFromRoles } = require("./permissions");
  const fromSet = permissionsFromRoles(new Set(["doku.write", "rmm.view", "gibt.es.nicht"]));
  assert.ok(fromSet.has("doku.write"));
  assert.ok(fromSet.has("rmm.view"));
  assert.ok(!fromSet.has("gibt.es.nicht"));
  const fromArray = permissionsFromRoles(["rmm.view"]);
  assert.ok(fromArray.has("rmm.view"));
  assert.equal(permissionsFromRoles(undefined).size, 0);
});
