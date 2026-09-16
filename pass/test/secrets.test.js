const test = require("node:test");
const assert = require("node:assert/strict");
const { getDb } = require("../lib/db");
const { createSecret, preview, reveal, listActive, revoke, sweepExpired, MAX_PASSPHRASE_ATTEMPTS, MAX_READS_CAP } = require("../lib/secrets");

function freshDb() {
  return getDb(":memory:");
}

test("createSecret then reveal returns the stored ciphertext exactly once for a single-read link", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  const first = reveal(db, id, undefined);
  assert.equal(first.ok, true);
  assert.equal(first.ciphertext, "ct");
  const second = reveal(db, id, undefined);
  assert.equal(second.ok, false);
  assert.equal(second.reason, "invalid");
});

test("a multi-read link survives until its read budget is exhausted", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 3, createdBy: "a@b.de" });
  assert.equal(reveal(db, id).ok, true);
  assert.equal(reveal(db, id).ok, true);
  assert.equal(reveal(db, id).ok, true);
  assert.equal(reveal(db, id).ok, false);
});

test("maxReads is clamped to the 1..MAX_READS_CAP range", () => {
  const db = freshDb();
  const tooMany = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 999, createdBy: "a@b.de" });
  assert.equal(tooMany.maxReads, MAX_READS_CAP);
  const zero = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 0, createdBy: "a@b.de" });
  assert.equal(zero.maxReads, 1);
});

test("an expired link cannot be revealed and is swept away", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, id);
  assert.equal(reveal(db, id).ok, false);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM secrets").get().c, 0);
});

test("sweepExpired removes only past-due links", () => {
  const db = freshDb();
  const { id: expired } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  const { id: fresh } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, createdBy: "a@b.de" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, expired);
  sweepExpired(db);
  assert.equal(preview(db, expired), null);
  assert.notEqual(preview(db, fresh), null);
});

test("a passphrase-protected link rejects the wrong passphrase and accepts the right one", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, passphrase: "sesam", createdBy: "a@b.de" });
  const wrong = reveal(db, id, "falsch");
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, "wrong_passphrase");
  const right = reveal(db, id, "sesam");
  assert.equal(right.ok, true);
});

test("a passphrase-protected link is deleted after too many wrong attempts", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 5, passphrase: "sesam", createdBy: "a@b.de" });
  for (let i = 0; i < MAX_PASSPHRASE_ATTEMPTS; i++) reveal(db, id, "falsch");
  const afterLimit = reveal(db, id, "sesam");
  assert.equal(afterLimit.ok, false);
  assert.equal(afterLimit.reason, "invalid");
});

test("preview never returns the ciphertext and does not consume a read", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  const p = preview(db, id);
  assert.equal("ciphertext" in p, false);
  assert.equal(reveal(db, id).ok, true); // read budget still intact
});

test("listActive only shows a non-admin their own links", () => {
  const db = freshDb();
  createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "bob@emha.app" });
  const alicesView = listActive(db, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal(alicesView.length, 1);
  assert.equal(alicesView[0].createdBy, "alice@emha.app");
  const adminView = listActive(db, { createdBy: "alice@emha.app", isAdmin: true });
  assert.equal(adminView.length, 2);
});

test("listActive entries never include the ciphertext", () => {
  const db = freshDb();
  createSecret(db, { ciphertext: "top-secret-value", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  const rows = listActive(db, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal("ciphertext" in rows[0], false);
});

test("revoke only allows the creator or an admin", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  const deniedForBob = revoke(db, id, { createdBy: "bob@emha.app", isAdmin: false });
  assert.equal(deniedForBob.ok, false);
  assert.equal(deniedForBob.status, 403);
  const allowedForAdmin = revoke(db, id, { createdBy: "bob@emha.app", isAdmin: true });
  assert.equal(allowedForAdmin.ok, true);
  assert.equal(preview(db, id), null);
});

test("revoking an unknown id returns 404", () => {
  const db = freshDb();
  const result = revoke(db, "does-not-exist", { createdBy: "alice@emha.app", isAdmin: true });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});
