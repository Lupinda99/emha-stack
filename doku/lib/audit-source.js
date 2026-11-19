// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist für audit_log:
//   Objektname, Text, Ergebnis, IP nur als /24, Geräte-/Agent-Kennung, betroffene Tabelle.
// Nie: Kundenname (dafür customerCentralId), request_id/session_id, Inhalte von Zugangsdaten —
// die stehen ohnehin nie im Prüfprotokoll (audit_log ist für die App-Rolle append-only, 006).
//
// Postgres vergibt IDs beim INSERT, sichtbar werden sie erst beim COMMIT: eine niedrigere ID kann
// nach einer höheren auftauchen. Darum liefert die Quelle nur Zeilen, die älter als SETTLE_SECONDS
// sind, und hört bei der ersten jüngeren auf (der Cursor springt nie über eine offene hinweg).
// Rest-Risiko: eine Transaktion, die länger als SETTLE_SECONDS offen ist und erst dann ihre
// Protokollzeile festschreibt — die fehlte dann zentral (in doku bleibt sie vollständig).
"use strict";
const L = require("@emha/stack-core/audit-export");

const SETTLE_SECONDS = 300;

const SQL = `SELECT a.id, a.created_at, a.actor, a.entity_type, a.entity_name, a.action, a.detail, a.result, a.source_ip,
       a.device_id, a.agent_id, a.record_table, a.record_id, c.central_id,
       (a.created_at < now() - make_interval(secs => $2)) AS settled
  FROM audit_log a LEFT JOIN customers c ON c.id = a.customer_id
 WHERE a.id > $1 ORDER BY a.id LIMIT $3`;

function firstOf(...values) {
  const v = values.find((x) => x !== null && x !== undefined && x !== "");
  return v === undefined ? null : String(v);
}

function auditSources(getPool, { settleSeconds = SETTLE_SECONDS } = {}) {
  return [
    {
      table: "audit_log",
      start: 0,
      fetch: async (after, room) => {
        const { rows } = await getPool().query(SQL, [Number(after) || 0, settleSeconds, room]);
        const settled = [];
        for (const r of rows) {
          if (!r.settled) break;
          settled.push(r);
        }
        return settled;
      },
      cursorOf: (r) => Number(r.id),
      map: (r) => ({
        sourceId: `audit_log:${r.id}`,
        ts: r.created_at,
        actorRaw: r.actor || null,
        customerCentralId: r.central_id || null,
        entityType: r.entity_type,
        entityId: firstOf(r.record_id, r.device_id, r.agent_id),
        action: r.action,
        detail: {
          name: r.entity_name || null,
          text: r.detail || null,
          ergebnis: r.result || null,
          ip: L.maskIp(r.source_ip) || null,
          geraet: r.device_id ?? null,
          agent: r.agent_id ?? null,
          datensatz: r.record_table || null,
        },
      }),
    },
  ];
}

module.exports = { auditSources, SETTLE_SECONDS, SQL };
