// Cockpit-Endpunkt für den zentralen Kundenstamm (`customers`): docs/module/customers.md §"Für
// App-Entwickler" Schritt 6 / docs/superpowers/specs/2026-09-21-kundenstamm-design.md
// §"Kunden-Cockpit". Der Kundenstamm ruft GET /api/internal/customers/:centralId/summary direkt
// im Docker-Netz auf (kein Caddy, kein Login) und stempelt dabei ausschliesslich
// CUSTOMERS_INTERNAL_SECRET — NICHT das app-eigene INTERNAL_SECRET, das Caddy nach dem
// forward_auth setzt. Diese Datei registriert deshalb eine EIGENE Auth-Sperre für /api/internal/*
// und wird in server.js VOR der normalen Internal-Auth-Sperre gemountet, damit der Kundenstamm
// diese eine Route erreicht, ohne go's eigenes Geheimnis zu kennen.
//
// go hat keine lokale Kundentabelle (Variante B im Integrations-Auftrag) — es gibt daher keinen
// lokalen "kennen wir diese central_id"-Check wie bei den Cache-Apps (Variante A). Die central_id
// kommt vom Kundenstamm selbst (der sie beim Aufruf schon als gültig kennt), ein zusätzlicher
// Netzwerk-Rundweg zur Validierung wäre zirkulär. Die Kacheln zeigen deshalb immer 0 statt 404,
// wenn go schlicht noch keine Kampagnen/Links für diesen Kunden hat — siehe Abgabe/Befunde.
"use strict";

const crypto = require("crypto");
const { pool } = require("../lib/db");
const { BASE_URL } = require("../lib/util");

const CUSTOMERS_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";

// Timing-safe Vergleich gegen CUSTOMERS_INTERNAL_SECRET. Leeres Secret in der Umgebung -> immer
// false (die Route antwortet dann mit 404, nicht 403 — sie soll nicht einmal ihre Existenz verraten).
function isAuthorized(header, secret) {
  if (!secret) return false;
  const got = Buffer.from(header || "");
  const want = Buffer.from(secret);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Reine Zähl-Logik, unabhängig vom echten Pool testbar (jedes Objekt mit `.query(sql, params)`
// reicht).
async function buildSummary(db, centralId, baseUrl = BASE_URL) {
  const [campaigns, links] = await Promise.all([
    db.query("SELECT COUNT(*)::int AS n FROM campaigns WHERE customer_central_id = $1", [centralId]),
    db.query("SELECT COUNT(*)::int AS n FROM links WHERE customer_central_id = $1", [centralId]),
  ]);
  return {
    items: [
      { label: "Kampagnen", value: campaigns.rows[0].n, url: `${baseUrl}/app/#/campaigns?customer=${encodeURIComponent(centralId)}` },
      { label: "Links", value: links.rows[0].n, url: `${baseUrl}/app/#/links?customer=${encodeURIComponent(centralId)}` },
    ],
  };
}

function mount(app) {
  app.use("/api/internal", (req, res, next) => {
    if (!isAuthorized(req.header("X-Internal-Auth"), CUSTOMERS_SECRET)) return res.status(404).end();
    next();
  });

  app.get("/api/internal/customers/:centralId/summary", async (req, res) => {
    const centralId = String(req.params.centralId || "").trim();
    if (!centralId) return res.status(404).json({ error: "Nicht gefunden" });
    res.json(await buildSummary(pool, centralId));
  });
}

module.exports = { mount, isAuthorized, buildSummary };
