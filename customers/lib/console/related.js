// „Verknüpft" (Paket objektref, 2026-10-01): zu einer Objektreferenz `emha:<app>:<typ>:<id>` die
// Verknüpfungen aus allen Apps. Fan-out an `GET /api/internal/related?ref=…` jedes Moduls mit der
// Fähigkeit `related` (modules.js), das der Nutzer sehen darf — dieselbe Rechteregel und derselbe
// Aufrufer-Kontext (X-Console-Actor/-Groups) wie bei Attention und Suche. Jedes Modul prüft die
// Rechte des Aufrufers ZUSÄTZLICH selbst und antwortet ohne Recht leer (zweifacher Filter).
//
// Antwort: { ref, groups: [{ app, appLabel, key, title, count, summary, items: [{ ref, title, url,
// state, tone, when }], moreUrl }], degraded }. Höchstens fünf Einträge je Gruppe, höchstens sechs
// Gruppen je Modul. Fremde Antworten werden wie im übrigen Fan-out misstrauisch gelesen (fanout.js):
// Typ und Länge jedes Feldes, Links nur http(s), Referenzen nur über parseRef, `app` erzwungen.
// Geheimnisse kommen hier nie an — die Module liefern bei Zugangsdaten nur eine Zahl.
//
// Cache: 30 s je (Nutzer, ref) — der Schlüssel des Fan-outs trägt Gruppen UND Aufrufer
// (fanout.js#groupScope), weil die Module nach seinen Rechten filtern.
"use strict";

const { fanout, text, httpUrl } = require("./fanout");
const { circleKey, filterRelatedGroups } = require("./scope-filter");
const { allowedWithCapability } = require("./modules");
const { parseRef } = require("@emha/stack-core/object-ref");

const TTL_MS = 30000;
const MAX_ITEMS = 5;
const MAX_GROUPS_PER_MODULE = 6;
const TONES = ["ok", "warn", "danger", "info"];

function isoOrNull(value) {
  const s = text(value, 40);
  return s && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null;
}

function countOrNull(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1e9 ? value : null;
}

function sanitizeItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = text(raw.title, 200);
  if (!title) return null;
  const ref = typeof raw.ref === "string" ? parseRef(raw.ref) : null;
  return {
    ref: ref ? ref.ref : null,
    title,
    url: httpUrl(raw.url),
    state: text(raw.state, 30),
    tone: TONES.includes(raw.tone) ? raw.tone : null,
    when: isoOrNull(raw.when),
  };
}

// Gruppen eines Moduls. Eine Gruppe ohne Titel oder ohne jeden Inhalt (Zahl 0 und keine Einträge)
// fällt weg — der Chip soll nie „0 Tickets" sagen.
function sanitizeRelatedGroups(raw, slug, appLabel) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.groups)) return [];
  const out = [];
  for (const g of raw.groups.slice(0, 20)) {
    if (!g || typeof g !== "object") continue;
    const title = text(g.title, 60);
    if (!title) continue;
    const items = Array.isArray(g.items) ? g.items.slice(0, 50).map(sanitizeItem).filter(Boolean).slice(0, MAX_ITEMS) : [];
    const count = countOrNull(g.count);
    if (!items.length && !count) continue;
    out.push({
      app: slug,
      appLabel: appLabel || slug,
      key: text(g.key, 40),
      title,
      count,
      summary: text(g.summary, 80) || (count !== null ? `${count} ${title}` : title),
      // Kurzer Zusatz für Gruppen ohne Einträge (doku-Zugangsdaten: „3 vorhanden" — nur die Zahl).
      detail: text(g.detail, 80),
      items,
      moreUrl: httpUrl(g.moreUrl),
    });
    if (out.length >= MAX_GROUPS_PER_MODULE) break;
  }
  return out;
}

// `query` ist bereits geprüft (object-ref.js parseRelatedQuery, in console-api.js). Ein Kunde als
// Referenz bringt sich selbst als Kundenkontext mit; ein unbekannter, zusammengeführter oder
// gelöschter Kunde liefert nichts — und fragt kein Modul.
async function related(db, { query, groups = [], actor = "", uid = "", scope = null, fetchImpl, cache, timeoutMs, isLiveCustomer } = {}) {
  const ref = query.ref;
  let customer = query.customer || null;
  if (ref.app === "customers" && ref.type === "customer") {
    if (typeof isLiveCustomer === "function" && !isLiveCustomer(ref.id)) return { ref: ref.ref, groups: [], degraded: [] };
    // Fremder Kunde (Rechte je Kunde): wie ein unbekannter — leer, kein Modul wird gefragt.
    if (scope && !scope.has(ref.id)) return { ref: ref.ref, groups: [], degraded: [] };
    customer = ref.id;
  } else if (scope && !(scope.all && scope.strict === scope)) {
    // Review Welle 1 (2026-12-08): Ticket-, Geräte- und andere Verweise tragen keine Kundenkennung, und die
    // Module filtern ihre Antwort noch nicht nach Kundenkreis (Welle 2). Bis dahin bekommen Beschränkte
    // „Verknüpft" nur für Kunden ihres Kreises.
    return { ref: ref.ref, groups: [], degraded: [] };
  }
  const params = new URLSearchParams({ ref: ref.ref });
  if (customer) params.set("customer", customer);
  if (query.label) params.set("label", query.label);
  const qs = params.toString();

  const mods = allowedWithCapability("related", groups);
  const r = await fanout(mods, {
    capability: "related",
    pathname: `/api/internal/related?${qs}`,
    cache, ttlMs: TTL_MS,
    keyOf: (m) => `related:${m.slug}:${qs}`,
    actor, groups, uid, circle: circleKey(scope), timeoutMs, fetchImpl,
  });
  const out = [];
  for (const entry of r.results) out.push(...sanitizeRelatedGroups(entry.data, entry.slug, entry.label));
  return { ref: ref.ref, groups: filterRelatedGroups(out, scope), degraded: r.degraded };
}

module.exports = { related, sanitizeRelatedGroups, sanitizeItem, TTL_MS, MAX_ITEMS, MAX_GROUPS_PER_MODULE, TONES };
