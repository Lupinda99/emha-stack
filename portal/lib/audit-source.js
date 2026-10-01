// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist:
//   audit → Art, Netz (schon als /24 bzw. /48 gespeichert), Anmeldeweg.
// BEWUSST OHNE Kontaktkennung: der DSGVO-Purge pseudonymisiert sie hier (contact_id → "geloescht"),
// die hash-verkettete zentrale Kopie könnte das nicht nachziehen. Zentral steht deshalb nur, DASS
// ein Portal-Kontakt eines Kunden etwas tat; wer, bleibt (180 Tage) im Portal-Protokoll.
"use strict";

function auditSources(db) {
  const page = db.prepare("SELECT id, ts, customer_id, kind, ip_prefix, detail FROM audit WHERE id > ? ORDER BY id LIMIT ?");
  return [
    {
      table: "audit",
      start: 0,
      fetch: (after, room) => page.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `audit:${r.id}`,
        ts: r.ts,
        actorRaw: r.kind === "admin_revoke" ? "administrator (kundenstamm)" : "portal-kontakt",
        customerCentralId: r.customer_id || null,
        entityType: "portal",
        entityId: null,
        action: `portal.${r.kind}`,
        detail: { art: r.kind, netz: r.ip_prefix || null, weg: r.detail || null },
      }),
    },
  ];
}

module.exports = { auditSources };
