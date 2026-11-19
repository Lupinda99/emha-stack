"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { packageAvailability } = require("./rmm/package-availability");

const deps = { decrypt: (r) => r.token_enc, isEnrollmentToken: (t) => t.startsWith("emha_") };

test("Token im gültigen Format: Paket verfügbar", () => {
  assert.deepEqual(packageAvailability({ token_enc: "emha_abc" }, deps), { package_available: true, package_reason: "" });
});
test("Token ohne emha_-Präfix (Demo-Altbestand, Profil 26): kein Paket, mit Grund", () => {
  const r = packageAvailability({ token_enc: "alt-token" }, deps);
  assert.equal(r.package_available, false);
  assert.match(r.package_reason, /Format/);
});
test("kein gespeicherter Token oder nicht entschlüsselbar: kein Paket, mit Grund", () => {
  assert.equal(packageAvailability({ token_enc: "" }, deps).package_available, false);
  const r = packageAvailability({ token_enc: "x" }, { ...deps, decrypt: () => { throw new Error("bad"); } });
  assert.equal(r.package_available, false);
  assert.match(r.package_reason, /nicht lesen/);
});
