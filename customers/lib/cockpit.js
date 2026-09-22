// Kunden-Cockpit: fragt alle Apps aus lib/apps.js PARALLEL nach ihren Zahlen zu einem Kunden.
// Jede App bekommt 3 Sekunden; wer nicht antwortet, bekommt eine Kachel "nicht erreichbar".
// Ein Fehler einer App darf nie die Kundenakte kippen — deshalb fängt jede Abfrage für sich.
//
// Seit der Operations Console (2026-09-22) benutzt das Cockpit denselben Unterbau wie der
// Console-Fan-out: `callModule()` für den Aufruf, `sanitizeSummaryItems()` für das misstrauische
// Lesen der Antwort. Neu ist dabei nur das optionale Feld `kind` (ticket|device|alarm|backup|
// license|runbook|contract|change|count) samt `severity`/`meta`, mit dem eine Kachel typisiert
// statt als Fließtext rendert. Module, die noch das alte `{label, value, url}` liefern, ändern
// sich nicht.
"use strict";
const { COCKPIT_APPS, summaryPath } = require("./apps");
const { callModule, sanitizeSummaryItems, TIMEOUT_MS } = require("./console/fanout");

const MAX_ITEMS = 8;
const UNREACHABLE = "nicht erreichbar";

function sanitizeItems(raw) {
  return sanitizeSummaryItems(raw, { maxItems: MAX_ITEMS });
}

async function appSummary(app, centralId, { secret, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "" } = {}) {
  // `?name=`: Apps ohne eigenen Kunden-Cache (know, go, lookup) zaehlen Alteintraege nur ueber
  // den Freitext-Kundennamen — der Name reist deshalb als optionaler Parameter mit.
  const pathname = summaryPath(centralId) + (name ? "?name=" + encodeURIComponent(name) : "");
  const r = await callModule(app.slug, pathname, { secret, timeoutMs, fetchImpl });
  if (r.ok) return { slug: app.slug, label: app.label, ok: true, items: sanitizeItems(r.data), known: true };
  // 404 heißt: die App kennt diesen Kunden nicht (oder hat den Endpunkt nicht) — das ist kein
  // Ausfall, sondern eine leere Kachel.
  if (r.reason === "unavailable") return { slug: app.slug, label: app.label, ok: true, items: [], known: false };
  return { slug: app.slug, label: app.label, ok: false, items: [], error: UNREACHABLE };
}

async function cockpit(centralId, { apps = COCKPIT_APPS, secret, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "" } = {}) {
  const results = await Promise.all(apps.map((app) => appSummary(app, centralId, { secret, timeoutMs, fetchImpl, name })));
  return { apps: results, checkedAt: Date.now() };
}

module.exports = { cockpit, appSummary, sanitizeItems, TIMEOUT_MS, UNREACHABLE, MAX_ITEMS };
