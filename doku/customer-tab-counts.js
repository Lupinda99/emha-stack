"use strict";
// Zähler für die Reiter der Kundenseite (Task 2, Navigations-Umbau Welle 1, 2026-09-28):
// GET /api/customers/:id/tab-counts → { geraete, tickets, alarme }. Eigene, kleine Datei statt
// eines weiteren Blocks in server.js aus demselben Grund wie device-file-routes.js: server.js
// ruft am Dateiende initDb()/app.listen() auf und lässt sich in keinem Test laden (siehe dort).
//
// tickets bleibt IMMER null: doku hat (Stand 2026-09-28) keinen App-übergreifenden Aufruf, der
// die offenen Tickets EINES Kunden zählt — nur den Fan-out je EINZELNES Gerät
// (device-file-routes.js, GET .../device-file/:key/tickets). Einen neuen Weg auf der tickets-Seite
// dafür anzulegen ist Sache von tickets, nicht dieser Welle (doku-only). Der Reiter „Tickets"
// zeigt deshalb einen Link ins Modul statt einer erfundenen Zahl (customer-tabs-ui.js,
// renderCustomerTickets) — kein neues Geheimnis, kein Rateergebnis.
async function computeTabCounts(pool, customerId) {
  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) AS geraete,
       (SELECT count(*)::int FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')) AS alarme`,
    [customerId]
  );
  const row = rows[0] || { geraete: 0, alarme: 0 };
  return { geraete: row.geraete || 0, tickets: null, alarme: row.alarme || 0 };
}

function register(app, { pool }) {
  app.get("/api/customers/:id/tab-counts", async (req, res) => {
    try {
      res.json(await computeTabCounts(pool, req.params.id));
    } catch (err) {
      res.status(500).json({ error: "Zähler nicht verfügbar" });
    }
  });
}

module.exports = { register, computeTabCounts };
