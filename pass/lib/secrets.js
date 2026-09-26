// Business logic for the Einmal-Geheimnis-Link, separated from server.js so it can be
// unit-tested against a throwaway SQLite file instead of a running Express app.
const crypto = require("crypto");

const TTL_MS = { "1h": 3600e3, "1d": 24 * 3600e3, "7d": 7 * 24 * 3600e3 };
const MAX_READS_CAP = 20;
// The share link's 192-bit id is already unguessable, but a passphrase adds a second, much
// weaker secret with no throttling of its own — same reasoning and same cap as share/server.js's
// MAX_PASSWORD_ATTEMPTS. Once tripped, the secret is gone (same as expired) rather than staying
// visibly "alive" for further guesses.
const MAX_PASSPHRASE_ATTEMPTS = 10;

function hashPassphrase(passphrase) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(passphrase, salt, 64);
  return { hash: hash.toString("hex"), salt: salt.toString("hex") };
}
function verifyPassphrase(passphrase, row) {
  if (!row.passphrase_hash) return true;
  if (!passphrase) return false;
  const hash = crypto.scryptSync(passphrase, Buffer.from(row.passphrase_salt, "hex"), 64);
  const stored = Buffer.from(row.passphrase_hash, "hex");
  return hash.length === stored.length && crypto.timingSafeEqual(hash, stored);
}

function createSecret(db, { ciphertext, iv, ttl, maxReads, passphrase, createdBy }) {
  const ttlMs = TTL_MS[ttl] || TTL_MS["1d"];
  const reads = Math.min(Math.max(Number(maxReads) || 1, 1), MAX_READS_CAP);
  const id = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  const { hash, salt } = passphrase ? hashPassphrase(passphrase) : { hash: null, salt: null };
  db.prepare(
    `INSERT INTO secrets (id, ciphertext, iv, created_at, expires_at, max_reads, passphrase_hash, passphrase_salt, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, ciphertext, iv, now, now + ttlMs, reads, hash, salt, createdBy);
  return { id, expiresAt: now + ttlMs, maxReads: reads, hasPassphrase: !!passphrase };
}

function findValid(db, id) {
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  if (!row) return null;
  if (row.revoked_at || row.expires_at <= Date.now()) {
    db.prepare("DELETE FROM secrets WHERE id = ?").run(id);
    return null;
  }
  // Bereits abgerufen oder durch zu viele falsche Passphrasen zerstoert: das Chiffrat ist schon
  // geloescht (siehe reveal()), die Zeile bleibt nur noch als Abruf-Nachweis fuer den Ersteller
  // stehen — fuer jeden anderen Aufruf verhaelt sich das wie "nicht mehr gueltig".
  if (row.consumed_at) return null;
  return row;
}

// Just enough to render the confirmation page (never the ciphertext) — deliberately separate
// from reveal() so a link preview bot (Teams/Outlook/Slack unfurling) fetching this GET can never
// consume a read or leak the secret.
function preview(db, id) {
  const row = findValid(db, id);
  if (!row) return null;
  return { hasPassphrase: !!row.passphrase_hash, expiresAt: row.expires_at };
}

function reveal(db, id, passphrase) {
  const row = findValid(db, id);
  if (!row) return { ok: false, reason: "invalid" };
  if (row.passphrase_hash && row.passphrase_attempts >= MAX_PASSPHRASE_ATTEMPTS) {
    // Zerstoert, aber nicht geloescht: der Ersteller sieht in "Meine Links" spaeter, dass zu oft
    // eine falsche Passphrase versucht wurde, statt dass der Link kommentarlos verschwindet.
    db.prepare("UPDATE secrets SET ciphertext = NULL, iv = NULL, consumed_at = ?, destroyed_reason = 'passphrase_attempts' WHERE id = ?").run(Date.now(), id);
    return { ok: false, reason: "invalid" };
  }
  if (!verifyPassphrase(passphrase, row)) {
    db.prepare("UPDATE secrets SET passphrase_attempts = passphrase_attempts + 1 WHERE id = ?").run(id);
    return { ok: false, reason: "wrong_passphrase" };
  }
  const newCount = row.read_count + 1;
  if (newCount >= row.max_reads) {
    // Letzter Abruf: Chiffrat weg (nichts mehr zu entschluesseln), aber die Zeile bleibt als
    // Nachweis stehen ("wann wurde abgerufen") bis zum natuerlichen Ablauf, statt sie sofort zu
    // loeschen — sonst gibt es gegenueber dem Kunden keinen Nachweis, dass abgerufen wurde.
    db.prepare("UPDATE secrets SET ciphertext = NULL, iv = NULL, read_count = ?, consumed_at = ?, destroyed_reason = 'consumed' WHERE id = ?").run(newCount, Date.now(), id);
  } else {
    db.prepare("UPDATE secrets SET read_count = ? WHERE id = ?").run(newCount, id);
  }
  return { ok: true, ciphertext: row.ciphertext, iv: row.iv };
}

function listActive(db, { createdBy, isAdmin }) {
  const rows = isAdmin
    ? db.prepare("SELECT * FROM secrets WHERE expires_at > ? ORDER BY created_at DESC").all(Date.now())
    : db.prepare("SELECT * FROM secrets WHERE expires_at > ? AND created_by = ? ORDER BY created_at DESC").all(Date.now(), createdBy);
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    maxReads: r.max_reads,
    readCount: r.read_count,
    hasPassphrase: !!r.passphrase_hash,
    createdBy: r.created_by,
    consumedAt: r.consumed_at || null,
    destroyedReason: r.destroyed_reason || null,
  }));
}

function revoke(db, id, { createdBy, isAdmin }) {
  const row = db.prepare("SELECT created_by FROM secrets WHERE id = ?").get(id);
  if (!row) return { ok: false, status: 404 };
  if (!isAdmin && row.created_by !== createdBy) return { ok: false, status: 403 };
  db.prepare("DELETE FROM secrets WHERE id = ?").run(id);
  return { ok: true };
}

function sweepExpired(db) {
  db.prepare("DELETE FROM secrets WHERE expires_at <= ?").run(Date.now());
}

module.exports = { TTL_MS, MAX_READS_CAP, MAX_PASSPHRASE_ATTEMPTS, createSecret, preview, reveal, listActive, revoke, sweepExpired };
