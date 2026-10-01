// Zentrales Protokoll (P12 „protokoll"): Quelle für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Das Änderungslog von status ist
// alert_log; zentral nur die Handlungen von Menschen (ACTION_KINDS) — Quittieren, Zuständigkeit,
// Eskalation, Ticketbezug, Monitor gelöscht. Zugestellte Alarme (down, recovered, suppressed …)
// sind Benachrichtigungen, kein Prüfprotokoll. alert_log hat keine Akteur-Spalte: der Akteur steht
// im Text („… von Anna Schmidt (a.schmidt)") und wird dort herausgelesen.
"use strict";

const ACTION_KINDS = ["ack", "unack", "assign", "escalate", "ticket", "deleted"];

function actorFrom(text) {
  const s = String(text || "");
  const withUser = /von [^()]+? \(([^()\s]+)\)/.exec(s);
  if (withUser) return withUser[1];
  const byName = /von ([^()—]+?)(?:\)|\s+bis\s|\s+—|$)/.exec(s);
  if (byName) return byName[1].trim();
  const paren = /\(([^()]+)\)\s*$/.exec(s);
  return paren ? paren[1].trim() : null;
}

function auditSources(db) {
  const marks = ACTION_KINDS.map(() => "?").join(", ");
  const page = db.prepare(
    `SELECT l.id, l.monitor_id, l.kind, l.ts, l.success, l.detail, m.name AS monitor_name, c.central_id
       FROM alert_log l LEFT JOIN monitors m ON m.id = l.monitor_id LEFT JOIN customers c ON c.id = m.customer_id
      WHERE l.id > ? AND l.kind IN (${marks}) ORDER BY l.id LIMIT ?`
  );
  return [
    {
      table: "alert_log",
      start: 0,
      fetch: (after, room) => page.all(Number(after) || 0, ...ACTION_KINDS, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `alert_log:${r.id}`,
        ts: r.ts,
        actorRaw: actorFrom(r.detail),
        customerCentralId: r.central_id,
        entityType: "monitor",
        entityId: r.monitor_id === null || r.monitor_id === undefined ? null : String(r.monitor_id),
        action: `alarm.${r.kind}`,
        detail: { monitor: r.monitor_name || null, text: r.detail || null, erfolg: !!r.success },
      }),
    },
  ];
}

module.exports = { auditSources, actorFrom, ACTION_KINDS };
