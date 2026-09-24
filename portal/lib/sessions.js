// Sitzungsverwaltung (Spec §2.4). Der Cookie-Wert ist die Sitzungskennung im Klartext -- die
// Datenbank kennt nur ihren SHA-256-Hash, wie beim Anmelde-Token.
"use strict";
const { randomToken, sha256Hex } = require("./tokens");

const IDLE_MS = 3 * 24 * 60 * 60 * 1000; // 3 Tage Inaktivität
const ABSOLUTE_MS = 14 * 24 * 60 * 60 * 1000; // 14 Tage Höchstdauer

// Neue Sitzung, gebunden an (contactId, customerId, emailHash). Löscht zuerst eine evtl.
// vorhandene, gültige Sitzung DESSELBEN Browsers (Rotation, Spec §2.4: "alte Sitzungen desselben
// Browsers werden gelöscht") -- der Aufrufer übergibt dafür den bisherigen Cookie-Wert, falls einer
// mitkam.
function createSession(db, { contactId, customerId, emailHash, previousCookie }, now = Date.now()) {
  if (previousCookie) {
    db.prepare("DELETE FROM sessions WHERE hash = ?").run(sha256Hex(previousCookie));
  }
  const cookie = randomToken();
  const csrfToken = randomToken();
  db.prepare(
    `INSERT INTO sessions (hash, contact_id, customer_id, email_hash, csrf_token, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(sha256Hex(cookie), contactId, customerId, emailHash, csrfToken, now, now, now + ABSOLUTE_MS);
  return { cookie, csrfToken };
}

// {session} bei einer gültigen, noch aktiven Sitzung, sonst null. Prüft NUR die Sitzung selbst
// (Laufzeit) -- der Live-Check beim Kundenstamm (lib/customers-client.js) ist Sache des Aufrufers,
// bei JEDER Anfrage, ohne Zwischenspeicher (Spec §2.4).
function findByCookie(db, cookie, now = Date.now()) {
  if (!cookie) return null;
  const row = db.prepare("SELECT * FROM sessions WHERE hash = ?").get(sha256Hex(cookie));
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return null;
  }
  if (now - row.last_seen_at > IDLE_MS) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return null;
  }
  return row;
}

function touch(db, id, now = Date.now()) {
  db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, id);
}

function destroyByCookie(db, cookie) {
  if (!cookie) return;
  db.prepare("DELETE FROM sessions WHERE hash = ?").run(sha256Hex(cookie));
}

function destroyAllForContact(db, contactId) {
  db.prepare("DELETE FROM sessions WHERE contact_id = ?").run(contactId);
}

function purgeExpired(db, now = Date.now()) {
  db.prepare("DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?").run(now, now - IDLE_MS);
}

module.exports = { createSession, findByCookie, touch, destroyByCookie, destroyAllForContact, purgeExpired, IDLE_MS, ABSOLUTE_MS };
