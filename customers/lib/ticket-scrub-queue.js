// DSGVO-Löschung eines Ansprechpartners im Service Desk (Re-Audit R2, Paket R-T3). Nach der
// Anonymisierung im Kundenstamm (lib/contacts.js anonymizeContactRow) trägt queue() den Kontakt in
// `pending_ticket_scrubs` ein — mit dem SHA-256 seiner (bis eben bekannten) Adresse, nie der Adresse
// selbst; tickets findet damit auch Tickets, auf denen er nur als Melder-Adresse steht. retry()
// ruft POST /api/internal/contacts/:id/anonymize in tickets auf (Geheimnis CONTACT_SCRUB_SECRET,
// nur customers und tickets kennen es) und löscht den Eintrag erst nach Erfolg — ein gerade nicht
// erreichbarer Service Desk verliert den Auftrag also nicht (täglicher Aufräumlauf, lib/trash.js).
// Ohne Geheimnis bleibt der Eintrag liegen, bis es gesetzt ist. Wirft nie.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const crypto = require("crypto");

function emailHash(email) {
  const v = String(email || "").trim().toLowerCase();
  return v ? crypto.createHash("sha256").update(v).digest("hex") : null;
}

function queue(db, contactCentralId, email = null) {
  const id = String(contactCentralId || "").trim();
  if (!id) return;
  try {
    db.prepare(
      `INSERT INTO pending_ticket_scrubs (contact_central_id, email_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT(contact_central_id) DO UPDATE SET email_hash = COALESCE(excluded.email_hash, pending_ticket_scrubs.email_hash)`
    ).run(id, emailHash(email), Date.now());
  } catch {
    // Wegwerf-/Testdatenbank ohne diese Migration — nie deswegen scheitern.
  }
}

function config() {
  return {
    secret: process.env.CONTACT_SCRUB_SECRET || "",
    baseUrl: String(process.env.TICKETS_INTERNAL_URL || "http://tickets:3000").replace(/\/+$/, ""),
  };
}

async function scrub(contactCentralId, hash, { fetchImpl = null, timeoutMs = 5000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  try {
    const res = await serviceFetch("tickets", `${baseUrl}/api/internal/contacts/${encodeURIComponent(contactCentralId)}/anonymize`, {
      fetch: doFetch,
      method: "POST",
      legacySecret: secret,
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(hash ? { emailHash: hash } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    return { ok: true, data: await res.json().catch(() => ({})) };
  } catch (err) {
    return { ok: false, reason: err && (err.name === "TimeoutError" || err.name === "AbortError") ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// Alle offenen Einträge versuchen. Liefert ein Promise (Tests warten darauf); Aufrufer im Betrieb
// dürfen es ignorieren.
async function retry(db, { fetchImpl = null, log = console, limit = 200 } = {}) {
  let rows;
  try {
    rows = db.prepare("SELECT contact_central_id, email_hash FROM pending_ticket_scrubs ORDER BY created_at ASC LIMIT ?").all(limit);
  } catch {
    return { done: 0, open: 0 };
  }
  let done = 0;
  for (const row of rows) {
    const r = await scrub(row.contact_central_id, row.email_hash, { fetchImpl });
    if (r.ok) {
      try { db.prepare("DELETE FROM pending_ticket_scrubs WHERE contact_central_id = ?").run(row.contact_central_id); } catch { /* s. o. */ }
      done += 1;
    } else if (r.reason !== "kein-secret" && log && log.warn) {
      log.warn("customers: Anonymisierung im Service Desk noch offen:", row.contact_central_id, r.reason);
    }
  }
  return { done, open: rows.length - done };
}

module.exports = { queue, retry, scrub, emailHash };
