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
const { callModule, sanitizeSummaryItems, groupScope, TIMEOUT_MS } = require("./console/fanout");

// Neun seit dem Grundschutz (doku Paket G2): doku liefert Geräte, Standorte, Alarme, Dokumente, Abläufe,
// Reifegrad, RMM-Abdeckung, Gesundheitsscore und Grundschutz — bei acht fiel die letzte Kachel weg.
const MAX_ITEMS = 9;
// Tätigkeiten (kind "activity", „Letzte Tätigkeiten") zählen NICHT gegen die Kachelzeilen (MAX_ITEMS):
// sonst verdrängten fünf Tätigkeiten die Vertragszeilen, deren Reihenfolge tickets extra so gelegt
// hat, dass sie unter die Kappung passen. Sie bekommen eine eigene Obergrenze.
const MAX_ACTIVITIES = 5;
// Einzelne stille Rechner von doku (kind "device", Vertrag 2.2: bis zu fünf, „welcher Rechner ist still") — ebenfalls
// außerhalb der Kachelzeilen (MAX_ITEMS). Seit RMM-Abdeckung und Gesundheitsscore dazukamen, füllten die Kacheln die
// damals acht Zeilen allein und die Rechner fielen bei jedem Kunden still weg (Q1, Plan Welle D1).
const MAX_DEVICES = 5;
const UNREACHABLE = "nicht erreichbar";

function sanitizeItems(raw) {
  const all = sanitizeSummaryItems(raw, { maxItems: MAX_ITEMS + MAX_DEVICES + MAX_ACTIVITIES });
  const items = all.filter((i) => i.kind !== "activity" && i.kind !== "device").slice(0, MAX_ITEMS);
  const devices = all.filter((i) => i.kind === "device").slice(0, MAX_DEVICES);
  const activities = all.filter((i) => i.kind === "activity").slice(0, MAX_ACTIVITIES);
  return items.concat(devices, activities);
}

const CACHE_TTL_MS = 15000;

// Kacheln und Zeilen mit eigenem Recht (`perm`, vom Modul gesetzt — doku: "rmm.view" für alles aus dem RMM)
// bekommt nur, wer dieses Recht hat; das Feld selbst verlässt den Kundenstamm nicht (Nachbesserung Welle G).
// Eine freie Kachel kann außerdem eine volle Fassung für Aufrufer mit einem Recht tragen (`withPerm: { perm, value,
// severity }`, Nachbesserung Welle J – doku „Geräte … davon n mit Problemen“ zählt offene RMM-Alarme mit): wer das Recht
// hat, bekommt `value`/`severity` daraus, alle anderen die der Kachel selbst; `withPerm` verlässt den Kundenstamm nie.
// Eine NEUE Hülle statt Änderung: das Ergebnis kann aus dem Zwischenspeicher stammen und gilt für den nächsten
// Aufrufer unverändert. `can(key)` ist die Rechteprüfung des Aufrufers (Admins: immer wahr).
function withoutGatedItems(apps, can) {
  const gated = (item) => item && (item.perm || item.withPerm);
  return (Array.isArray(apps) ? apps : []).map((app) => {
    if (!app || !Array.isArray(app.items) || !app.items.some(gated)) return app;
    const items = [];
    for (const item of app.items) {
      if (!gated(item)) {
        items.push(item);
        continue;
      }
      if (item.perm && !can(item.perm)) continue;
      const { perm, withPerm, ...rest } = item;
      items.push(withPerm && can(withPerm.perm)
        ? { ...rest, value: withPerm.value, ...(withPerm.severity ? { severity: withPerm.severity } : {}) }
        : rest);
    }
    return { ...app, items };
  });
}

async function appSummary(app, centralId, { timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "", cache = null, actor = "", groups = [], uid = "", circle = "" } = {}) {
  // Der Schlüssel enthält den Kunden: eine 404 heißt hier „diese App kennt DIESEN Kunden nicht"
  // und darf deshalb nie im modulweiten Negativ-Cache landen.
  // Der Aufrufer gehört in den Schlüssel: tickets blendet Beträge nach seinen Rechten ein (Welle 3b, B3).
  const key = `summary:${app.slug}:${centralId}:${groupScope(groups, actor, circle)}`;
  if (cache) {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    // Der Breaker gilt modulweit: drei Zeitüberschreitungen hintereinander sind kein Kundenthema.
    if (cache.isOpen(app.slug)) return { slug: app.slug, label: app.label, ok: false, items: [], error: UNREACHABLE };
  }
  // `?name=`: Apps ohne eigenen Kunden-Cache (know, go, lookup) zaehlen Alteintraege nur ueber
  // den Freitext-Kundennamen — der Name reist deshalb als optionaler Parameter mit.
  const pathname = summaryPath(centralId) + (name ? "?name=" + encodeURIComponent(name) : "");
  const r = await callModule(app.slug, pathname, { timeoutMs, fetchImpl, actor, groups, uid });
  let out;
  if (r.ok) {
    out = { slug: app.slug, label: app.label, ok: true, items: sanitizeItems(r.data), known: true };
  } else if (r.reason === "unavailable") {
    // 404 heißt: die App kennt diesen Kunden nicht (oder hat den Endpunkt nicht) — das ist kein
    // Ausfall, sondern eine leere Kachel.
    out = { slug: app.slug, label: app.label, ok: true, items: [], known: false };
  } else {
    out = { slug: app.slug, label: app.label, ok: false, items: [], error: UNREACHABLE };
  }
  if (cache) {
    if (r.reason === "timeout") cache.noteTimeout(app.slug);
    else cache.noteSuccess(app.slug);
    cache.set(key, out, CACHE_TTL_MS);
  }
  return out;
}

// `apps` ist bereits auf die Rechte des Aufrufers gefiltert (server.js) — was hier ankommt, darf
// gefragt werden. Dieselbe Regel wie in der Console: ein Modul, für das der Nutzer keine Gruppe
// hat, wird nicht angefragt, sonst wäre die Kundenakte die Umgehung der Authentik-Policy.
// `circle`: Kundenkreis des Aufrufers (console/scope-filter.js circleKey) im Cache-Schlüssel, Rechte je Kunde.
async function cockpit(centralId, { apps = COCKPIT_APPS, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "", cache = null, actor = "", groups = [], uid = "", circle = "" } = {}) {
  const results = await Promise.all(apps.map((app) => appSummary(app, centralId, { timeoutMs, fetchImpl, name, cache, actor, groups, uid, circle })));
  return { apps: results, checkedAt: Date.now() };
}

module.exports = { cockpit, appSummary, sanitizeItems, withoutGatedItems, TIMEOUT_MS, UNREACHABLE, MAX_ITEMS, MAX_ACTIVITIES, MAX_DEVICES, CACHE_TTL_MS };
