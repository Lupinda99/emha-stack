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
  let cache = null; // { at, data, trashed }
  let trashFailedAt = null;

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
      const rows = Array.isArray(data.customers) ? data.customers : [];
      // Kunden im zentralen Papierkorb (deletedAt, auch nach dem endgültigen Löschen): ihre
      // Datensätze blendet die App aus (lib/customer-trash.js). Zusammengeführte zählen nicht dazu.
      const trashed = new Set(rows.filter((c) => c && c.id && c.deletedAt).map((c) => String(c.id)));
      const customers = rows
        .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
        .map((c) => ({ id: c.id, number: c.number || null, name: c.name, active: true }))
        .sort((a, b) => a.name.localeCompare(b.name, "de"));
      return { data: { customers, available: true }, trashed };
    } finally {
      clearTimeout(timer);
    }
  }

  async function load() {
    if (cache && now() - cache.at < cacheMs) return cache;
    const fresh = await fetchFresh();
    cache = { at: now(), ...fresh };
    return cache;
  }

  function warn(err) {
    if (log && typeof log.warn === "function") {
      log.warn(`customers-proxy (${app}): Abruf fehlgeschlagen: ${(err && err.message) || err}`);
    }
  }

  return {
    // Liefert { customers:[{id,number,name,active}], available } — Fehler werden geschluckt
    // (die App läuft ohne Kundenstamm weiter, das Auswahlfeld degradiert zu Freitext).
    async list() {
      if (!secret) return { customers: [], available: false };
      try {
        return (await load()).data;
      } catch (err) {
        warn(err);
        return { customers: [], available: false };
      }
    },

    // Kennungen der Kunden im zentralen Papierkorb, derselbe Abruf/Cache wie list(). Ohne Secret
    // oder wenn der Kundenstamm nicht antwortet: leere Menge -- dann wird NICHTS ausgeblendet.
    // Ein Fehlschlag wird ebenfalls cacheMs lang gemerkt: sonst wartete bei totem Kundenstamm jeder
    // Listenaufruf erneut bis zum Timeout.
    async trashedIds() {
      if (!secret) return new Set();
      if (trashFailedAt !== null && now() - trashFailedAt < cacheMs) return new Set();
      try {
        const ids = (await load()).trashed;
        trashFailedAt = null;
        return ids;
      } catch (err) {
        warn(err);
        trashFailedAt = now();
        return new Set();
      }
    },
  };
}

module.exports = { createCustomersProxy };
