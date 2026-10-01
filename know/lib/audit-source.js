// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist für entry_events:
//   Titel, Sichtbarkeit vorher/nachher, Grund, Anhangname/-größe, Freigabe-Link-Kennung und -Ablauf,
//   Anzahl (Export), Versionen; bei „deleted" die Zahl der Anhänge statt ihrer Namen.
// Kunde: aus dem Eintrag (customer_central_id), bei gelöschten Einträgen aus dem Ereignis selbst.
// Wie in doku (Postgres, IDs werden erst beim COMMIT sichtbar): nur Zeilen älter als
// SETTLE_SECONDS, der Cursor springt nie über eine jüngere.
"use strict";

const SETTLE_SECONDS = 300;
const ALLOW = ["before", "after", "reason", "name", "size", "linkId", "visibility", "expiresAt", "count", "changed", "previousRelease", "versions"];

const SQL = `SELECT ev.id, ev.entry_id, ev.entry_title, ev.action, ev.detail, ev.actor, ev.at, e.customer_central_id,
       (ev.at < now() - make_interval(secs => $2)) AS settled
  FROM entry_events ev LEFT JOIN entries e ON e.id = ev.entry_id
 WHERE ev.id > $1 ORDER BY ev.id LIMIT $3`;

function detailOf(r) {
  const d = r.detail && typeof r.detail === "object" ? r.detail : {};
  const out = { titel: r.entry_title || null };
  for (const k of ALLOW) if (d[k] !== undefined) out[k] = d[k];
  if (Array.isArray(d.attachments)) out.anhaenge = d.attachments.length;
  return out;
}

function auditSources(getPool, { settleSeconds = SETTLE_SECONDS } = {}) {
  return [
    {
      table: "entry_events",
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
        sourceId: `entry_events:${r.id}`,
        ts: r.at,
        actorRaw: r.actor || null,
        customerCentralId: r.customer_central_id || (r.detail && typeof r.detail.customerCentralId === "string" ? r.detail.customerCentralId : null),
        entityType: r.entry_id ? "eintrag" : "wissen",
        entityId: r.entry_id === null || r.entry_id === undefined ? null : String(r.entry_id),
        action: r.action,
        detail: detailOf(r),
      }),
    },
  ];
}

module.exports = { auditSources, SETTLE_SECONDS, SQL };
