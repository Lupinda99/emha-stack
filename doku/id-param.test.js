// Tests für id-param.js — die zentrale Prüfung numerischer Pfad-Parameter.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isValidId, skipsIdCheck, idParam, MAX_PG_INTEGER } = require("./id-param");

test("positive Ganzzahlen im INTEGER-Bereich sind gültig", () => {
  for (const v of ["1", "42", "2147483647", String(MAX_PG_INTEGER)]) assert.equal(isValidId(v), true, v);
});

test("alles, was Postgres nicht als integer nimmt oder das Frontend nie schickt, ist ungültig", () => {
  for (const v of ["abc", "", "0", "-1", "007", "1.5", "1e3", " 7", "7 ", "2147483648", "99999999999", "undefined", "null"]) {
    assert.equal(isValidId(v), false, JSON.stringify(v));
  }
  assert.equal(isValidId(7), false, "nur Strings aus dem Pfad");
  assert.equal(isValidId(undefined), false);
});

test("UUID-Routen der Befehlsverwaltung und die Agent-API werden übersprungen", () => {
  assert.equal(skipsIdCheck("/api/commands/8b1c2d3e-0000-4000-8000-000000000000/cancel"), true);
  assert.equal(skipsIdCheck("/api/agent/v1/commands/8b1c2d3e/result"), true);
  assert.equal(skipsIdCheck("/api/customers/12/locations"), false);
  assert.equal(skipsIdCheck("/api/agents/12/commands"), false);
  assert.equal(skipsIdCheck(undefined), false);
});

function run(path, value) {
  let status = null, body = null, nexted = false;
  const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
  idParam({ path }, res, () => { nexted = true; }, value);
  return { status, body, nexted };
}

test("Middleware: gültige ID geht durch, ungültige endet als 400 mit Meldung", () => {
  assert.deepEqual(run("/api/customers/12", "12"), { status: null, body: null, nexted: true });
  assert.deepEqual(run("/api/customers/abc", "abc"), { status: 400, body: { error: "Ungültige ID" }, nexted: false });
});

test("Middleware: auf UUID-Routen entscheidet die Route selbst", () => {
  assert.equal(run("/api/commands/not-a-number/cancel", "not-a-number").nexted, true);
});

test("Skriptbibliothek nutzt Slug-IDs und wird übersprungen (Befund A1, Durchklick 2026-09-30)", () => {
  assert.equal(skipsIdCheck("/api/rmm/script-library/disk-cleanup"), true);
  assert.equal(skipsIdCheck("/api/rmm/script-library/disk-cleanup/adopt"), true);
  assert.equal(run("/api/rmm/script-library/disk-cleanup", "disk-cleanup").nexted, true);
  assert.equal(skipsIdCheck("/api/rmm/scripts/12"), false);
});
