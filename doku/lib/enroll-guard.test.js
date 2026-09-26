// Freigabe-Quarantäne (Tiefen-Audit A8, P0-5) — der reine Teil; der Datenbankteil steht in
// rmm-enroll-guard-db.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const eg = require("./enroll-guard");

test("Grenzen der Registrierung: 600 je Token, 300 je Quelle (Szenario 5)", () => {
  assert.equal(eg.ENROLL_LIMIT_PER_TOKEN_PER_MINUTE, 600);
  assert.equal(eg.ENROLL_LIMIT_PER_SOURCE_PER_MINUTE, 300);
  assert.ok(eg.PENDING_MAX_PER_PROFILE >= 3000, "ein Rollout mit 3.000 Geräten darf nicht am Deckel hängen");
});

test("429 je Token werden für den Rollout-Fortschritt gezählt", () => {
  const hash = "f".repeat(64);
  assert.equal(eg.rejectedFor(hash), null);
  eg.noteRejected(hash);
  eg.noteRejected(hash);
  assert.equal(eg.rejectedFor(hash).n, 2);
  assert.ok(eg.rejectedFor(hash).lastAt);
});
