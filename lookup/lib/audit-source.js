// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Feld-Allowlist:
//   history → Art, Host (IP-Adressen nur als /24), Status, Zusammenfassung — nie das Roh-Ergebnis
//   (result) und nie die Parameter.
// Die Kennungen sind hier Text (keine fortlaufende Zahl): Cursor = "ts|id", Reihenfolge (ts, id).
// Hinweis Aufbewahrung: lookup selbst hält den Verlauf 180 Tage (lib/history-db.js), die zentrale
// Kopie folgt der Frist des zentralen Protokolls (settings, Vorgabe 730 Tage).
"use strict";
const L = require("@emha/stack-core/audit-export");

function auditSources(historyDb) {
  const page = historyDb.db.prepare(
    `SELECT id, type, host, user, ts, status, summary, customer_central_id FROM history
      WHERE ts > ? OR (ts = ? AND id > ?) ORDER BY ts, id LIMIT ?`
  );
  return [
    {
      table: "history",
      start: "",
      fetch: (after, room) => {
        const [ts, id] = String(after || "").split("|");
        return page.all(ts || "", ts || "", id || "", room);
      },
      cursorOf: (r) => `${r.ts}|${r.id}`,
      map: (r) => {
        const host = L.maskIp(r.host) || r.host;
        return {
          sourceId: `history:${r.id}`,
          ts: r.ts,
          actorRaw: r.user || null,
          customerCentralId: r.customer_central_id || null,
          entityType: "domain",
          entityId: host,
          action: `pruefung.${r.type || "unbekannt"}`,
          detail: { art: r.type, host, status: r.status || null, zusammenfassung: r.summary || null },
        };
      },
    },
  ];
}

module.exports = { auditSources };
