// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist:
//   revisions → Zusammenfassung und die NAMEN der geänderten Felder (keys von before/after).
// Kontaktzeilen (entity = contact) ohne Zusammenfassung: sie nennt die Person (Notfallkontakt mit
// Einwilligung) — die zentrale Kopie ist hash-verkettet und folgt einem Widerruf nicht.
"use strict";
const L = require("@emha/stack-core/audit-export");

function keys(s) {
  try {
    const o = JSON.parse(s || "null");
    return o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : [];
  } catch {
    return [];
  }
}

function auditSources(db) {
  const page = db.prepare(
    `SELECT r.id, r.actor, r.summary, r.created_at, r.entity, r.entity_id, r.before_json, r.after_json, c.central_id
       FROM revisions r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.id > ? ORDER BY r.id LIMIT ?`
  );
  return [
    {
      table: "revisions",
      start: 0,
      fetch: (after, room) => page.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => {
        const felder = [...new Set([...keys(r.before_json), ...keys(r.after_json)])].filter((k) => !L.isSecretField(k)).sort();
        return {
          sourceId: `revisions:${r.id}`,
          ts: r.created_at,
          actorRaw: r.actor || null,
          customerCentralId: r.central_id,
          entityType: r.entity || "handbuch",
          entityId: r.entity_id === null || r.entity_id === undefined ? null : String(r.entity_id),
          action: `${r.entity || "handbuch"}.revision`,
          detail: r.entity === "contact" ? { felder } : { zusammenfassung: r.summary, felder },
        };
      },
    },
  ];
}

module.exports = { auditSources };
