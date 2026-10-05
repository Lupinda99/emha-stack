"use strict";
// hardware-routes.js — Inventar-Tiefe lesen (Agent 2.9, Migration 080).
//
//   GET /api/rmm/customers/:id/hardware/agents/:agentId   Geräteseite › Details: Hardware, Laufwerke,
//                                                          Netzwerkadapter, Betriebssystem und Software
//
// Recht rmm.view — wie das übrige Live-Inventar (lib/device-detail-routes.js liefert es ohne das Recht nicht).
// Kundenbindung in SQL: der Agent muss zum (nicht gelöschten) Kunden der Adresse gehören, sonst 404. Kennungen
// werden geprüft, bevor eine Abfrage läuft. Gelesen wird nur; geschrieben wird ausschließlich im Eingang des
// Inventars (agent-api.js).

const ID_RE = /^\d{1,9}$/;
const idOf = (raw) => (ID_RE.test(String(raw)) && Number(raw) >= 1 ? Number(raw) : null);

function register(app, { pool, requirePermission, store = require("./hardware-store") }) {
  app.get("/api/rmm/customers/:id/hardware/agents/:agentId", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = idOf(req.params.id);
    const agentId = idOf(req.params.agentId);
    if (customerId === null || agentId === null) return res.status(400).json({ error: "Ungültige Kennung." });
    const out = await store.forAgent(pool, { agentId, customerId });
    if (!out) return res.status(404).json({ error: "Agent nicht gefunden." });
    res.set("Cache-Control", "no-store");
    res.json(out);
  });
}

module.exports = { register };
