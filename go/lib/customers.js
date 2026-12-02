// Kunden-Proxy für den zentralen Kundenstamm (`customers`, siehe docs/module/customers.md).
//
// go ist eine "Variante B"-App im Integrations-Auftrag (docs/superpowers/plans/
// 2026-09-21-kundenstamm-integration-auftrag.md): kein lokaler Kunden-Cache, keine Kopie von
// customers/client/customers-sync.js. Dieser Proxy beliefert nur die Kunden-Combobox in den
// Anlegen-Dialogen der Carrier/Kampagnen. Gecacht für 60s, damit ein mehrfach geöffnetes Formular
// den Kundenstamm nicht bei jedem Klick erneut anfragt.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const { purgedIdsOf } = require("@emha/stack-core/customers-sync");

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

function createCustomersProxy({ baseUrl, app = "go", cacheMs = DEFAULT_CACHE_MS, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl, now = () => Date.now() } = {}) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  let cache = { at: 0, customers: [] };

  async function list() {
    if (!serviceAuth.canCall("customers")) return { customers: [], available: false };
    if (cache.at && Date.now() - cache.at < cacheMs) return { customers: cache.customers, available: true };
    try {
      const res = await serviceFetch("customers", `${root}/api/internal/customers?since=0`, {
        fetch: doFetch,
        iss: app,
        headers: { accept: "application/json" },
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

  // Kennungen der Kunden im zentralen Papierkorb (deletedAt, auch nach dem endgültigen Löschen),
  // deren Datensätze go ausblendet (lib/customer-trash.js). Anders als list() liegt das auf den
  // öffentlichen Pfaden (Kurzlink, Pixel, Bild, Datei, Beacon) — deshalb:
  //   - 60 s Cache, und ein Fehlschlag wird als LEERE Menge ebenfalls 60 s gemerkt (ein nicht
  //     erreichbarer Kundenstamm kostet höchstens einen langsamen Aufruf pro Minute, nicht jeden),
  //   - nach Ablauf wird der alte Stand sofort geliefert und im Hintergrund erneuert,
  //   - ein Fehlschlag behält den letzten bekannten Stand; nie geladen = leere Menge = nichts
  //     ausblenden. Ein Ausfall darf nie alles verschwinden lassen.
  //   - Ausnahme öffentliche Pfade (Audit E6, 2026-12-02): trashKnown() sagt, ob je ein Abruf
  //     gelungen ist. Solange nicht (Kaltstart bei weg gebliebenem Kundenstamm), sperren
  //     routes/public.js kundenbezogene Träger, statt sie offen auszuliefern.
  let trash = { loaded: false, ok: false, at: 0, ids: new Set(), purged: new Set(), dir: EMPTY_DIRECTORY, pending: null };

  function refreshTrash() {
    if (trash.pending) return trash.pending;
    trash.pending = (async () => {
      let ids = new Set();
      let purged = new Set();
      let dir = EMPTY_DIRECTORY;
      let ok = trash.ok;
      try {
        const res = await serviceFetch("customers", `${root}/api/internal/customers?since=0`, {
          fetch: doFetch,
          iss: app,
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const rows = Array.isArray(data.customers) ? data.customers : [];
        ids = trashedIdsOf(rows);
        purged = purgedIdsOf(rows);
        dir = directoryOf(rows);
        ok = true;
      } catch {
        // Fehlschlag: der letzte bekannte Stand bleibt (leer nur, wenn noch nie geladen); der
        // Zeitstempel verhindert, dass jeder Aufruf erneut bis zum Timeout wartet.
        ids = trash.ids;
        purged = trash.purged;
        dir = trash.dir;
      }
      trash = { loaded: true, ok, at: now(), ids, purged, dir, pending: null };
      return ids;
    })();
    return trash.pending;
  }

  async function trashedIds() {
    if (!serviceAuth.canCall("customers")) return new Set();
    if (trash.loaded && now() - trash.at < cacheMs) return trash.ids;
    if (trash.loaded) {
      refreshTrash().catch(() => {});
      return trash.ids; // abgelaufen: alten Stand liefern, im Hintergrund erneuern
    }
    return refreshTrash();
  }

  // Kundenstand für Listen (directoryOf oben), gleicher Abruf und Cache wie trashedIds().
  async function directory() {
    if (!serviceAuth.canCall("customers")) return EMPTY_DIRECTORY;
    if (!trash.loaded || now() - trash.at >= cacheMs) await trashedIds();
    return trash.dir;
  }

  // Ohne Anbindung an den Kundenstamm gibt es keinen Papierkorb — dann gilt der Stand als bekannt.
  function trashKnown() {
    return !serviceAuth.canCall("customers") || trash.ok;
  }

  // Endgültig gelöschte Kunden (purgedAt, Audit E6): Grundlage für lib/customer-purge.js. Nur aus
  // einem ERFOLGREICHEN Abruf — nie geladen oder ohne Anbindung = leere Menge = nichts löschen.
  // Ein späterer Fehlschlag behält den letzten Stand; das ist hier unkritisch, denn endgültig
  // gelöscht bleibt endgültig gelöscht.
  async function purgedIds() {
    if (!serviceAuth.canCall("customers")) return new Set();
    if (!trash.loaded || now() - trash.at >= cacheMs) await refreshTrash();
    return trash.ok ? trash.purged : new Set();
  }

  return { list, exists, trashedIds, directory, trashKnown, purgedIds };
}

// Eine gemeinsame Instanz für alle Routen, damit Liste, Detail und öffentliche Pfade denselben
// Cache teilen (vorher hatten admin.js und internal.js je eine eigene).
let shared = null;
function sharedCustomersProxy() {
  if (!shared) {
    shared = createCustomersProxy({
      baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
      app: "go",
    });
  }
  return shared;
}

module.exports = { createCustomersProxy, sharedCustomersProxy, trashedIdsOf, directoryOf };
