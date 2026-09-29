// Automatisierungsregeln: „wenn ein Ticket so aussieht, dann tu das". Reine Auswertung, keine
// Datenbank und kein Express — der Aufrufer (server.js) holt die Regeln, fragt hier nach dem
// Ergebnis und führt es aus. Damit lässt sich jede Bedingung ohne laufenden Dienst prüfen.
//
// Auslöser:
//   "anlage"   läuft synchron beim Anlegen eines Tickets (intern, Formular, E-Mail, Wartungsplan)
//   "inaktiv"  läuft im Minutenjob für Tickets, an denen seit n Tagen nichts passiert ist
//   "rmm_*"    läuft im Minutenjob gegen den Gerätezustand aus dem RMM (doku) und legt Tickets an —
//              Auswertung in lib/rmm-rules.js (seit 2026-09-29)
const RMM = require("./rmm-rules");
const TRIGGERS = ["anlage", "inaktiv", ...RMM.TRIGGERS];
const DAY_MS = 24 * 3600 * 1000;

function parseJson(raw, fallback) {
  try {
    const parsed = JSON.parse(raw == null || raw === "" ? "null" : raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

// Eine Datenbankzeile in die Form bringen, mit der der Rest dieses Moduls arbeitet.
function fromRow(row) {
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    conditions: parseJson(row.conditions_json, {}),
    actions: parseJson(row.actions_json, {}),
    active: !!row.active,
    createdAt: row.created_at,
  };
}

function sameText(a, b) {
  return String(a == null ? "" : a).trim().toLowerCase() === String(b == null ? "" : b).trim().toLowerCase();
}

// Passt das Ticket zu den Bedingungen? Eine nicht gesetzte Bedingung schränkt nicht ein; eine
// leere Bedingungsliste trifft also auf jedes Ticket zu — das ist gewollt und steht so in der
// Verwaltung als Hinweis unter dem Formular.
function matches(rule, ticket, { now = Date.now() } = {}) {
  const c = rule.conditions || {};
  if (c.customerId != null && c.customerId !== "" && Number(c.customerId) !== Number(ticket.customer_id)) return false;
  if (c.category) {
    // Kein "ohne Kategorie" über eine leere Bedingung — dafür wäre eine eigene Bedingung nötig.
    if (!sameText(c.category, ticket.category)) return false;
  }
  if (c.priority && c.priority !== ticket.priority) return false;
  if (c.source && c.source !== ticket.source) return false;
  if (rule.trigger === "inaktiv") {
    const days = Number(c.days);
    if (!Number.isFinite(days) || days <= 0) return false;
    if (now - Number(ticket.updated_at || 0) < days * DAY_MS) return false;
  }
  return true;
}

// Was würde die Regel ändern? Liefert nur die WIRKLICHEN Änderungen: eine Regel, die einen
// Zuständigen setzt, der schon dran steht, erzeugt keinen Verlaufseintrag und keine Mail.
// `existingTagIds` sind die Tags, die das Ticket schon trägt.
function plan(rule, ticket, { existingTagIds = [], now = Date.now() } = {}) {
  if (!rule.active) return null;
  if (!matches(rule, ticket, { now })) return null;
  const a = rule.actions || {};
  const changes = {};
  if (a.assignee && a.assignee !== ticket.assignee) changes.assignee = a.assignee;
  if (a.priority && a.priority !== ticket.priority) changes.priority = a.priority;
  const addTags = (Array.isArray(a.addTags) ? a.addTags : [])
    .map((t) => Number(t))
    .filter((t) => Number.isInteger(t) && t > 0 && !existingTagIds.includes(t));
  if (addTags.length) changes.addTags = addTags;
  const comment = typeof a.comment === "string" ? a.comment.trim() : "";
  if (comment) changes.comment = comment;
  if (Object.keys(changes).length === 0) return null;
  return { automationId: rule.id, name: rule.name, changes };
}

// Alle Regeln eines Auslösers der Reihe nach. Die Reihenfolge ist die der Kennung (Anlage-
// reihenfolge) — bei zwei Regeln, die dasselbe Feld setzen, gewinnt die zuletzt angelegte, weil
// der Aufrufer die Vorschläge nacheinander anwendet.
function planAll(rules, ticket, ctx = {}) {
  const out = [];
  for (const rule of rules) {
    const result = plan(rule, ticket, ctx);
    if (result) out.push(result);
  }
  return out;
}

// Kurzer deutscher Satz für Verlauf und Benachrichtigung.
function describe(rule) {
  if (RMM.isRmmTrigger(rule.trigger)) return RMM.describe(rule);
  const c = rule.conditions || {};
  const a = rule.actions || {};
  const when = [];
  if (c.customerId) when.push("Kunde passt");
  if (c.category) when.push(`Kategorie „${c.category}“`);
  if (c.priority) when.push(`Priorität „${c.priority}“`);
  if (c.source) when.push(`Quelle „${c.source}“`);
  if (rule.trigger === "inaktiv" && c.days) when.push(`seit ${c.days} Tag(en) unverändert`);
  const then = [];
  if (a.assignee) then.push(`Zuständig ${a.assignee}`);
  if (a.priority) then.push(`Priorität ${a.priority}`);
  if (Array.isArray(a.addTags) && a.addTags.length) then.push(`${a.addTags.length} Tag(s)`);
  if (a.comment) then.push("interne Notiz");
  return `${rule.trigger === "anlage" ? "Beim Anlegen" : "Bei Inaktivität"}${when.length ? ` (${when.join(", ")})` : ""}: ${then.join(", ") || "nichts"}`;
}

module.exports = { TRIGGERS, DAY_MS, fromRow, matches, plan, planAll, describe, parseJson };
