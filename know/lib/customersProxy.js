"use strict";
// customersProxy -- Server-Proxy für den zentralen Kundenstamm (`customers`), für know
// (Variante B des Integrations-Auftrags docs/superpowers/plans/2026-09-21-kundenstamm-integration-
// auftrag.md: know speichert Kundennamen nur als Text, KEINE lokale Kundentabelle, KEINE Kopie der
// Client-Bibliothek customers/client/customers-sync.js).
//
// Reine Logik hier (Cache-Berechnung, Filtern/Formen der Antwort), damit sie ohne Netz/Postgres
// testbar ist -- server.js reicht das echte fetch, Tests reichen ein Fake (siehe
// test/customersProxy.test.js).
//
// Vertrag von GET /api/customers (server.js): { customers: [{id, number, name, active}],
// available: boolean }. Ohne konfiguriertes CUSTOMERS_INTERNAL_SECRET: leere Liste,
// available:false -- know bleibt benutzbar (Freitext beim Kundenfeld), zeigt aber keine
// Vorschläge/Filteroptionen aus dem Kundenstamm mehr an. Dieselbe Antwort auch, wenn der Dienst
// nicht erreichbar ist -- ein flüchtiger Ausfall soll nicht als harter Fehler bei jedem
// Seitenaufruf auffallen, sondern nur als "keine Vorschläge gerade".
const DEFAULT_CACHE_MS = 60000;
const DEFAULT_TIMEOUT_MS = 5000;

function createCustomersProxy({
  baseUrl = "http://customers:3000",
  secret,
  fetchImpl,
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = null; // { at, customers }

  async function fetchActiveCustomers() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(`${root}/api/internal/customers?since=0`, {
        headers: { "X-Internal-Auth": secret, accept: "application/json" },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`Kundenstamm antwortet mit ${res.status}`);
    const data = await res.json();
    const rows = Array.isArray(data.customers) ? data.customers : [];
    // "nur aktive": ein Tombstone (deletedAt) oder eine Zusammenführung (mergedInto) zählt nicht
    // mehr als eigener, wählbarer Kunde -- dieselbe Regel wie sync.pull() in customers-sync.js.
    return rows
      .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
      .map((c) => ({ id: c.id, number: c.number || "", name: c.name, active: true }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  }

  return {
    // `now` ist injizierbar für Tests (deterministische Cache-Prüfung ohne echten Timer).
    async list(now = Date.now()) {
      if (!secret) return { customers: [], available: false };
      if (cache && now - cache.at < cacheMs) return { customers: cache.customers, available: true };
      try {
        const customers = await fetchActiveCustomers();
        cache = { at: now, customers };
        return { customers, available: true };
      } catch {
        // Nicht erreichbar/Fehler: wie "ohne Secret" behandeln, damit das Frontend einheitlich auf
        // Freitext umschaltet, statt einen möglicherweise veralteten Stand als aktuell auszugeben.
        return { customers: [], available: false };
      }
    },

    _clearCache() {
      cache = null;
    },
  };
}

module.exports = { createCustomersProxy };
