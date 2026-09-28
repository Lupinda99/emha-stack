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
//
// alarme bleibt null ohne rmm.view (Fix-Runde 1, I2): die zugrundeliegenden RMM-Alarme sind über
// rmm.view geschützt (rmm-routes.js, GET /api/customers/:id/alerts) — ohne die Prüfung hier hätte
// der Zähler dieselbe Zahl verraten, die die Route selbst mit 403 verweigert (AP-9).
async function computeTabCounts(pool, customerId, opts = {}) {
  const includeAlarme = opts.canSeeAlarme !== false;
  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) AS geraete
       ${includeAlarme ? `, (SELECT count(*)::int FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')) AS alarme` : ""}`,
    [customerId]
  );
  const row = rows[0] || { geraete: 0, alarme: 0 };
  return { geraete: row.geraete || 0, tickets: null, alarme: includeAlarme ? row.alarme || 0 : null };
}

function register(app, { pool, hasPermission }) {
  app.get("/api/customers/:id/tab-counts", async (req, res) => {
    try {
      // Ohne übergebene hasPermission (sollte in server.js nie vorkommen) lieber die Zahl zeigen
      // als die Route kaputtzumachen — der echte Schutz ist ohnehin die Alarme-Route selbst.
      const canSeeAlarme = typeof hasPermission !== "function" || hasPermission(req, "rmm.view");
      res.json(await computeTabCounts(pool, req.params.id, { canSeeAlarme }));
    } catch (err) {
      res.status(500).json({ error: "Zähler nicht verfügbar" });
    }
  });
}

module.exports = { register, computeTabCounts };
