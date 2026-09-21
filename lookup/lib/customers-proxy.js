"use strict";

// Server-Proxy zum zentralen Kundenstamm (Variante B, siehe
// docs/superpowers/specs/2026-09-21-kundenstamm-design.md und docs/module/customers.md).
//
// lookup hat KEINEN lokalen Kundencache und KEINE Kopie von customers/client/customers-sync.js —
// der Kundenname bleibt Freitext auf dem Watchlist-Eintrag (Spalte "customer"), zusätzlich wird
// additiv eine central_id gespeichert, wenn der Eintrag über das Auswahlfeld angelegt wurde. Diese
// Datei liefert nur die aktive Kundenliste für die Combobox — ein GET, kein Schreiben.
//
// Verhalten:
//   - ohne CUSTOMERS_INTERNAL_SECRET in der Umgebung: kein Aufruf, { customers: [], available:false }
//   - 60s In-Memory-Cache (der Browser darf beim Tippen in der Combobox nicht bei jedem Tastendruck
//     den Kundenstamm treffen)
//   - Netzfehler/Timeout/HTTP-Fehler: { customers: [], available:false }, NICHT gecacht (nächster
//     Aufruf versucht es erneut, statt 60s auf einem Fehlschlag sitzen zu bleiben)
//   - nur aktive Kunden (kein deletedAt, kein mergedInto), nach Name sortiert

const DEFAULT_CACHE_MS = 60000;
const DEFAULT_TIMEOUT_MS = 3000;

function createCustomersProxy({
  app,
  baseUrl = "http://customers:3000",
  secret,
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl,
  now = () => Date.now(),
  log = console,
} = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = null; // { at, data }

  async function fetchFresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${root}/api/internal/customers?since=0`, {
        headers: { "X-Internal-Auth": secret || "", "X-Origin-App": app, accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const customers = (Array.isArray(data.customers) ? data.customers : [])
        .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
        .map((c) => ({ id: c.id, number: c.number || null, name: c.name, active: true }))
        .sort((a, b) => a.name.localeCompare(b.name, "de"));
      return { customers, available: true };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    // Liefert { customers:[{id,number,name,active}], available } — Fehler werden geschluckt
    // (die App läuft ohne Kundenstamm weiter, das Auswahlfeld degradiert zu Freitext).
    async list() {
      if (!secret) return { customers: [], available: false };
      if (cache && now() - cache.at < cacheMs) return cache.data;
      try {
        const data = await fetchFresh();
        cache = { at: now(), data };
        return data;
      } catch (err) {
        if (log && typeof log.warn === "function") {
          log.warn(`customers-proxy (${app}): Abruf fehlgeschlagen: ${(err && err.message) || err}`);
        }
        return { customers: [], available: false };
      }
    },
  };
}

module.exports = { createCustomersProxy };
