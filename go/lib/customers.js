// Kunden-Proxy für den zentralen Kundenstamm (`customers`, siehe docs/module/customers.md).
//
// go ist eine "Variante B"-App im Integrations-Auftrag (docs/superpowers/plans/
// 2026-09-21-kundenstamm-integration-auftrag.md): kein lokaler Kunden-Cache, keine Kopie von
// customers/client/customers-sync.js. Dieser Proxy beliefert nur die Kunden-Combobox in den
// Anlegen-Dialogen der Carrier/Kampagnen. Gecacht für 60s, damit ein mehrfach geöffnetes Formular
// den Kundenstamm nicht bei jedem Klick erneut anfragt.
"use strict";

const DEFAULT_CACHE_MS = 60000;
const DEFAULT_TIMEOUT_MS = 3000;

function createCustomersProxy({ baseUrl, secret, app = "go", cacheMs = DEFAULT_CACHE_MS, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl } = {}) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = { at: 0, customers: [] };

  async function list() {
    if (!secret) return { customers: [], available: false };
    if (cache.at && Date.now() - cache.at < cacheMs) return { customers: cache.customers, available: true };
    try {
      const res = await doFetch(`${root}/api/internal/customers?since=0`, {
        headers: { "X-Internal-Auth": secret, "X-Origin-App": app, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rows = Array.isArray(data.customers) ? data.customers : [];
      // "nur aktive": derselbe Begriff wie in customers-sync.js — nicht per Soft-Delete verschwunden
      // und nicht in einen anderen Kunden zusammengeführt. Das Business-Feld `status` (aktiv/
      // inaktiv/interessent) ist etwas anderes und schließt einen Interessenten hier NICHT aus.
      const customers = rows
        .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
        .map((c) => ({ id: c.id, number: c.number || null, name: c.name, active: true }))
        .sort((a, b) => a.name.localeCompare(b.name, "de"));
      cache = { at: Date.now(), customers };
      return { customers, available: true };
    } catch {
      // Netzfehler, Timeout oder eine Fehlerantwort: die UI fällt auf ein Freitextfeld zurück,
      // nichts stürzt ab. Ein vorher gefüllter Cache wird bewusst NICHT weiterserviert — ein
      // veralteter Kundenstamm-Stand wäre in einer Auswahlliste schwerer zu erkennen als sein Fehlen.
      return { customers: [], available: false };
    }
  }

  // Existenzprüfung für eine central_id (Wunsch 3: /api/internal-Cockpit-Route soll bei einer
  // unbekannten central_id 404 statt stillschweigend 0 liefern). Nutzt denselben 60s-Cache wie
  // list() — kein zusätzlicher Netzwerk-Rundweg je Aufruf. Liefert `null`, wenn der Kundenstamm
  // gerade nicht erreichbar ist (dann kann go "unbekannt" nicht von "Netzfehler" unterscheiden und
  // degradiert lieber zu den bisherigen Nullwerten, statt fälschlich 404 zu antworten).
  async function exists(centralId) {
    const { customers, available } = await list();
    if (!available) return null;
    return customers.some((c) => c.id === centralId);
  }

  return { list, exists };
}

module.exports = { createCustomersProxy };
