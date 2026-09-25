// Rechte in tickets aus den Rollen der Einstellungen (Nutzerwunsch 2026-09-25). Katalog und
// Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// Statt jede Route einzeln zu bestücken, steht hier EINE Tabelle Methode + Pfad → Recht; die
// Middleware davor gilt damit auch für die Routen aus lib/*.js. Was hier nicht steht (Beobachten,
// eigene Ansichten, Benachrichtigungen, Lesen), braucht kein eigenes Recht.
"use strict";

const PERMS = require("./stack-perms");

const LABELS = new Map(PERMS.CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.map((p) => [p.key, p.label]))));
const WRITE = /^(POST|PUT|PATCH|DELETE)$/;

// Reihenfolge zählt: die erste passende Zeile entscheidet.
const RULES = [
  [WRITE, /^\/api\/(teams|categories|tags|templates|activity-types)(\/|$)/, "stammdaten.verwalten"],
  [/./, /^\/api\/settings(\/|$)/, "einstellungen.verwalten"],
  [/^DELETE$/, /^\/api\/customers\/\d+$/, "kunden.deaktivieren"],
  [/^(POST|PUT)$/, /^\/api\/customers(\/\d+(\/form-token)?)?$/, "kunden.verwalten"],
  [/^DELETE$/, /^\/api\/contracts\/\d+$/, "vertraege.loeschen"],
  [/^(POST|PUT)$/, /^\/api\/contracts(\/\d+)?$/, "vertraege.verwalten"],
  [WRITE, /^\/api\/recurring(\/|$)/, "wartungsplaene.verwalten"],
  [WRITE, /^\/api\/automations(\/|$)/, "automatisierungen.verwalten"],
  [/^GET$/, /^\/api\/reports\//, "abrechnung.sehen"],
  [/^POST$/, /^\/api\/tickets\/bulk$/, "tickets.massenaktionen"],
  [/^POST$/, /^\/api\/tickets$/, "tickets.anlegen"],
  [/^POST$/, /^\/api\/tickets\/\d+\/merge$/, "tickets.zusammenfuehren"],
  [/^POST$/, /^\/api\/tickets\/\d+\/comments$/, "tickets.kommentieren"],
  [WRITE, /^\/api\/(tickets\/\d+\/time(\/\d+)?|tickets\/\d+\/timer\/start|timer\/stop|time-entries\/\d+)$/, "zeiten.erfassen"],
  [WRITE, /^\/api\/(tickets\/\d+\/materials|materials\/\d+)$/, "material.erfassen"],
  [WRITE, /^\/api\/(tickets\/\d+\/appointments|appointments\/\d+)$/, "tickets.planen"],
  [/^DELETE$/, /^\/api\/protocols\/\d+$/, "tickets.protokolle-loeschen"],
  [/^(PUT|PATCH)$/, /^\/api\/tickets\/\d+$/, "tickets.bearbeiten"],
  [WRITE, /^\/api\/(tickets\/\d+\/(tags|links|complaint|device|checklist|attachments|know-entry|runbook-start|protocols)(\/.*)?|checklist\/\d+)$/, "tickets.bearbeiten"],
];

function ruleFor(method, path) {
  for (const [m, p, key] of RULES) if (m.test(method) && p.test(path)) return key;
  return null;
}

// Exporte mit Beträgen (PDF, CSV, ZIP der Monatsberichte) brauchen zusätzlich den Export und die
// Preise — ein PDF lässt sich nicht teilweise schwärzen.
function exportNeeds(path, query) {
  if (!path.startsWith("/api/reports/")) return [];
  const isExport = path.endsWith(".zip") || (query && query.format);
  return isExport ? ["abrechnung.export", "preise.sehen"] : [];
}

function deny(res, key) {
  return res.status(403).json({ error: `Dafür fehlt das Recht „${LABELS.get(key) || key}“.`, permission: key });
}

// Alles mit Geld in den JSON-Antworten; ohne „Preise sehen" fällt es heraus.
const PRICE_KEYS = new Set(["hourlyRate", "unitPriceCents", "totalCents", "materialsTotalCents", "materialCents", "amount", "amountInMonth", "amountInRange", "positionAmount"]);
function stripPrices(value) {
  if (Array.isArray(value)) return value.map(stripPrices);
  if (value && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!PRICE_KEYS.has(k)) out[k] = stripPrices(v);
    return out;
  }
  return value;
}

// Setzt req.perms (Set) und prüft Tabelle, Exporte und Preise. authUser(req) muss { username,
// isAdmin } liefern.
function permissionMiddleware(authUser) {
  return async (req, res, next) => {
    const p = req.path;
    if (!p.startsWith("/api/") || p.startsWith("/api/internal/") || p.startsWith("/api/public/")) return next();
    try {
      const u = authUser(req);
      req.perms = u.isAdmin ? new Set(PERMS.ALL_KEYS) : (await PERMS.permissionsFor(u.username)).permissions;
      const key = ruleFor(req.method, p);
      if (key && !req.perms.has(key)) return deny(res, key);
      for (const need of exportNeeds(p, req.query)) if (!req.perms.has(need)) return deny(res, need);
      if (!req.perms.has("preise.sehen")) {
        const json = res.json.bind(res);
        res.json = (body) => json(stripPrices(body));
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

// Sichtbarkeit ohne „Alle Tickets sehen": zugewiesen, selbst angelegt, oder — mit dem Recht dazu —
// noch niemandem zugewiesen. Liefert eine SQL-Bedingung für den Alias `t`, oder null (alles sichtbar).
function visibilityCondition(req, username) {
  const perms = req.perms;
  if (!perms || perms.has("tickets.alle-sehen")) return null;
  const parts = ["t.assignee = ?", "t.created_by = ?"];
  const values = [username, username];
  if (perms.has("tickets.offene-pool-sehen")) parts.push("(t.assignee IS NULL OR t.assignee = '')");
  return { sql: `(${parts.join(" OR ")})`, values };
}
// Dieselbe Bedingung als fertiger SQL-Text (für Abfragen ohne Parameterliste wie die Übersicht);
// der Benutzername wird als SQL-Zeichenkette maskiert.
function visibilitySqlInline(req, username) {
  const v = visibilityCondition(req, username);
  if (!v) return "";
  const lit = (x) => `'${String(x).replace(/'/g, "''")}'`;
  let i = 0;
  return ` AND ${v.sql.replace(/\?/g, () => lit(v.values[i++]))}`;
}
function ticketVisible(req, row, username) {
  const perms = req.perms;
  if (!perms || perms.has("tickets.alle-sehen")) return true;
  if (!row) return false;
  if (row.assignee === username || row.created_by === username) return true;
  return perms.has("tickets.offene-pool-sehen") && !row.assignee;
}

module.exports = { permissionMiddleware, visibilityCondition, visibilitySqlInline, ticketVisible, ruleFor, stripPrices, LABELS, PERMS };
