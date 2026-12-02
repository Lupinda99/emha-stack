"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const { purgedIdsOf } = require("@emha/stack-core/customers-sync");
// customersProxy -- Server-Proxy für den zentralen Kundenstamm (`customers`). Kopie von
// know/lib/customersProxy.js (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 3): share
// bekommt wie know KEINE lokale Kundentabelle/Kopie von customers/client/customers-sync.js --
// eine Freigabe speichert den Kunden nur als Text + optionale central_id, wenn beim Anlegen aus
// dem Vorschlagsfeld (statt Freitext) gewählt wurde. Kein Byte-für-Byte-Kopiervertrag wie bei
// stack-mail.js/stack-branding.js (kein eigener Drift-Test) -- reine Logik, unverändert von know
// übernommen, weil sie schon genau das leistet, was share hier braucht. trashState() sperrt die
// öffentlichen Links von Freigaben eines Kunden im Papierkorb (server.js isPubliclyServable).
//
// Reine Logik hier (Cache-Berechnung, Filtern/Formen der Antwort), damit sie ohne Netz/Postgres
// testbar ist -- server.js reicht das echte fetch, Tests reichen ein Fake.
//
// Vertrag von GET /api/customers (server.js): { customers: [{id, number, name, active}],
// available: boolean }. Ohne Dienst-Schlüssel für den Kundenstamm: leere Liste,
// available:false -- share bleibt benutzbar (Freitext beim Kundenfeld), zeigt aber keine
// Vorschläge aus dem Kundenstamm mehr an. Dieselbe Antwort auch, wenn der Dienst nicht erreichbar
// ist -- ein flüchtiger Ausfall soll nicht als harter Fehler bei jedem Seitenaufruf auffallen,
// sondern nur als "keine Vorschläge gerade".
const DEFAULT_CACHE_MS = 60000;
const DEFAULT_TIMEOUT_MS = 5000;

function trashedIdsOf(rows) {
  const byId = new Map(rows.filter((c) => c && c.id).map((c) => [String(c.id), c]));
  const out = new Set();
  for (const id of byId.keys()) {
    let cur = byId.get(id);
    for (let hops = 0; cur && cur.mergedInto && hops < 20; hops++) cur = byId.get(String(cur.mergedInto));
    if (cur && cur.deletedAt && !cur.mergedInto) out.add(id);
  }
  return out;
}

function directoryOf(rows) {
  const byId = new Map(rows.filter((c) => c && c.id).map((c) => [String(c.id), c]));
  const names = new Map();
  const inactive = new Set();
  for (const id of byId.keys()) {
    let cur = byId.get(id);
    for (let hops = 0; cur && cur.mergedInto && hops < 20; hops++) cur = byId.get(String(cur.mergedInto));
    if (!cur || cur.mergedInto) continue;
    names.set(id, { id: String(cur.id), name: cur.name || "" });
    if (cur.status === "inaktiv" && !cur.deletedAt) inactive.add(id);
  }
  return { names, inactive };
}
const EMPTY_DIRECTORY = { names: new Map(), inactive: new Set() };

function createCustomersProxy({
  baseUrl = "http://customers:3000",
  fetchImpl,
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = null;
  let pending = null;
  let failedAt = null;

  async function fetchCustomers() {
    const res = await serviceFetch("customers", `${root}/api/internal/customers?since=0`, {
      fetch: doFetch,
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Kundenstamm antwortet mit ${res.status}`);
    const data = await res.json();
    const rows = Array.isArray(data.customers) ? data.customers : [];
    return { customers: activeCustomers(rows), trashed: trashedIdsOf(rows), purged: purgedIdsOf(rows), directory: directoryOf(rows) };
  }

  function activeCustomers(rows) {
    return rows
      .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
      .map((c) => ({ id: c.id, number: c.number || "", name: c.name, active: true }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  }

  function refresh(now) {
    if (!pending) {
      pending = fetchCustomers()
        .then((fresh) => {
          cache = { at: now, ...fresh };
          failedAt = null;
          return cache;
        })
        .catch((err) => {
          failedAt = now;
          throw err;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  }

  const isFresh = (now) => cache && now - cache.at < cacheMs;

  async function cachedPart(key, empty, now) {
    if (!serviceAuth.canCall("customers")) return empty();
    if (isFresh(now)) return cache[key];
    const recentFailure = failedAt !== null && now - failedAt < cacheMs;
    if (cache) {
      if (!recentFailure) refresh(now).catch(() => {});
      return cache[key];
    }
    if (recentFailure) return empty();
    try {
      return (await refresh(now))[key];
    } catch {
      return empty();
    }
  }

  return {
    async list(now = Date.now()) {
      if (!serviceAuth.canCall("customers")) return { customers: [], available: false };
      try {
        const { customers } = isFresh(now) ? cache : await refresh(now);
        return { customers, available: true };
      } catch {
        return { customers: [], available: false };
      }
    },

    async trashedIds(now = Date.now()) {
      return cachedPart("trashed", () => new Set(), now);
    },

    async directory(now = Date.now()) {
      return cachedPart("directory", () => EMPTY_DIRECTORY, now);
    },

    // Endgültig gelöschte Kunden (purgedAt, Audit E6) für den Kunden-Purge. Der Cache hält nur
    // ERFOLGREICHE Abrufe: nie geladen oder ohne Anbindung = leere Menge = nichts löschen.
    async purgedIds(now = Date.now()) {
      return cachedPart("purged", () => new Set(), now);
    },

    // Für die öffentlichen Links (Audit E6, 2026-12-02): wie trashedIds(), sagt aber zusätzlich,
    // ob der Stand überhaupt je geladen wurde. Nie geladen (Kaltstart, Kundenstamm weg) heißt
    // „unbekannt“ — der Aufrufer sperrt dann kundenbezogene Links, statt sie offen auszuliefern.
    // Ohne Anbindung an den Kundenstamm gibt es keinen Papierkorb: dann gilt der Stand als geladen.
    async trashState(now = Date.now()) {
      if (!serviceAuth.canCall("customers")) return { loaded: true, ids: new Set() };
      const ids = await cachedPart("trashed", () => null, now);
      return ids ? { loaded: true, ids } : { loaded: false, ids: new Set() };
    },

    _clearCache() {
      cache = null;
    },
  };
}

// Öffentlich nicht ausliefern: Freigabe eines Kunden im Papierkorb (auch endgültig gelöscht) oder
// kundenbezogene Freigabe, solange der Papierkorb-Stand unbekannt ist (fail-closed).
function blockedByCustomer(entry, state) {
  const id = entry && entry.customerCentralId;
  if (!id) return false;
  if (!state || !state.loaded) return true;
  return state.ids.has(String(id));
}

module.exports = { createCustomersProxy, trashedIdsOf, directoryOf, blockedByCustomer };
