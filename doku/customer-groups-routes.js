// Kundengruppen in doku (nur lesen): Katalog mit Zähler und die Zuordnung Kunde → Gruppen, für die
// Filter in Kundenliste, RMM-Dashboard (Reiter Kunden) und der Geräteliste über alle Kunden.
// Gepflegt werden Gruppen im Kundenstamm (customers); doku spiegelt sie über lib/customer-groups-sync.js.
//
//   GET /api/customer-groups  →  { groups: [{ id, name, color, count }], members: { "<kundenId>": ["<gruppenId>", …] } }
//
// Kundenkreis (Rechte je Kunde, P1): Zähler und Zuordnung enthalten nur Kunden im Kreis des Benutzers
// (req.scope); der Gruppenkatalog selbst bleibt sichtbar. Ohne Papierkorb-Kunden. Kein neues Recht; die Gruppennamen sind Beschriftungen, keine Kundendaten.
"use strict";

const COLORS = ["grau", "blau", "gruen", "gelb", "rot"];

function register(app, { pool }) {
  app.get("/api/customer-groups", async (req, res) => {
    const groups = (await pool.query(
      `SELECT g.id, g.name, g.color,
              (SELECT count(*)::int FROM customer_group_members m JOIN customers c ON c.id = m.customer_id
                WHERE m.group_id = g.id AND c.deleted_at IS NULL AND ${req.scope.sql("c.id")}) AS count
         FROM customer_groups g ORDER BY g.sort, lower(g.name), g.id`)).rows;
    const rows = (await pool.query(
      `SELECT m.customer_id, m.group_id FROM customer_group_members m JOIN customers c ON c.id = m.customer_id WHERE c.deleted_at IS NULL AND ${req.scope.sql("c.id")}`)).rows;
    const members = {};
    for (const r of rows) (members[r.customer_id] = members[r.customer_id] || []).push(r.group_id);
    res.set("Cache-Control", "no-store");
    res.json({ groups: groups.map((g) => ({ ...g, color: COLORS.includes(g.color) ? g.color : "grau" })), members });
  });
}

module.exports = { register };
