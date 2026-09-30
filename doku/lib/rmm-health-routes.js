// rmm-health-routes.js — GET /api/rmm/fleet-summary (Ninja-Umbau Welle 2, Paket C).
//
// Die Zahlen hinter dem RMM-Dashboard und dem Kunden-Überblick: Betriebszustand (gesund · Aufmerksamkeit ·
// kritisch · offline), die Zeilen der Karte „Gerätegesundheit" gesamt und — ohne ?customer= — je Kunde.
// Eine Anfrage je Seite; die Auswertung steht in lib/rmm-health.js (30-s-Zwischenspeicher, einmal für alle
// Kunden). Braucht rmm.view.
//
//   GET /api/rmm/fleet-summary             alle Kunden, dazu customers[] (nur Kunden mit Agent, dringendste zuerst)
//   GET /api/rmm/fleet-summary?customer=7  ein Kunde
"use strict";

const health = require("./rmm-health");

function register(app, { pool, requirePermission }) {
  app.get("/api/rmm/fleet-summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Prüfung als eigener, ablehnender Schritt (Bauregel 16): erst die Eingabe, dann irgendeine Abfrage.
    let customerId = null;
    const raw = req.query.customer;
    if (raw !== undefined && raw !== "") {
      if (!/^\d{1,9}$/.test(String(raw)) || Number(raw) < 1) return res.status(400).json({ error: "Ungültiger Kunde." });
      customerId = Number(raw);
    }
    const data = await health.loadHealth(pool);
    if (customerId !== null && !data.names.has(customerId) && !data.docDevices.has(customerId)) {
      const found = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
      if (!found.rows.length) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    res.set("Cache-Control", "no-store");
    res.json(health.summaryFor(data, customerId));
  });
}

module.exports = { register };
