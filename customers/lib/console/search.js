// Suche der Command Palette: eigene Kundensuche + Fan-out an `GET /api/internal/search` aller
// berechtigten Module, dazu die Gruppen „Aktionen" und „Module".
//
// Aktionen führen ausschließlich zu regulären App-Routen mit vorbelegtem Formular — nie zu einer
// ausführenden Schnittstelle (Sicherheitsbericht 3.4). Die Palette darf nichts tun, was ein
// Bestätigungsdialog sonst abfängt.
//
// Die eigene Kundensuche gibt nie Geheimnisse heraus: Name, Kurzname, Nummer, Ort und die
// E-Mail-Adresse eines Ansprechpartners — mehr nicht.
"use strict";

const { fanout, sanitizeSearchResults } = require("./fanout");
const { circleKey, filterByCustomerRef } = require("./scope-filter");
const { allowedWithCapability, allowedSlugs, bySlug, isAllowed, moduleUrl, MODULES, SEARCH_GROUP_OF_MODULE } = require("./modules");

const TTL_MS = 10000;
const MIN_QUERY = 2;
const MAX_LIMIT = 20;

// Reihenfolge der Gruppen ist fest (UX-Konzept Abschnitt 2) — eine Gruppe ohne Treffer fällt weg,
// „Aktionen" und „Module" erscheinen auch ohne Eingabe.
const GROUP_ORDER = ["customers", "tickets", "devices", "docs", "runbooks", "knowledge", "monitors", "actions", "modules"];
const GROUP_LABELS = {
  customers: "Kunden",
  tickets: "Tickets",
  devices: "Geräte",
  docs: "Dokumentation",
  runbooks: "Runbooks",
  knowledge: "Wissen",
  monitors: "Monitore",
  actions: "Aktionen",
  modules: "Module",
};

// Ein Modul darf den Typ seiner Treffer selbst benennen; passt er auf keine bekannte Gruppe,
// landet der Treffer in der Standardgruppe seines Moduls.
const TYPE_GROUP = {
  customer: "customers", kunde: "customers",
  ticket: "tickets",
  device: "devices", geraet: "devices", "gerät": "devices", host: "devices",
  document: "docs", dokument: "docs", doc: "docs", note: "docs", location: "docs", asset: "docs",
  runbook: "runbooks",
  knowledge: "knowledge", article: "knowledge", entry: "knowledge", wissen: "knowledge",
  monitor: "monitors", check: "monitors", alarm: "monitors",
};

function normalizeQuery(raw) {
  return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim().slice(0, 100);
}

function normalizeLimit(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_LIMIT, Math.floor(n)) : MAX_LIMIT;
}

// Eigene Kundensuche. Kein LIKE auf Notizen und keine Chiffrate — hier steht nur, was auch in
// der Kundenliste steht.
// `%` und `_` sind LIKE-Platzhalter. Ohne Maskierung liefert die Eingabe `%` in der
// Befehlspalette die gesamte Kundenliste und `_` trifft jedes einzelne Zeichen. Maskiert wird mit
// `\`, deshalb steht an jeder LIKE-Klausel ein ESCAPE (gleiche Fassung wie tickets/lib/console.js).
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&");
}

function searchCustomers(db, q, { limit, env = process.env, scope = null }) {
  // Kundenkreis (Rechte je Kunde): ohne scope kein Filter, mit scope nur sichtbare Kunden.
  const visible = scope ? scope.sql("c.id") : "TRUE";
  const like = `%${escapeLike(q)}%`;
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.short_name, c.number, c.city, c.status
         FROM customers c
        WHERE c.deleted_at IS NULL AND c.merged_into IS NULL AND c.purged_at IS NULL AND ${visible}
          AND (c.name LIKE ? ESCAPE '\\' OR c.short_name LIKE ? ESCAPE '\\' OR c.number LIKE ? ESCAPE '\\' OR c.city LIKE ? ESCAPE '\\'
               OR c.id IN (SELECT customer_id FROM contacts WHERE deleted_at IS NULL AND (name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')))
        ORDER BY c.name COLLATE NOCASE ASC LIMIT ?`
    )
    .all(like, like, like, like, like, like, limit);
  const base = moduleUrl("customers", env);
  const needle = q.toLowerCase();
  return rows.map((r) => ({
    type: "customer",
    label: r.name,
    sub: [r.number, r.city].filter(Boolean).join(" · ") || null,
    url: `${base}/#/kunden/${encodeURIComponent(r.id)}`,
    customer: { id: r.id, name: r.name },
    // Ein Treffer am Wortanfang wiegt schwerer als einer mitten im Namen.
    score: String(r.name).toLowerCase().startsWith(needle) ? 100 : 50,
    module: "customers",
  }));
}

// Schnellzugriffe. `customer` ist der aktive Kunde — er ist ein UI-Zustand, keine Autorisierung:
// die Zielroute prüft das Recht selbst.
function actionResults(q, { groups, customer, env = process.env, scope = null }) {
  const out = [];
  const needle = q.toLowerCase();
  const matches = (label) => !q || label.toLowerCase().includes(needle);

  if (customer && isAllowed(bySlug("tickets"), groups)) {
    const label = `Neues Ticket für ${customer.name}`;
    if (matches(label) || matches("ticket")) {
      out.push({
        type: "action", label, sub: "Service Desk, Formular vorbelegt",
        url: `${moduleUrl("tickets", env)}/#/new?customer=${encodeURIComponent(customer.id)}`,
        customer: { id: customer.id, name: customer.name }, score: 40, module: "tickets",
      });
    }
  }
  // Kunden anlegen dürfen nur Unbeschränkte (Rechte je Kunde).
  const mayCreate = !scope || scope.all;
  if (mayCreate && isAllowed(bySlug("customers"), groups) && (matches("Neuer Kunde") || matches("kunde anlegen"))) {
    out.push({
      type: "action", label: "Neuer Kunde", sub: "Kundenstamm",
      url: `${moduleUrl("customers", env)}/#/kunden?neu=1`,
      customer: null, score: 30, module: "customers",
    });
  }
  return out;
}

// Modulnamen-Treffer: „lookup" tippen und direkt dorthin springen.
function moduleResults(q, { groups, env = process.env }) {
  const needle = q.toLowerCase();
  const allowed = new Set(allowedSlugs(groups));
  return MODULES
    .filter((m) => allowed.has(m.slug))
    .filter((m) => !q || m.slug.includes(needle) || m.label.toLowerCase().includes(needle))
    .slice(0, MAX_LIMIT)
    .map((m) => ({
      type: "module", label: m.label, sub: m.slug,
      url: moduleUrl(m.slug, env), customer: null,
      score: m.slug === needle ? 60 : 20, module: m.slug,
    }));
}

function groupOf(result) {
  const type = String(result.type || "").toLowerCase();
  const byType = TYPE_GROUP[type] || TYPE_GROUP[type.split(/[\s(]/)[0]];
  if (byType) return byType;
  return SEARCH_GROUP_OF_MODULE[result.module] || "docs";
}

async function search(db, { q: rawQ, limit: rawLimit, groups = [], actor = "", uid = "", customer = null, scope = null, fetchImpl, cache, timeoutMs, env = process.env } = {}) {
  const q = normalizeQuery(rawQ);
  const limit = normalizeLimit(rawLimit);
  const buckets = new Map(GROUP_ORDER.map((k) => [k, []]));
  const push = (key, list) => { if (buckets.has(key)) buckets.get(key).push(...list); };

  let degraded = [];
  if (q.length >= MIN_QUERY) {
    push("customers", searchCustomers(db, q, { limit, env, scope }));
    const mods = allowedWithCapability("search", groups);
    const suffix = customer ? `&customer=${encodeURIComponent(customer.id)}` : "";
    const r = await fanout(mods, {
      capability: "search",
      pathname: (m) => `${m.searchPath || "/api/internal/search"}?q=${encodeURIComponent(q)}&limit=${limit}${suffix}`,
      cache, ttlMs: TTL_MS,
      keyOf: (m) => `search:${m.slug}:${q}:${limit}:${customer ? customer.id : ""}`,
      actor, groups, uid, circle: circleKey(scope), timeoutMs, fetchImpl,
    });
    degraded = r.degraded;
    for (const entry of r.results) {
      // Schutznetz Kundenkreis: Treffer fremder Kunden und Treffer ohne Kunde fallen für Beschränkte weg.
      for (const result of filterByCustomerRef(sanitizeSearchResults(entry.data, entry.slug), scope)) push(groupOf(result), [result]);
    }
  }
  push("actions", actionResults(q, { groups, customer, env, scope }));
  push("modules", moduleResults(q, { groups, env }));

  const out = [];
  for (const key of GROUP_ORDER) {
    const results = (buckets.get(key) || []).sort((a, b) => b.score - a.score).slice(0, limit);
    if (results.length) out.push({ key, label: GROUP_LABELS[key], results });
  }
  return { groups: out, degraded, query: q };
}

module.exports = { search, searchCustomers, actionResults, moduleResults, normalizeQuery, normalizeLimit, escapeLike, GROUP_ORDER, GROUP_LABELS, MIN_QUERY, TTL_MS };
