// Zentrales Protokoll (P12 „protokoll"): Quellen für GET /api/internal/audit-export
// (lib/audit-export.js, byte-identische Kopie aus settings/client). Fünf Tabellen:
//   ticket_events      nur Arten mit Änderungscharakter (Liste KIND_ALLOW: Status, Zuweisung,
//                      Löschen, Zusammenführen, Abrechnung, Einstellungen am Ticket) — je Art eine
//                      eigene Feld-Allowlist. Bei ticket_changed nur die Namen der Felder (die Werte
//                      tragen Melder-Namen/-Adressen, lib/contact-scrub.js schwärzt sie nachträglich).
//                      Einträge erst, wenn sie nicht mehr zusammengeführt werden (server.js
//                      addMergedEvent fasst 5 Minuten zusammen): SETTLE_MS.
//   api_audit          Zugriffe über die öffentliche API (Methode, Route, Status, IP nur als /24)
//   webhook_admin_log  Webhook angelegt/geändert/gelöscht
//   automation_log     Ausführungen der Workflow-Regeln (nur Regel, Auslöser, Ergebnis, Schrittzahl)
//   ticket_trash_log   Papierkorb: gelöscht, wiederhergestellt, endgültig gelöscht (Design-Welle 5)
"use strict";
const L = require("@emha/stack-core/audit-export");

const FIELD_CHANGE = ["from", "to", "auto", "bulk", "regel"];
const KIND_ALLOW = {
  status: FIELD_CHANGE,
  assignee: FIELD_CHANGE,
  team: FIELD_CHANGE,
  priority: FIELD_CHANGE,
  customer: ["bulk"], // Kundenwechsel: Werte bewusst nicht (Name, ggf. Privatperson); Kunde steht in customerCentralId
  merge: ["richtung", "other", "comments", "times", "materials", "appointments", "attachments"],
  ticket_changed: [], // nur Feldnamen, siehe changedFields()
  time_deleted: ["minutes", "billable", "workedOn"],
  material_deleted: ["name", "quantity", "unit"],
  appointment_deleted: [],
  protocol_deleted: ["number", "workDate", "signed"],
  abgerechnet: ["lauf", "minuten"],
  abrechnung_storniert: ["lauf", "grund"],
  portal_visible: ["to"],
  portal_mode: ["from", "to"],
  attachment_visibility: ["public"],
  kontakt_anonymisiert: ["grund"],
};
const KINDS = Object.keys(KIND_ALLOW);
const SETTLE_MS = 6 * 60 * 1000;

function parse(s, fallback) {
  try {
    const v = JSON.parse(s);
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}
function changedFields(payload) {
  const felder = payload && typeof payload.felder === "object" && payload.felder ? payload.felder : payload || {};
  return Object.keys(felder).filter((k) => !L.isSecretField(k)).slice(0, 30);
}
function eventDetail(kind, payload, number) {
  const base = number ? { ticket: number } : {};
  if (kind === "ticket_changed") return { ...base, felder: changedFields(payload) };
  return { ...base, ...pick(payload, KIND_ALLOW[kind] || []) };
}

function auditSources(db, { now = () => Date.now() } = {}) {
  const marks = KINDS.map(() => "?").join(", ");
  const events = db.prepare(
    `SELECT e.id, e.ticket_id, e.actor, e.kind, e.payload, e.created_at, t.number, c.central_id
       FROM ticket_events e LEFT JOIN tickets t /* mit Papierkorb: Protokoll ist Geschichte */ ON t.id = e.ticket_id LEFT JOIN customers c ON c.id = t.customer_id
      WHERE e.id > ? AND e.kind IN (${marks}) ORDER BY e.id LIMIT ?`
  );
  const api = db.prepare(
    `SELECT a.id, a.key_id, a.method, a.route, a.status, a.error_code, a.ip, a.duration_ms, a.created_at, k.owner, k.name AS key_name
       FROM api_audit a LEFT JOIN api_keys k ON k.id = a.key_id WHERE a.id > ? ORDER BY a.id LIMIT ?`
  );
  const hooks = db.prepare("SELECT * FROM webhook_admin_log WHERE id > ? ORDER BY id LIMIT ?");
  const autos = db.prepare(
    `SELECT l.id, l.automation_id, l.ticket_id, l."trigger" AS trig, l.outcome, l.detail_json, l.created_at, a.name AS rule_name, t.number, c.central_id
       FROM automation_log l LEFT JOIN automations a ON a.id = l.automation_id LEFT JOIN tickets t /* mit Papierkorb: Protokoll ist Geschichte */ ON t.id = l.ticket_id
       LEFT JOIN customers c ON c.id = t.customer_id
      WHERE l.id > ? ORDER BY l.id LIMIT ?`
  );
  const trash = db.prepare("SELECT * FROM ticket_trash_log WHERE id > ? ORDER BY id LIMIT ?");
  return [
    {
      table: "ticket_events",
      start: 0,
      // Nur „abgeschlossene" Einträge, und nie über einen noch offenen hinweg (sonst übersprünge der
      // Cursor ihn): bei der ersten zu jungen Zeile ist die Seite zu Ende.
      fetch: (after, room) => {
        const cutoff = now() - SETTLE_MS;
        const rows = events.all(Number(after) || 0, ...KINDS, room);
        const settled = [];
        for (const r of rows) {
          if (r.created_at > cutoff) break;
          settled.push(r);
        }
        return settled;
      },
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `ticket_events:${r.id}`,
        ts: r.created_at,
        actorRaw: r.actor || "automatik",
        customerCentralId: r.central_id,
        entityType: "ticket",
        entityId: r.number ? String(r.number) : String(r.ticket_id),
        action: r.kind,
        detail: eventDetail(r.kind, parse(r.payload, {}), r.number),
      }),
    },
    {
      table: "api_audit",
      start: 0,
      fetch: (after, room) => api.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `api_audit:${r.id}`,
        ts: r.created_at,
        actorRaw: r.owner || (r.key_id ? `api-zugang:${r.key_id}` : "api"),
        entityType: "api",
        entityId: r.route,
        action: "api-zugriff",
        detail: { methode: r.method, route: r.route, status: r.status, fehler: r.error_code || null, dauerMs: r.duration_ms, ip: L.maskIp(r.ip) || null, zugang: r.key_name || null },
      }),
    },
    {
      table: "webhook_admin_log",
      start: 0,
      fetch: (after, room) => hooks.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `webhook_admin_log:${r.id}`,
        ts: r.created_at,
        actorRaw: r.actor,
        entityType: "webhook",
        entityId: String(r.webhook_id),
        action: `webhook.${r.action}`,
        detail: { name: r.webhook_name, besitzer: r.owner },
      }),
    },
    {
      table: "automation_log",
      start: 0,
      fetch: (after, room) => autos.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => {
        const steps = parse(r.detail_json, []);
        return {
          sourceId: `automation_log:${r.id}`,
          ts: r.created_at,
          actorRaw: "automatik",
          customerCentralId: r.central_id,
          entityType: "automation",
          entityId: String(r.automation_id),
          action: `automation.${r.outcome}`,
          detail: { regel: r.rule_name || null, ausloeser: r.trig, ticket: r.number || null, schritte: Array.isArray(steps) ? steps.length : 0 },
        };
      },
    },
    {
      // Papierkorb (Design-Welle 5): Löschen, Wiederherstellen, endgültig Löschen. Eigene Tabelle ohne
      // Fremdschlüssel, damit der Eintrag das endgültige Löschen überlebt; nur Nummer und Kunde.
      table: "ticket_trash_log",
      start: 0,
      fetch: (after, room) => trash.all(Number(after) || 0, room),
      cursorOf: (r) => r.id,
      map: (r) => ({
        sourceId: `ticket_trash_log:${r.id}`,
        ts: r.created_at,
        actorRaw: r.actor,
        customerCentralId: r.customer_central_id,
        entityType: "ticket",
        entityId: String(r.ticket_number),
        action: `ticket.${r.action}`,
        detail: { ticket: r.ticket_number },
      }),
    },
  ];
}

module.exports = { auditSources, KIND_ALLOW, KINDS, SETTLE_MS };
