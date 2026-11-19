"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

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

// Kennungen der Kunden im zentralen Papierkorb. Eine Zusammenführung setzt bei der Quelle
// `mergedInto` UND `deletedAt` (customers/lib/merge.js) -- das ist KEIN Papierkorb: die Daten
// gehören jetzt dem Zielkunden. Deshalb wird jede Kennung über `mergedInto` bis zum Endkunden
// aufgelöst; im Papierkorb ist sie nur, wenn DER gelöscht und selbst nicht zusammengeführt ist.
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

// Kennungen, deren Endkunde im Kundenstamm ENDGÜLTIG gelöscht ist (`purgedAt`, Papierkorb-Frist
// abgelaufen) — L-10: lookup entfernt dann Verlauf und Watchlist-Einträge dieser Kunden. Auch
// Kennungen, die in einen inzwischen endgültig gelöschten Kunden zusammengeführt wurden.
function purgedIdsOf(rows) {
  const byId = new Map(rows.filter((c) => c && c.id).map((c) => [String(c.id), c]));
  const out = new Set();
  for (const id of byId.keys()) {
    let cur = byId.get(id);
    if (cur.purgedAt) {
      out.add(id);
      continue;
    }
    for (let hops = 0; cur && cur.mergedInto && hops < 20; hops++) cur = byId.get(String(cur.mergedInto));
    if (cur && cur.purgedAt) out.add(id);
  }
  return out;
}

// Stand je Kundenkennung für Listen (2026-09-24): der Endkunde nach Zusammenführungen mit seinem
// AKTUELLEN Namen (Datensätze tragen den Namen zum Anlagezeitpunkt als Freitext) und die Kennungen,
// deren Endkunde den Status „inaktiv“ hat — deren Datensätze blenden Listen standardmäßig aus.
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
  app,
  baseUrl = "http://customers:3000",
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl,
  now = () => Date.now(),
  log = console,
} = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = null; // letzter ERFOLGREICHER Abruf: { at, data, trashed }
  let pending = null; // laufender Abruf -- gleichzeitige Aufrufer teilen ihn
  let failedAt = null; // letzter Fehlschlag (nur für trashedIds, siehe unten)

  // AbortSignal.timeout gilt für die ganze Antwort einschließlich Body.
  async function fetchFresh() {
    const res = await serviceFetch("customers", `${root}/api/internal/customers?since=0`, {
      fetch: doFetch,
      iss: app,
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const rows = Array.isArray(data.customers) ? data.customers : [];
    const customers = rows
      .filter((c) => c && c.id && c.name && !c.deletedAt && !c.mergedInto)
      .map((c) => ({ id: c.id, number: c.number || null, name: c.name, active: true }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
    return { data: { customers, available: true }, trashed: trashedIdsOf(rows), purged: purgedIdsOf(rows), directory: directoryOf(rows) };
  }

  function warn(err) {
    if (log && typeof log.warn === "function") {
      log.warn(`customers-proxy (${app}): Abruf fehlgeschlagen: ${(err && err.message) || err}`);
    }
  }

  function refresh() {
    if (!pending) {
      const startedAt = now();
      pending = fetchFresh()
        .then((fresh) => {
          cache = { at: startedAt, ...fresh };
          failedAt = null;
          return cache;
        })
        .catch((err) => {
          failedAt = startedAt;
          warn(err);
          throw err;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  }

  const isFresh = () => cache && now() - cache.at < cacheMs;

  async function cachedPart(key, empty) {
    if (!serviceAuth.canCall("customers")) return empty();
    if (isFresh()) return cache[key];
    const recentFailure = failedAt !== null && now() - failedAt < cacheMs;
    if (cache) {
      if (!recentFailure) refresh().catch(() => {});
      return cache[key];
    }
    if (recentFailure) return empty();
    try {
      return (await refresh())[key];
    } catch {
      return empty();
    }
  }

  return {
    // Liefert { customers:[{id,number,name,active}], available } — Fehler werden geschluckt
    // (die App läuft ohne Kundenstamm weiter, das Auswahlfeld degradiert zu Freitext). Ein
    // Fehlschlag wird hier nicht gecacht: der nächste Aufruf versucht es erneut.
    async list() {
      if (!serviceAuth.canCall("customers")) return { customers: [], available: false };
      try {
        return (isFresh() ? cache : await refresh()).data;
      } catch {
        return { customers: [], available: false };
      }
    },

    // Kennungen der Kunden im zentralen Papierkorb (lib/customer-trash.js):
    //   - frisch (60 s): aus dem Cache;
    //   - abgelaufen: sofort der letzte bekannte Stand, Erneuerung im Hintergrund;
    //   - Abruf scheitert: der letzte bekannte Stand bleibt; leer nur, wenn noch nie erfolgreich
    //     geladen (dann wird nichts ausgeblendet, statt alles). Nach einem Fehlschlag wird cacheMs
    //     lang nicht erneut gefragt.
    async trashedIds() {
      return cachedPart("trashed", () => new Set());
    },

    // Endgültig gelöschte Kunden (purgedIdsOf oben), gleiche Cache-Regeln wie trashedIds() —
    // leer, solange der Kundenstamm nie erreichbar war (dann wird nichts gelöscht).
    async purgedIds() {
      return cachedPart("purged", () => new Set());
    },

    // Kundenstand für Listen (directoryOf oben), gleiche Cache-Regeln wie trashedIds().
    async directory() {
      return cachedPart("directory", () => EMPTY_DIRECTORY);
    },
  };
}

module.exports = { createCustomersProxy, trashedIdsOf, purgedIdsOf, directoryOf };
