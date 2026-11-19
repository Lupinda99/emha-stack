// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export (lib/audit-export.js,
// byte-identische Kopie aus settings/client). Feld-Allowlist des Kundenstamms:
//   changes → Herkunfts-App, Zusammenfassung, Namen der geänderten Felder.
// NIE die Diff-Werte (Anschrift, E-Mail, Telefon …) und bei Kontaktzeilen auch nicht die
// Zusammenfassung (enthält den Kontaktnamen): die zentrale Kopie ist hash-verkettet und wird beim
// Anonymisieren eines Kontakts (lib/changes.js scrubContact) nicht nachgezogen.
"use strict";
const L = require("@emha/stack-core/audit-export");

function changedFields(detailJson) {
  let diff;
  try {
    diff = JSON.parse(detailJson || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(diff)) return [];
  const names = diff
    .filter((d) => d && typeof d === "object" && !L.isSecretField(d.field) && !L.isSecretField(d.label))
    .map((d) => String(d.label || d.field || ""))
    .filter(Boolean);
  return [...new Set(names)].slice(0, 20);
}

function auditSources(db) {
  const page = db.prepare("SELECT id, customer_id, ts, actor, app, summary, kind, contact_id, detail_json FROM changes WHERE id > ? ORDER BY id LIMIT ?");
  return [
    {
      table: "changes",
      start: 0,
      fetch: (after, room) => page.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `changes:${r.id}`,
        ts: r.ts,
        actorRaw: r.actor,
        customerCentralId: r.customer_id,
        entityType: r.contact_id ? "contact" : "customer",
        entityId: r.contact_id || r.customer_id,
        action: r.kind || "change",
        detail: r.contact_id
          ? { quelle: r.app, felder: changedFields(r.detail_json) }
          : { quelle: r.app, zusammenfassung: r.summary, felder: changedFields(r.detail_json) },
      }),
    },
  ];
}

module.exports = { auditSources, changedFields };
