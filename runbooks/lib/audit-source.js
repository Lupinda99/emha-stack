// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist:
//   audit_log → Lauf, Schritt, Begründung und die NAMEN der geänderten Felder (keys von
//   before/after) — die Vorher-/Nachher-Werte bleiben in runbooks.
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
    `SELECT a.id, a.run_id, a.step_id, a.entity, a.entity_id, a.action, a.reason, a.before_json, a.after_json, a.actor, a.at, c.central_id
       FROM audit_log a LEFT JOIN customers c ON c.id = a.customer_id WHERE a.id > ? ORDER BY a.id LIMIT ?`
  );
  return [
    {
      table: "audit_log",
      start: 0,
      fetch: (after, room) => page.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `audit_log:${r.id}`,
        ts: r.at,
        actorRaw: r.actor || null,
        customerCentralId: r.central_id,
        entityType: r.entity,
        entityId: r.entity_id === null || r.entity_id === undefined ? null : String(r.entity_id),
        action: r.action,
        detail: {
          lauf: r.run_id,
          schritt: r.step_id,
          grund: r.reason || null,
          felder: [...new Set([...keys(r.before_json), ...keys(r.after_json)])].filter((k) => !L.isSecretField(k)).sort(),
        },
      }),
    },
  ];
}

module.exports = { auditSources };
