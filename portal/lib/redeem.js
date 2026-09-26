// Vorschau und Einlösen eines Anmelde-Tokens (Spec §2.1 Punkt 5, §2.2). Zwei getrennte Schritte,
// beide per POST (der Token steht im Rumpf, nie in einer URL/einem Query-Parameter -- Spec §2.1
// Punkt 4, "Token nie im Pfad"):
//   preview() liest nur, verbraucht nichts -- die Bestätigungsseite zeigt "Anmelden als …".
//   consume() verbraucht GENAU EINMAL (die UPDATE-Zeile unten trifft höchstens eine Zeile) und
//             bestätigt den Kontakt noch einmal live beim Kundenstamm, bevor er als gültig gilt.
"use strict";
const crypto = require("crypto");
const { sha256Hex } = require("./tokens");
const customersClient = require("./customers-client");

function findUnusedToken(db, token, now = Date.now()) {
  if (!token || typeof token !== "string" || token.length > 500) return null;
  return db.prepare("SELECT * FROM login_tokens WHERE hash = ? AND used_at IS NULL AND expires_at > ?").get(sha256Hex(token), now) || null;
}

// Browserbindung (Re-Audit R2, Paket R-P1): ein Link, der über POST /api/login angefordert wurde,
// trägt den Hash der Nonce aus dem Cookie des anfragenden Browsers. Öffnet ihn ein anderer Browser
// (weitergeleitete oder abgefangene Mail), gilt er dort nicht — und wird dabei NICHT verbraucht.
// `browserNonce` ist der Cookie-Wert (oder null).
function browserMatches(row, browserNonce) {
  if (!row.browser_hash) return true;
  const got = browserNonce ? sha256Hex(String(browserNonce)) : "";
  return got.length === row.browser_hash.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(row.browser_hash));
}

// {ok:false} für jede Form von "ungültig" (unbekannt/abgelaufen/schon benutzt/nicht mehr
// berechtigt) -- absichtlich EIN Ergebnis für all das, siehe Spec §2.2 "Fehlerbild".
// {ok:false, unavailable:true} nur, wenn der Kundenstamm nicht erreichbar war (503, nicht 401).
async function preview(db, token, now = Date.now(), { browserNonce = null } = {}) {
  const row = findUnusedToken(db, token, now);
  if (!row) return { ok: false };
  if (!browserMatches(row, browserNonce)) return { ok: false, otherBrowser: true };
  const live = await customersClient.liveContact(row.contact_id);
  if (!live.ok) return { ok: false, unavailable: live.reason !== "nicht-gefunden" };
  if (live.contact.customerId !== row.customer_id || live.contact.emailHash !== row.email_hash) return { ok: false };
  return { ok: true, name: live.contact.name, customerName: (live.contact.customer && live.contact.customer.name) || "" };
}

async function consume(db, token, now = Date.now(), { browserNonce = null } = {}) {
  const hash = sha256Hex(token);
  // Erst die Bindung prüfen, dann verbrauchen: ein fremder Browser verbrennt den Link nicht.
  const pre = findUnusedToken(db, token, now);
  if (pre && !browserMatches(pre, browserNonce)) return { ok: false, otherBrowser: true };
  return claim(db, hash, now);
}

// Code statt Link (Nahtstellen R3, S2-Audit Bug 6): Link am Handy geöffnet, Anmeldung aber am PC
// angefordert → den 6-stelligen Code aus derselben Mail AM PC eingeben. Dieselbe Bindung (nur die
// Token dieses Browsers kommen in Frage — die Nonce steckt im HttpOnly-Cookie) und dieselbe
// Einmaligkeit (claim unten). Die Mengenbremse (5 Versuche je Browser, 20 je Adresse in 15 min)
// sitzt in server.js; nach zu vielen Fehlversuchen verfallen die Token dieses Browsers (burnCodes).
const CODE_RE = /^\d{6}$/;
function normalizeCode(code) {
  const v = String(code == null ? "" : code).replace(/[\s-]/g, "");
  return CODE_RE.test(v) ? v : null;
}

async function consumeByCode(db, code, now = Date.now(), { browserNonce = null } = {}) {
  const c = normalizeCode(code);
  if (!c || !browserNonce) return { ok: false };
  const rows = db.prepare(
    "SELECT hash, code_hash FROM login_tokens WHERE browser_hash = ? AND used_at IS NULL AND expires_at > ? AND code_hash IS NOT NULL"
  ).all(sha256Hex(String(browserNonce)), now);
  const match = rows.find((r) => {
    const want = Buffer.from(r.code_hash);
    const got = Buffer.from(sha256Hex(`${r.hash}:${c}`));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
  if (!match) return { ok: false };
  return claim(db, match.hash, now);
}

// Alle offenen Token dieses Browsers entwerten (zu viele falsche Codes).
function burnCodes(db, browserNonce, now = Date.now()) {
  if (!browserNonce) return 0;
  return db.prepare("UPDATE login_tokens SET used_at = ? WHERE browser_hash = ? AND used_at IS NULL").run(now, sha256Hex(String(browserNonce))).changes;
}

// Adressen (email_hash), zu denen dieser Browser offene Code-Token hat — für die Bremse je Adresse.
function openEmailHashes(db, browserNonce, now = Date.now()) {
  if (!browserNonce) return [];
  return db.prepare(
    "SELECT DISTINCT email_hash FROM login_tokens WHERE browser_hash = ? AND used_at IS NULL AND expires_at > ? AND code_hash IS NOT NULL"
  ).all(sha256Hex(String(browserNonce)), now).map((r) => r.email_hash);
}

// Alle offenen Token einer Adresse entwerten (zu viele falsche Codes über mehrere Browser hinweg).
function burnEmail(db, emailHash, now = Date.now()) {
  return db.prepare("UPDATE login_tokens SET used_at = ? WHERE email_hash = ? AND used_at IS NULL").run(now, emailHash).changes;
}

async function claim(db, hash, now) {
  // Atomar: diese eine UPDATE-Zeile trifft höchstens eine Zeile (used_at IS NULL) -- wer sie trifft,
  // "besitzt" den Token exklusiv, auch bei zwei gleichzeitigen Anfragen mit demselben Link.
  const info = db.prepare("UPDATE login_tokens SET used_at = ? WHERE hash = ? AND used_at IS NULL AND expires_at > ?").run(now, hash, now);
  if (info.changes !== 1) return { ok: false };
  const row = db.prepare("SELECT * FROM login_tokens WHERE hash = ?").get(hash);
  const live = await customersClient.liveContact(row.contact_id);
  if (!live.ok) {
    if (live.reason !== "nicht-gefunden") {
      // Review 2026-09-24, Befund 6: der Kundenstamm war nur gerade nicht erreichbar (503) -- der
      // Link selbst ist deswegen nicht ungültig. Den Verbrauch rückgängig machen (auf genau DIESEN
      // Aufruf gemünzt: das WHERE trifft nur die Zeile mit dem used_at, das wir selbst eben gesetzt
      // haben, bleibt also atomar, auch wenn zwischenzeitlich ein anderer Aufruf denselben Hash
      // erneut prüft), damit der Kunde es gleich noch einmal versuchen kann, statt einen an sich
      // gültigen Link durch einen Ausfall zu verlieren.
      db.prepare("UPDATE login_tokens SET used_at = NULL WHERE hash = ? AND used_at = ?").run(hash, now);
      return { ok: false, unavailable: true };
    }
    return { ok: false };
  }
  if (live.contact.customerId !== row.customer_id || live.contact.emailHash !== row.email_hash) return { ok: false };
  return {
    ok: true,
    contactId: row.contact_id,
    customerId: row.customer_id,
    emailHash: row.email_hash,
    name: live.contact.name,
    customerName: (live.contact.customer && live.contact.customer.name) || "",
    access: live.contact.access,
  };
}

function purgeExpired(db, now = Date.now(), graceMs = 24 * 60 * 60 * 1000) {
  // Aufbewahrung (Spec §6.4): Token einen Tag nach Ablauf.
  db.prepare("DELETE FROM login_tokens WHERE expires_at <= ?").run(now - graceMs);
}

module.exports = { preview, consume, consumeByCode, burnCodes, burnEmail, openEmailHashes, normalizeCode, purgeExpired };
