// Review 2026-09-24, Befund 9 (DSGVO-Purge): ein gelöschter Kontakt (einzeln oder als Teil eines
// endgültig gelöschten Kunden) muss seine Spuren im Kundenportal verlieren -- Sitzungen/Token
// sofort weg, Prüfprotokoll pseudonymisiert (portal/server.js POST /api/internal/contacts/:id/purge,
// aufgerufen über lib/portal-admin-client.js). Ist das Portal dabei gerade nicht erreichbar, darf
// dieser Versuch NICHT spurlos verloren gehen -- die Tabelle `pending_portal_purges` (Migration 10)
// hält ihn fest, bis er gelingt. `queue()` trägt einen Kontakt ein (idempotent), `retry()` läuft im
// bestehenden täglichen Aufräumlauf (lib/trash.js schedulePurge `extra`) und versucht jeden offenen
// Eintrag erneut -- wirft nie, ein hängendes Portal darf den restlichen Job nicht mitreißen.
"use strict";

function queue(db, contactCentralId) {
  const id = String(contactCentralId || "").trim();
  if (!id) return;
  try {
    db.prepare("INSERT OR IGNORE INTO pending_portal_purges (contact_central_id, created_at) VALUES (?, ?)").run(id, Date.now());
  } catch {
    // Wegwerf-/Testdatenbank ohne diese Migration -- nie deswegen scheitern.
  }
}

function unqueue(db, contactCentralId) {
  try {
    db.prepare("DELETE FROM pending_portal_purges WHERE contact_central_id = ?").run(contactCentralId);
  } catch {
    // s. o.
  }
}

// `portalAdmin` ist lib/portal-admin-client.js (oder ein Double dafür in Tests) — { purge(id) ->
// Promise<{ok, reason?}> }. Läuft asynchron im Hintergrund, `retry()` selbst kehrt sofort zurück.
function retry(db, { portalAdmin, log = console, limit = 200 } = {}) {
  let rows;
  try {
    rows = db.prepare("SELECT contact_central_id FROM pending_portal_purges ORDER BY created_at ASC LIMIT ?").all(limit);
  } catch {
    return; // Migration noch nicht da
  }
  for (const row of rows) {
    portalAdmin
      .purge(row.contact_central_id)
      .then((r) => {
        if (r.ok) unqueue(db, row.contact_central_id);
        else if (r.reason !== "kein-secret") log.warn("customers: offener Portal-Purge weiterhin fehlgeschlagen:", row.contact_central_id, r.reason);
      })
      .catch(() => {});
  }
}

module.exports = { queue, unqueue, retry };
