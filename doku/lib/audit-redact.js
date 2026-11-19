// Endgültig gelöschter Kunde → Details im zentralen Protokoll schwärzen (Paket H1 „Härtung klein“
// 2026-10-02, Punkt 3; docs/betrieb/aufbewahrung.md).
//
// settings sammelt die Verlaufseinträge aller Apps mit Hash-Kette (P12). Räumt doku einen Kunden aus
// seinem Papierkorb endgültig ab (purgeDeletedCustomers in server.js), steht seine Kopie dort noch mit
// Details. doku merkt sich deshalb die zentrale Kennung in audit_redact_queue (Migration 068) und
// meldet sie settings: POST /api/internal/audit/redact mit Dienst-Token (serviceFetch, Allowlist in
// settings/lib/internal-callers.js; ein Übergangs-Geheimnis nimmt settings dort nicht an). settings
// schwärzt dann NUR die doku-Kopie dieses Kunden — die anderen Apps meldet der Kundenstamm, wenn er
// den Kunden systemweit löscht. Erst nach Bestätigung verschwindet die Zeile; antwortet settings
// nicht, versucht es der stündliche Aufräumlauf erneut. Nur die Kennung, nie ein Name.
// Grundsatz: nie werfen — das endgültige Löschen in doku hängt nicht an settings.
"use strict";

const { serviceFetch, signServiceToken } = require("@emha/stack-core/service-auth");

const CENTRAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PATH = "/api/internal/audit/redact";

// Kennung vormerken (idempotent). false, wenn es keine brauchbare Kennung gibt (Kunde aus der Zeit vor
// dem Kundenstamm: dann gibt es im zentralen Protokoll auch nichts zu ihm).
async function queue(db, centralId) {
  const id = String(centralId || "").trim();
  if (!CENTRAL_ID_RE.test(id)) return false;
  await db.query(`INSERT INTO audit_redact_queue (central_id) VALUES ($1) ON CONFLICT (central_id) DO NOTHING`, [id]);
  return true;
}

function reasonOf(err) {
  if (!err) return "unbekannt";
  return /abort|timeout/i.test(`${err.name} ${err.message}`) ? "zeitueberschreitung" : "nicht-erreichbar";
}

// Offene Schwärzungen an settings melden. Liefert { sent, failed, lastError }.
async function flush(db, { fetchImpl = null, timeoutMs = 5000, limit = 100, log = console } = {}) {
  let rows;
  try {
    rows = (await db.query(`SELECT central_id FROM audit_redact_queue ORDER BY queued_at, central_id LIMIT $1`, [limit])).rows;
  } catch {
    return { sent: 0, failed: 0, lastError: null }; // Migration 068 noch nicht angewendet
  }
  let sent = 0;
  let failed = 0;
  let lastError = null;
  // Ohne eigenen Dienstschlüssel lehnt settings ab (kein Übergangs-Geheimnis auf diesem Pfad) — dann
  // gar nicht erst anfragen; die Kennungen bleiben vorgemerkt, bis SERVICE_KEY_DOKU gesetzt ist.
  if (rows.length && !signServiceToken({ iss: "doku", aud: "settings" })) {
    if (log && log.warn) log.warn(`doku: ${rows.length} Schwärzung(en) im zentralen Protokoll offen — kein Dienstschlüssel (SERVICE_KEY_DOKU)`);
    return { sent: 0, failed: rows.length, lastError: "kein-dienstschluessel" };
  }
  for (const { central_id: id } of rows) {
    let error = null;
    try {
      const res = await serviceFetch("settings", PATH, {
        method: "POST",
        iss: "doku",
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
        timeoutMs,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ customerCentralId: id }),
      });
      if (!res.ok) error = `http-${res.status}`;
    } catch (err) {
      error = reasonOf(err);
    }
    try {
      if (error) {
        failed++;
        lastError = error;
        await db.query(
          `UPDATE audit_redact_queue SET attempts = attempts + 1, last_try_at = now(), last_error = $2 WHERE central_id = $1`, [id, error]);
      } else {
        sent++;
        await db.query(`DELETE FROM audit_redact_queue WHERE central_id = $1`, [id]);
      }
    } catch { /* nächster Lauf */ }
  }
  if (failed && log && log.warn) {
    log.warn(`doku: ${failed} Schwärzung(en) im zentralen Protokoll noch offen (settings: ${lastError}) — nächster Versuch beim stündlichen Aufräumen`);
  }
  return { sent, failed, lastError };
}

module.exports = { queue, flush, PATH, CENTRAL_ID_RE };
