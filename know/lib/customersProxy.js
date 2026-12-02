"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const { purgedIdsOf } = require("@emha/stack-core/customers-sync");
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
// available: boolean }. Ohne Dienst-Schlüssel für den Kundenstamm: leere Liste,
// available:false -- know bleibt benutzbar (Freitext beim Kundenfeld), zeigt aber keine
// Vorschläge/Filteroptionen aus dem Kundenstamm mehr an. Dieselbe Antwort auch, wenn der Dienst
// nicht erreichbar ist -- ein flüchtiger Ausfall soll nicht als harter Fehler bei jedem
// Seitenaufruf auffallen, sondern nur als "keine Vorschläge gerade".
const DEFAULT_CACHE_MS = 60000;
const DEFAULT_TIMEOUT_MS = 5000;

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

// Stand je Kundenkennung für Listen (2026-09-24): der Endkunde nach Zusammenführungen mit seinem
// AKTUELLEN Namen (Datensätze tragen den Namen zum Anlagezeitpunkt als Freitext) und die Kennungen,
// deren Endkunde den Status „inaktiv“ hat — deren Datensätze blenden Listen standardmäßig aus.
//
// K1 (Tiefe-Runde 2026-09-26): zusätzlich
//   - aliases: Endkunde → alle Kennungen, die auf ihn zeigen (er selbst + zusammengeführte Quellen),
//     damit ein Filter auf den Endkunden auch Einträge findet, die noch die alte Kennung tragen;
//   - aliasNames: Endkunde → alle bekannten Namen (aktueller + Namen der Quellen), für Alteinträge
//     ohne Kennung;
//   - byName: normalisierter Name → Menge der Endkunden (Namensabgleich beim Verknüpfen, mehrdeutig
//     wenn mehr als einer). Kunden im Papierkorb (gelöscht, nicht zusammengeführt) sind kein Ziel,
//   - trashedNames: ihre Namen (und die ihrer zusammengeführten Quellen) machen einen gleichnamigen
//     lebenden Kunden aber MEHRDEUTIG — ein alter Eintrag „Weg GmbH“ kann dem gelöschten gehören,
//     nicht dem neuen gleichnamigen. Endgültig gelöschte Kunden liefert der Kundenstamm nicht mehr;
//     die sind hier nicht erkennbar.
function normalizeCustomerName(name) {
  return String(name || "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}
function directoryOf(rows) {
  const byId = new Map(rows.filter((c) => c && c.id).map((c) => [String(c.id), c]));
  const names = new Map();
  const inactive = new Set();
  const aliases = new Map();
  const aliasNames = new Map();
  const byName = new Map();
  const trashedNames = new Set();
  for (const id of byId.keys()) {
    let cur = byId.get(id);
    for (let hops = 0; cur && cur.mergedInto && hops < 20; hops++) cur = byId.get(String(cur.mergedInto));
    if (!cur || cur.mergedInto) continue;
    const finalId = String(cur.id);
    names.set(id, { id: finalId, name: cur.name || "" });
    if (cur.status === "inaktiv" && !cur.deletedAt) inactive.add(id);
    if (!aliases.has(finalId)) aliases.set(finalId, new Set());
    aliases.get(finalId).add(id);
    const own = byId.get(id);
    if (cur.deletedAt) {
      // Papierkorb: kein Ziel für einen Namensabgleich, aber Grund für Mehrdeutigkeit.
      for (const n of [own && own.name, cur.name]) {
        const key = normalizeCustomerName(n);
        if (key) trashedNames.add(key);
      }
      continue;
    }
    for (const n of [own && own.name, cur.name]) {
      const key = normalizeCustomerName(n);
      if (!key) continue;
      if (!aliasNames.has(finalId)) aliasNames.set(finalId, new Set());
      aliasNames.get(finalId).add(key);
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key).add(finalId);
    }
  }
  return { names, inactive, aliases, aliasNames, byName, trashedNames, available: true };
}
const EMPTY_DIRECTORY = { names: new Map(), inactive: new Set(), aliases: new Map(), aliasNames: new Map(), byName: new Map(), trashedNames: new Set(), available: false };

function createCustomersProxy({
  baseUrl = "http://customers:3000",
  fetchImpl,
  cacheMs = DEFAULT_CACHE_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = null; // letzter ERFOLGREICHER Abruf: { at, customers, trashed }
  let pending = null; // laufender Abruf -- gleichzeitige Aufrufer teilen ihn
  let failedAt = null; // letzter Fehlschlag (nur für trashedIds, siehe unten)

  // Ein Abruf liefert beides: die aktiven Kunden fürs Auswahlfeld und die Kennungen der Kunden im
  // Papierkorb, deren Einträge know ausblendet (lib/customerTrash.js). AbortSignal.timeout gilt
  // für die ganze Antwort einschließlich Body -- ein hängender Body blockiert nicht ewig.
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
    // "nur aktive": ein Tombstone (deletedAt) oder eine Zusammenführung (mergedInto) zählt nicht
    // mehr als eigener, wählbarer Kunde -- dieselbe Regel wie sync.pull() in customers-sync.js.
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
    // `now` ist injizierbar für Tests (deterministische Cache-Prüfung ohne echten Timer).
    async list(now = Date.now()) {
      if (!serviceAuth.canCall("customers")) return { customers: [], available: false };
      try {
        const { customers } = isFresh(now) ? cache : await refresh(now);
        return { customers, available: true };
      } catch {
        // Nicht erreichbar/Fehler: wie "ohne Secret" behandeln, damit das Frontend einheitlich auf
        // Freitext umschaltet, statt einen möglicherweise veralteten Stand als aktuell auszugeben.
        return { customers: [], available: false };
      }
    },

    // Kennungen der Kunden im zentralen Papierkorb (für Listen, Suchen, Direktaufrufe):
    //   - frisch (60 s): aus dem Cache;
    //   - abgelaufen: sofort der letzte bekannte Stand, Erneuerung im Hintergrund;
    //   - Abruf scheitert: der letzte bekannte Stand bleibt; leer nur, wenn noch nie erfolgreich
    //     geladen (dann wird nichts ausgeblendet, statt alles). Nach einem Fehlschlag wird cacheMs
    //     lang nicht erneut gefragt, damit ein toter Kundenstamm nicht jede Liste bremst.
    async trashedIds(now = Date.now()) {
      return cachedPart("trashed", () => new Set(), now);
    },

    // Kundenstand für Listen (directoryOf oben), gleiche Cache-Regeln wie trashedIds().
    async directory(now = Date.now()) {
      return cachedPart("directory", () => EMPTY_DIRECTORY, now);
    },

    // Endgültig gelöschte Kunden (purgedAt, Audit E6) für den Kunden-Purge. Der Cache hält nur
    // ERFOLGREICHE Abrufe: nie geladen oder ohne Anbindung = leere Menge = nichts löschen.
    async purgedIds(now = Date.now()) {
      return cachedPart("purged", () => new Set(), now);
    },

    // Für die öffentlichen Freigabelinks (Audit E6, 2026-12-02): wie trashedIds(), sagt aber
    // zusätzlich, ob der Stand je geladen wurde. Nie geladen (Kaltstart bei weg gebliebenem
    // Kundenstamm) = unbekannt — server.js sperrt dann kundenbezogene Einträge (fail-closed).
    // Ohne Anbindung an den Kundenstamm gibt es keinen Papierkorb: Stand gilt als geladen.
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

module.exports = { createCustomersProxy, trashedIdsOf, directoryOf, normalizeCustomerName, EMPTY_DIRECTORY };
