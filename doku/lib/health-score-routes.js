// health-score-routes.js — Gesundheitsscore lesen (Paket D1, 2026-10-01). Alles braucht rmm.view
// (wie die RMM-Geräteliste; doku-readonly behält das Recht und sieht damit alles lesend).
//
//   GET /api/rmm/health-score/agents/:id      Geräteseite: live gerechnet, Gründe, Hinweise, Verlauf 30 Tage
//   GET /api/rmm/health-score/customers/:id   Kundenakte: Kundenwert, Wort, Trend, schlechteste Geräte, Verlauf
//   GET /api/rmm/health-score/overview        Lagebild: Verteilung gut/beobachten/kritisch, schlechteste 10
//
// Die Kennung wird geprüft, bevor irgendeine Abfrage läuft (Bauregel 16). Die Auswertung steht in
// lib/health-score-store.js, die Berechnung in lib/health-score.js.
"use strict";

const { scopeOf } = require("./rmm-scope");

const ID_RE = /^\d{1,9}$/;
const idOf = (raw) => (ID_RE.test(String(raw)) && Number(raw) >= 1 ? Number(raw) : null);

function register(app, { pool, requirePermission, store = require("./health-score-store") }) {
  app.get("/api/rmm/health-score/agents/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = idOf(req.params.id);
    if (id === null) return res.status(400).json({ error: "Ungültiger Agent." });
    const data = await store.agentDetail(pool, id, { scope: scopeOf(req) });
    if (!data) return res.status(404).json({ error: "Agent nicht gefunden." });
    res.set("Cache-Control", "no-store");
    res.json(data);
  });

  app.get("/api/rmm/health-score/customers/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = idOf(req.params.id);
    if (id === null) return res.status(400).json({ error: "Ungültiger Kunde." });
    // Kundenkreis: ein fremder Kunde antwortet wie ein unbekannter.
    const found = await pool.query(`SELECT 1 AS ok FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${scopeOf(req).sql("id")}`, [id]);
    if (!found.rows.length) return res.status(404).json({ error: "Kunde nicht gefunden." });
    res.set("Cache-Control", "no-store");
    res.json(await store.customerHealth(pool, id));
  });

  app.get("/api/rmm/health-score/overview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    res.set("Cache-Control", "no-store");
    res.json(await store.overview(pool, { scope: scopeOf(req) }));
  });
}

module.exports = { register };
