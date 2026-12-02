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
// Re-Audit R4, Paket pass-1: der Abruf-/Widerruf-Nachweis muss belegbar bleiben, auch nachdem der
// Link selbst laengst abgelaufen ist -- 30 Tage ab dem SPAETESTEN der drei Zeitpunkte (Ablauf,
// Abruf, Widerruf), nicht ab dem Ablauf allein (ein am letzten Gueltigkeitstag abgerufener Link
// haette sonst kaum mehr Nachweiszeit als gar keine).
const RETENTION_MS = 30 * 24 * 3600e3;
const LABEL_MAX = 120;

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

// Eigener, ablehnender Schritt vor dem Persistieren (Bauregel 16) -- kein stilles Abschneiden.
// Leer/nur Leerzeichen ist wie fehlend: der Aufrufer (server.js) verlangt das Label im UI, hier
// gilt dieselbe Regel serverseitig, egal welcher Client den Aufruf schickt.
function validateLabel(label) {
  if (typeof label !== "string") return { ok: false, error: "Bezeichnung fehlt." };
  const trimmed = label.trim();
  if (!trimmed) return { ok: false, error: "Bezeichnung fehlt." };
  if (trimmed.length > LABEL_MAX) return { ok: false, error: `Bezeichnung ist zu lang (höchstens ${LABEL_MAX} Zeichen).` };
  return { ok: true, value: trimmed };
}

function createSecret(db, { ciphertext, iv, ttl, maxReads, passphrase, label, createdBy, createdByUid }) {
  const ttlMs = TTL_MS[ttl] || TTL_MS["1d"];
  const reads = Math.min(Math.max(Number(maxReads) || 1, 1), MAX_READS_CAP);
  const id = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  const { hash, salt } = passphrase ? hashPassphrase(passphrase) : { hash: null, salt: null };
  db.prepare(
    `INSERT INTO secrets (id, ciphertext, iv, created_at, expires_at, max_reads, passphrase_hash, passphrase_salt, label, created_by, created_by_uid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, ciphertext, iv, now, now + ttlMs, reads, hash, salt, label || null, createdBy, createdByUid || null);
  return { id, expiresAt: now + ttlMs, maxReads: reads, hasPassphrase: !!passphrase };
}

function findValid(db, id) {
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  if (!row) return null;
  // Ungueltig heisst hier NIE mehr "loeschen" (Re-Audit R4, Paket pass-1): ein abgelaufener oder
  // widerrufener Link soll als Nachweis liegen bleiben, bis sweepExpired() nach der 30-Tage-Frist
  // aufraeumt -- vorher zerstoerte schon der naechste Aufruf (Bot, erneuter Linkklick) die Zeile,
  // lange bevor die Frist ueberhaupt begann.
  if (row.revoked_at || row.expires_at <= Date.now()) return null;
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

// Status als Wort statt nur als Farbe (Playbook: "Status nie nur per Farbe"). Reihenfolge der
// Prüfung ist die Rangfolge: widerrufen schlägt "auch abgelaufen", zerstört (zu viele falsche
// Passphrasen) ist von einem normalen Abruf unterscheidbar.
function statusOf(row, now) {
  if (row.revoked_at) return "widerrufen";
  if (row.destroyed_reason === "passphrase_attempts") return "zerstoert";
  if (row.consumed_at) return "abgerufen";
  if (row.expires_at <= now) return "abgelaufen";
  return "aktiv";
}

// "Meine Links" -- trotz des Funktionsnamens (unveraendert, um Testaufrufer nicht anzufassen)
// zeigt das seit Paket pass-1 auch nicht mehr aktive Zeilen: alles, was sweepExpired() noch nicht
// nach Ablauf der 30-Tage-Frist geloescht hat, inklusive abgelaufen/abgerufen/widerrufen/zerstört
// -- genau der Nachweis, den das Paket verlangt. `status` filtert optional auf eines der fünf
// Wörter oben.
function listActive(db, { createdBy, createdByUid, isAdmin, status } = {}) {
  // "Eigen" heisst E-Mail ODER UID (Re-Audit R4, Paket pass-1, server.js:97-Bug): ohne die UID
  // verwaisen die eigenen Links, sobald sich die Adresse in Authentik aendert -- alte Zeilen (vor
  // diesem Paket) haben nur die E-Mail, neue tragen beides.
  // Audit C17 (2026-12-02): eine Zeile MIT uid gehört nur dieser uid — die E-Mail zählt nur noch
  // für Altzeilen ohne uid. Sonst sah (und widerrief) jemand mit gleicher oder umgestellter
  // E-Mail-Adresse fremde Links.
  const rows = isAdmin
    ? db.prepare("SELECT * FROM secrets ORDER BY created_at DESC").all()
    : createdByUid
      ? db.prepare("SELECT * FROM secrets WHERE (created_by_uid IS NULL AND created_by = ?) OR created_by_uid = ? ORDER BY created_at DESC").all(createdBy, createdByUid)
      : db.prepare("SELECT * FROM secrets WHERE created_by_uid IS NULL AND created_by = ? ORDER BY created_at DESC").all(createdBy);
  const now = Date.now();
  const mapped = rows.map((r) => ({
    id: r.id,
    label: r.label || null,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    maxReads: r.max_reads,
    readCount: r.read_count,
    hasPassphrase: !!r.passphrase_hash,
    createdBy: r.created_by,
    createdByUid: r.created_by_uid || null,
    consumedAt: r.consumed_at || null,
    revokedAt: r.revoked_at || null,
    revokedBy: r.revoked_by || null,
    destroyedReason: r.destroyed_reason || null,
    status: statusOf(r, now),
  }));
  return status ? mapped.filter((s) => s.status === status) : mapped;
}

function revoke(db, id, { createdBy, createdByUid, isAdmin }) {
  const row = db.prepare("SELECT * FROM secrets WHERE id = ?").get(id);
  if (!row) return { ok: false, status: 404 };
  const isOwner = row.created_by_uid ? !!createdByUid && row.created_by_uid === createdByUid : row.created_by === createdBy;
  if (!isAdmin && !isOwner) return { ok: false, status: 403 };
  // Nur ein aktiver Link laesst sich widerrufen (Re-Audit S4): sonst ueberschriebe ein Aufruf auf
  // einen abgerufenen Link den Nachweis mit "widerrufen" (statusOf rangiert revoked vor consumed)
  // und verlaengerte bei jedem Aufruf die 30-Tage-Frist.
  const current = statusOf(row, Date.now());
  if (current !== "aktiv") return { ok: false, status: 409, current };
  // Widerrufen ist seit Paket pass-1 kein DELETE mehr: das Chiffrat verschwindet (nichts mehr
  // abzurufen), aber die Zeile bleibt als Nachweis stehen -- wer widerrufen hat (revoked_by kann
  // vom Ersteller abweichen: ein Admin mit pass.fremde-verwalten) und wann.
  db.prepare("UPDATE secrets SET ciphertext = NULL, iv = NULL, revoked_at = ?, revoked_by = ? WHERE id = ?").run(Date.now(), createdBy, id);
  return { ok: true };
}

// Loescht erst 30 Tage NACH dem spaetesten der drei Zeitpunkte (Ablauf, Abruf, Widerruf) statt
// sofort nach Ablauf -- vorher verschwand der Abruf-/Widerruf-Nachweis fuer die Vertragslaufzeit
// (bis 7 Tage) mit dem naechsten Sweep-Lauf (alle 10 Minuten), oft binnen Stunden. MAX(...) ist
// hier die SKALARE SQLite-Funktion (mehrere Argumente = groesster Wert), nicht die Aggregatform.
function sweepExpired(db) {
  const now = Date.now();
  // Abgelaufene, nie (vollstaendig) abgerufene Links: Chiffrat sofort leeren (Datensparsamkeit,
  // Backups), die Nachweis-Metadaten bleiben die 30 Tage stehen.
  db.prepare("UPDATE secrets SET ciphertext = NULL, iv = NULL WHERE expires_at <= ? AND ciphertext IS NOT NULL").run(now);
  db.prepare(
    `DELETE FROM secrets
      WHERE MAX(expires_at, COALESCE(consumed_at, 0), COALESCE(revoked_at, 0)) + ? <= ?`
  ).run(RETENTION_MS, now);
}

module.exports = { TTL_MS, MAX_READS_CAP, MAX_PASSPHRASE_ATTEMPTS, RETENTION_MS, LABEL_MAX, validateLabel, createSecret, preview, reveal, listActive, statusOf, revoke, sweepExpired };
