// Vorschau und Einlösen eines Anmelde-Tokens (Spec §2.1 Punkt 5, §2.2). Zwei getrennte Schritte,
// beide per POST (der Token steht im Rumpf, nie in einer URL/einem Query-Parameter -- Spec §2.1
// Punkt 4, "Token nie im Pfad"):
//   preview() liest nur, verbraucht nichts -- die Bestätigungsseite zeigt "Anmelden als …".
//   consume() verbraucht GENAU EINMAL (die UPDATE-Zeile unten trifft höchstens eine Zeile) und
//             bestätigt den Kontakt noch einmal live beim Kundenstamm, bevor er als gültig gilt.
"use strict";
const { sha256Hex } = require("./tokens");
const customersClient = require("./customers-client");

function findUnusedToken(db, token, now = Date.now()) {
  if (!token || typeof token !== "string" || token.length > 500) return null;
  return db.prepare("SELECT * FROM login_tokens WHERE hash = ? AND used_at IS NULL AND expires_at > ?").get(sha256Hex(token), now) || null;
}

// {ok:false} für jede Form von "ungültig" (unbekannt/abgelaufen/schon benutzt/nicht mehr
// berechtigt) -- absichtlich EIN Ergebnis für all das, siehe Spec §2.2 "Fehlerbild".
// {ok:false, unavailable:true} nur, wenn der Kundenstamm nicht erreichbar war (503, nicht 401).
async function preview(db, token, now = Date.now()) {
  const row = findUnusedToken(db, token, now);
  if (!row) return { ok: false };
  const live = await customersClient.liveContact(row.contact_id);
  if (!live.ok) return { ok: false, unavailable: live.reason !== "nicht-gefunden" };
  if (live.contact.customerId !== row.customer_id || live.contact.emailHash !== row.email_hash) return { ok: false };
  return { ok: true, name: live.contact.name, customerName: (live.contact.customer && live.contact.customer.name) || "" };
}

async function consume(db, token, now = Date.now()) {
  const hash = sha256Hex(token);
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

module.exports = { preview, consume, purgeExpired };
