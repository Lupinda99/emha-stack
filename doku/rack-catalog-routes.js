// Modellkatalog für Schränke (2026-12-25): Suche und Mitliefern der benutzten Modelle.
//
// Der Katalog (lib/rack-catalog.js) liegt nur auf dem Server. Der Browser fragt ihn beim Einbauen und Tauschen, bei den Vorlagen und im
// Gerätedialog (public/racks-catalog-ui.js). Damit ein Gerät mit Katalogmodell überall gezeichnet und benannt wird, tragen alle Antworten
// der Schrankwelt die Modelle, die darin vorkommen, als `rack_models`; auch die Suche antwortet unter diesem Namen, der Browser meldet sie
// an derselben Stelle an (public/app.js api()).
"use strict";

const rackCatalog = require("./lib/rack-catalog");
const { CATEGORIES } = require("./public/racks-library");

const MAX_TEXT = 100;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 40;

// Pfade, deren Antworten Geräte oder Vorlagen enthalten.
const WITH_MODELS = [
  "/api/racks", "/api/rack-rooms", "/api/rack-checks", "/api/devices", "/api/device-templates", "/api/device-swaps", "/api/connections",
  "/api/customers/:id/patch", "/api/customers/:id/connections", "/api/customers/:id/racks-ports", "/api/customers/:id/rack-rooms", "/api/customers/:id/outlets",
];

// Eine Angabe der Suche: fehlt sie, ist sie leer; mehrfach (Liste) oder verschachtelt → null.
function textOf(value) {
  if (value === undefined) return "";
  return typeof value === "string" ? value.trim() : null;
}

// Angaben der Suche prüfen → { error } oder { q, category, vendor, limit }.
function searchFrom(query) {
  const [q, category, vendor, limit] = ["q", "art", "hersteller", "limit"].map((k) => textOf(query[k]));
  if ([q, category, vendor, limit].includes(null)) return { error: "Jede Angabe der Suche darf nur einmal vorkommen." };
  if (q.length > MAX_TEXT || vendor.length > MAX_TEXT) return { error: `Das Suchwort ist zu lang (höchstens ${MAX_TEXT} Zeichen).` };
  if (category && !CATEGORIES.some((c) => c.id === category)) return { error: "Unbekannte Art." };
  if (limit && (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_LIMIT)) return { error: `Die Anzahl der Treffer muss zwischen 1 und ${MAX_LIMIT} liegen.` };
  return { q, category, vendor, limit: limit ? Number(limit) : DEFAULT_LIMIT };
}

module.exports = function registerRackCatalogRoutes(app) {
  app.use(WITH_MODELS, rackCatalog.withModels);

  app.get("/api/rack-models", (req, res) => {
    const want = searchFrom(req.query);
    if (want.error) return res.status(400).json({ error: want.error });
    // Ohne Angaben: nur Umfang, Hersteller und Arten für die Filter.
    if (!want.q && !want.category && !want.vendor) {
      const { count, vendors, categories } = rackCatalog.meta();
      return res.json({ rack_models: [], total: 0, elsewhere: 0, count, vendors, categories });
    }
    const { models, total } = rackCatalog.search(want.q, want);
    // Nichts unter diesem Filter: wie viel wäre es ohne ihn? Die Oberfläche bietet dann an, überall zu suchen.
    const elsewhere = !total && want.q && (want.category || want.vendor) ? rackCatalog.search(want.q, { limit: 0 }).total : 0;
    res.json({ rack_models: models, total, elsewhere });
  });
};
module.exports.searchFrom = searchFrom;
module.exports.WITH_MODELS = WITH_MODELS;
