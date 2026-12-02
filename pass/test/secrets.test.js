const test = require("node:test");
const assert = require("node:assert/strict");
const { getDb } = require("../lib/db");
const { createSecret, preview, reveal, listActive, revoke, sweepExpired, validateLabel, statusOf, MAX_PASSPHRASE_ATTEMPTS, MAX_READS_CAP, RETENTION_MS, LABEL_MAX } = require("../lib/secrets");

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

// Re-Audit R4, Paket pass-1: ein abgelaufener Link darf beim naechsten Zugriff (Bot, erneuter
// Linkklick) nicht mehr geloescht werden — sonst verschwindet der Nachweis "wann/ob abgerufen"
// Stunden statt 30 Tage nach Ablauf. reveal()/preview() lehnen weiter ab, die Zeile bleibt stehen.
test("an expired link cannot be revealed, but the row survives for the retention window", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, id);
  assert.equal(reveal(db, id).ok, false);
  assert.equal(preview(db, id), null);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM secrets").get().c, 1, "Zeile bleibt als Nachweis stehen, wird nicht beim Zugriff geloescht");
});

test("sweepExpired keeps a just-expired link (still inside the 30-day retention window)", () => {
  const db = freshDb();
  const { id: expired } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  const { id: fresh } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, createdBy: "a@b.de" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, expired);
  sweepExpired(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM secrets WHERE id = ?").get(expired).c, 1, "gerade abgelaufen, Frist laeuft noch");
  assert.notEqual(preview(db, fresh), null);
});

test("sweepExpired removes a link only after expiry + 30 Tage", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  // Ablauf liegt 30 Tage + 1s zurueck -> Frist ist ueberschritten.
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - RETENTION_MS - 1000, id);
  sweepExpired(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM secrets WHERE id = ?").get(id).c, 0);
});

test("sweepExpired zaehlt die Frist ab dem Abruf, nicht ab dem Ablauf, wenn der Abruf spaeter war", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, createdBy: "a@b.de" });
  reveal(db, id); // setzt consumed_at = jetzt, expires_at liegt 7 Tage in der Zukunft
  // Ablauf faelschlich weit in der Vergangenheit simulieren (falls je consumed_at ignoriert wuerde,
  // wuerde diese Zeile sofort verschwinden statt 30 Tage nach dem tatsaechlichen Abruf).
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - RETENTION_MS - 1000, id);
  sweepExpired(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM secrets WHERE id = ?").get(id).c, 1, "consumed_at ist juenger als expires_at und bestimmt die Frist");
});

test("validateLabel lehnt leer/fehlend/zu lang ab, akzeptiert getrimmt", () => {
  assert.equal(validateLabel(undefined).ok, false);
  assert.equal(validateLabel("").ok, false);
  assert.equal(validateLabel("   ").ok, false);
  assert.equal(validateLabel("a".repeat(LABEL_MAX + 1)).ok, false);
  const ok = validateLabel("  WLAN Musterbau GmbH  ");
  assert.equal(ok.ok, true);
  assert.equal(ok.value, "WLAN Musterbau GmbH");
});

test("statusOf liefert genau eines der fuenf Woerter, in der richtigen Rangfolge", () => {
  const now = Date.now();
  assert.equal(statusOf({ expires_at: now + 1000 }, now), "aktiv");
  assert.equal(statusOf({ expires_at: now - 1000 }, now), "abgelaufen");
  assert.equal(statusOf({ expires_at: now + 1000, consumed_at: now }, now), "abgerufen");
  assert.equal(statusOf({ expires_at: now + 1000, consumed_at: now, destroyed_reason: "passphrase_attempts" }, now), "zerstoert");
  // Widerrufen schlaegt alles andere, auch wenn zusaetzlich schon abgelaufen.
  assert.equal(statusOf({ expires_at: now - 1000, revoked_at: now, consumed_at: now }, now), "widerrufen");
});

test("revoke widerruft statt zu loeschen: Chiffrat weg, Zeile und revoked_by/revoked_at bleiben", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  const result = revoke(db, id, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal(result.ok, true);
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  assert.notEqual(row, undefined, "Zeile bleibt als Nachweis stehen");
  assert.equal(row.ciphertext, null);
  assert.equal(row.iv, null);
  assert.ok(row.revoked_at > 0);
  assert.equal(row.revoked_by, "alice@emha.app");
  assert.equal(preview(db, id), null, "gilt weiter als ungueltig");
});

test("Eigentuemer wird ueber createdByUid ODER createdBy erkannt (E-Mail-Aenderung in Authentik verwaist Links nicht mehr)", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alt@emha.app", createdByUid: "uid-123" });
  // Die E-Mail hat sich in Authentik geaendert; die UID ist stabil geblieben.
  const listByUid = listActive(db, { createdBy: "neu@emha.app", createdByUid: "uid-123", isAdmin: false });
  assert.equal(listByUid.length, 1);
  assert.equal(listByUid[0].id, id);
  const revokeByUid = revoke(db, id, { createdBy: "neu@emha.app", createdByUid: "uid-123", isAdmin: false });
  assert.equal(revokeByUid.ok, true, "Widerruf ueber die UID erlaubt, obwohl die E-Mail nicht mehr passt");
});

test("listActive zeigt Label/Status und filtert optional auf einen Status", () => {
  const db = freshDb();
  const { id: active } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, label: "Kunde A", createdBy: "alice@emha.app" });
  const { id: revoked } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, label: "Kunde B", createdBy: "alice@emha.app" });
  revoke(db, revoked, { createdBy: "alice@emha.app", isAdmin: false });
  const all = listActive(db, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((s) => s.label).sort(), ["Kunde A", "Kunde B"]);
  const onlyActive = listActive(db, { createdBy: "alice@emha.app", isAdmin: false, status: "aktiv" });
  assert.equal(onlyActive.length, 1);
  assert.equal(onlyActive[0].id, active);
  const onlyRevoked = listActive(db, { createdBy: "alice@emha.app", isAdmin: false, status: "widerrufen" });
  assert.equal(onlyRevoked.length, 1);
  assert.equal(onlyRevoked[0].id, revoked);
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

test("revoke auf einen abgerufenen Link liefert 409 und laesst den Nachweis unveraendert", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "7d", maxReads: 1, label: "x", createdBy: "alice@emha.app" });
  reveal(db, id);
  const before = db.prepare("SELECT consumed_at, revoked_at FROM secrets WHERE id = ?").get(id);
  const result = revoke(db, id, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.current, "abgerufen");
  const after = db.prepare("SELECT consumed_at, revoked_at FROM secrets WHERE id = ?").get(id);
  assert.deepEqual(after, before);
});

test("revoke auf abgelaufenen oder bereits widerrufenen Link liefert 409 (Frist wird nicht verlaengert)", () => {
  const db = freshDb();
  const { id: exp } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, label: "x", createdBy: "alice@emha.app" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, exp);
  assert.equal(revoke(db, exp, { createdBy: "alice@emha.app", isAdmin: false }).status, 409);
  const { id: rev } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, label: "x", createdBy: "alice@emha.app" });
  assert.equal(revoke(db, rev, { createdBy: "alice@emha.app", isAdmin: false }).ok, true);
  const first = db.prepare("SELECT revoked_at FROM secrets WHERE id = ?").get(rev).revoked_at;
  assert.equal(revoke(db, rev, { createdBy: "alice@emha.app", isAdmin: false }).status, 409);
  assert.equal(db.prepare("SELECT revoked_at FROM secrets WHERE id = ?").get(rev).revoked_at, first);
});

test("sweepExpired leert das Chiffrat abgelaufener Links sofort, behaelt aber die Zeile", () => {
  const db = freshDb();
  const { id: expired } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@b.de" });
  const { id: fresh } = createSecret(db, { ciphertext: "ct2", iv: "iv2", ttl: "7d", maxReads: 1, createdBy: "a@b.de" });
  db.prepare("UPDATE secrets SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, expired);
  sweepExpired(db);
  const row = db.prepare("SELECT ciphertext, iv FROM secrets WHERE id = ?").get(expired);
  assert.equal(row.ciphertext, null);
  assert.equal(row.iv, null);
  assert.equal(db.prepare("SELECT ciphertext FROM secrets WHERE id = ?").get(fresh).ciphertext, "ct2");
});

test("revoking an unknown id returns 404", () => {
  const db = freshDb();
  const result = revoke(db, "does-not-exist", { createdBy: "alice@emha.app", isAdmin: true });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

// --- Abruf-Nachweis (A7 pass-Bug: letzter Abruf löschte bisher die Zeile ersatzlos) ---

test("a fully consumed link keeps a proof-of-pickup row instead of vanishing", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  reveal(db, id);
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  assert.notEqual(row, undefined); // Zeile existiert weiter statt geloescht zu sein
  assert.equal(row.ciphertext, null); // aber das Chiffrat ist weg
  assert.equal(row.iv, null);
  assert.ok(row.consumed_at > 0);
  assert.equal(row.destroyed_reason, "consumed");
  const listed = listActive(db, { createdBy: "alice@emha.app", isAdmin: false });
  assert.equal(listed.length, 1);
  assert.ok(listed[0].consumedAt > 0);
});

test("a link destroyed by too many wrong passphrases is marked distinctly from a normal pickup", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 5, passphrase: "sesam", createdBy: "alice@emha.app" });
  for (let i = 0; i < MAX_PASSPHRASE_ATTEMPTS; i++) reveal(db, id, "falsch");
  reveal(db, id, "sesam");
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  assert.equal(row.destroyed_reason, "passphrase_attempts");
  assert.ok(row.consumed_at > 0);
});

test("a consumed link cannot be revealed or previewed again even though the row still exists", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "alice@emha.app" });
  reveal(db, id);
  assert.equal(preview(db, id), null);
  assert.equal(reveal(db, id).ok, false);
});

// Exaktes Schema von origin/main (Stand vor diesem Paket): ciphertext/iv NOT NULL, kein
// consumed_at/destroyed_reason. Genau dieses Schema erzeugt jede bislang laufende pass-Instanz.
const LEGACY_SCHEMA_SQL = `
  CREATE TABLE secrets (
    id TEXT PRIMARY KEY,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    max_reads INTEGER NOT NULL,
    read_count INTEGER NOT NULL DEFAULT 0,
    passphrase_hash TEXT,
    passphrase_salt TEXT,
    passphrase_attempts INTEGER NOT NULL DEFAULT 0,
    revoked_at INTEGER,
    created_by TEXT NOT NULL
  );
`;

function withLegacyDbFile(setupRows, fn) {
  const path = require("node:path");
  const os = require("node:os");
  const fs = require("node:fs");
  const Database = require("better-sqlite3");
  const file = path.join(os.tmpdir(), `pass-migrate-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const legacy = new Database(file);
  legacy.exec(LEGACY_SCHEMA_SQL);
  if (setupRows) setupRows(legacy);
  legacy.close();
  try {
    return fn(file);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}-wal`, { force: true });
    fs.rmSync(`${file}-shm`, { force: true });
  }
}

test("getDb rebuilt eine Alt-DB (origin/main-Schema, ciphertext/iv NOT NULL) auf nullable, ohne bestehende Zeilen zu verlieren", () => {
  withLegacyDbFile(
    (legacy) => {
      legacy
        .prepare(
          `INSERT INTO secrets (id, ciphertext, iv, created_at, expires_at, max_reads, read_count, revoked_at, created_by)
           VALUES ('alt-1', 'alte-verschluesselung', 'alte-iv', ?, ?, 1, 0, NULL, 'alice@emha.app')`
        )
        .run(Date.now(), Date.now() + 3600e3);
    },
    (file) => {
      const migrated = getDb(file);
      const cols = migrated.prepare("PRAGMA table_info(secrets)").all();
      const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
      assert.ok(byName.consumed_at);
      assert.ok(byName.destroyed_reason);
      // Der eigentliche Blocker: ciphertext/iv duerfen nach dem Rebuild NICHT mehr NOT NULL sein.
      assert.equal(byName.ciphertext.notnull, 0, "ciphertext muss nullable sein");
      assert.equal(byName.iv.notnull, 0, "iv muss nullable sein");
      // Die bestehende Zeile aus der Alt-DB darf beim Rebuild nicht verloren gehen.
      const row = migrated.prepare("SELECT * FROM secrets WHERE id = ?").get("alt-1");
      assert.ok(row, "bestehende Zeile muss den Rebuild ueberleben");
      assert.equal(row.ciphertext, "alte-verschluesselung");
      assert.equal(row.created_by, "alice@emha.app");
      assert.equal(row.consumed_at, null);
      migrated.close();
    }
  );
});

test("getDb ist beim Rebuild idempotent: ein zweiter Aufruf auf derselben Datei rebuildet nicht nochmal", () => {
  withLegacyDbFile(
    (legacy) => {
      legacy.prepare(`INSERT INTO secrets (id, ciphertext, iv, created_at, expires_at, max_reads, created_by) VALUES ('alt-2', 'x', 'y', ?, ?, 1, 'a@b.de')`).run(Date.now(), Date.now() + 3600e3);
    },
    (file) => {
      const first = getDb(file);
      first.close();
      const second = getDb(file); // zweiter Aufruf auf derselben, schon migrierten Datei
      const cols = second.prepare("PRAGMA table_info(secrets)").all();
      assert.equal(cols.find((c) => c.name === "ciphertext").notnull, 0);
      assert.equal(second.prepare("SELECT COUNT(*) AS c FROM secrets").get().c, 1, "keine Verdopplung/Verlust durch einen zweiten Rebuild-Versuch");
      second.close();
    }
  );
});

// A7-Audit-Review (BLOCKER): reveal() auf einer Alt-DB muss beim letzten Abruf tatsaechlich
// funktionieren -- vorher scheiterte genau dieses UPDATE an der NOT-NULL-Constraint (500).
test("reveal() setzt ciphertext/iv auf einer migrierten Alt-DB erfolgreich auf NULL (der eigentliche Blocker)", () => {
  withLegacyDbFile(
    (legacy) => {
      legacy
        .prepare(
          `INSERT INTO secrets (id, ciphertext, iv, created_at, expires_at, max_reads, read_count, created_by)
           VALUES ('alt-3', 'geheimer-text', 'iv-wert', ?, ?, 1, 0, 'a@b.de')`
        )
        .run(Date.now(), Date.now() + 3600e3);
    },
    (file) => {
      const db = getDb(file);
      const result = reveal(db, "alt-3");
      assert.equal(result.ok, true);
      assert.equal(result.ciphertext, "geheimer-text");
      const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get("alt-3");
      assert.equal(row.ciphertext, null, "letzter Abruf muss das Chiffrat auf NULL setzen koennen, ohne zu werfen");
      assert.equal(row.iv, null);
      assert.ok(row.consumed_at > 0);
      // Ein zweiter Abruf muss wie gewohnt scheitern (bereits konsumiert).
      assert.equal(reveal(db, "alt-3").ok, false);
      db.close();
    }
  );
});

// Audit C17 (2026-12-02): gleiche E-Mail, andere uid → fremder Link.
test("Zeile mit uid: gleiche E-Mail mit anderer uid sieht und widerruft den Link nicht", () => {
  const db = freshDb();
  const { id } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@emha.app", createdByUid: "uid-a" });
  assert.equal(listActive(db, { createdBy: "a@emha.app", createdByUid: "uid-b", isAdmin: false }).length, 0);
  assert.equal(listActive(db, { createdBy: "a@emha.app", isAdmin: false }).length, 0, "ohne uid auch nicht");
  assert.equal(revoke(db, id, { createdBy: "a@emha.app", createdByUid: "uid-b", isAdmin: false }).status, 403);
  assert.equal(revoke(db, id, { createdBy: "a@emha.app", isAdmin: false }).status, 403);
  assert.equal(listActive(db, { createdBy: "x@emha.app", createdByUid: "uid-a", isAdmin: false }).length, 1);
  // Altzeile ohne uid bleibt über die E-Mail erreichbar.
  const { id: legacy } = createSecret(db, { ciphertext: "ct", iv: "iv", ttl: "1h", maxReads: 1, createdBy: "a@emha.app" });
  assert.deepEqual(listActive(db, { createdBy: "a@emha.app", createdByUid: "uid-b", isAdmin: false }).map((s) => s.id), [legacy]);
  assert.equal(revoke(db, legacy, { createdBy: "a@emha.app", createdByUid: "uid-b", isAdmin: false }).ok, true);
});
