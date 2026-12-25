"use strict";
// Zähler für die Reiter der Kundenseite (Task 2, Navigations-Umbau Welle 1, 2026-09-28):
// GET /api/customers/:id/tab-counts → { geraete, tickets, alarme, agenten }. Eigene, kleine Datei statt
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
//
// Abschluss-Fixrunde (Review Welle 1 M7): geraete zählt jetzt dieselben Zeilen wie die Liste in
// Kunde › Geräte — Doku-Geräte, Schrankgeräte ohne Doku-Datensatz (F1) und, mit rmm.view, Agenten
// ohne Gerät (gesperrte/abgemeldete nicht, wie device-list-merge.js). Ein unbekannter oder
// gelöschter Kunde ergibt null (Route: 404) statt 0/0.
//
// agenten (2026-12-23): Agenten dieses Kunden, ohne gesperrte und abgemeldete. Daran entscheidet die Kundenseite, ob sie die
// Reiter Alarme, Patching und Software zeigt (dokuNav.visibleCustomerTabs) – ohne Agent sind sie leer. Wie alarme null ohne rmm.view.
async function computeTabCounts(pool, customerId, opts = {}) {
  const includeAlarme = opts.canSeeAlarme !== false;
  const { rows } = await pool.query(
    `SELECT
       EXISTS (SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL) AS found,
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) AS geraete,
       (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id
         WHERE r.customer_id = $1 AND NOT d.planned
           AND NOT EXISTS (SELECT 1 FROM general_devices gd2 WHERE gd2.customer_id = $1 AND gd2.linked_device_id = d.id::text)) AS schrank
       ${includeAlarme ? `, (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = $1 AND a.general_device_id IS NULL
                                AND a.status NOT IN ('revoked', 'disabled')) AS nur_agent
         , (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = $1 AND a.status NOT IN ('revoked', 'disabled')) AS agenten
         , (SELECT count(*)::int FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')) AS alarme` : ""}`,
    [customerId]
  );
  const row = rows[0] || { geraete: 0, alarme: 0 };
  if (row.found === false) return null;
  const geraete = (row.geraete || 0) + (row.schrank || 0) + (includeAlarme ? row.nur_agent || 0 : 0);
  return { geraete, tickets: null, alarme: includeAlarme ? row.alarme || 0 : null, agenten: includeAlarme ? row.agenten || 0 : null };
}

function register(app, { pool, hasPermission }) {
  app.get("/api/customers/:id/tab-counts", async (req, res) => {
    try {
      // Ohne übergebene hasPermission (sollte in server.js nie vorkommen) lieber die Zahl zeigen
      // als die Route kaputtzumachen — der echte Schutz ist ohnehin die Alarme-Route selbst.
      const canSeeAlarme = typeof hasPermission !== "function" || hasPermission(req, "rmm.view");
      const counts = await computeTabCounts(pool, req.params.id, { canSeeAlarme });
      if (!counts) return res.status(404).json({ error: "Kunde nicht gefunden" });
      res.json(counts);
    } catch (err) {
      res.status(500).json({ error: "Zähler nicht verfügbar" });
    }
  });
}

module.exports = { register, computeTabCounts };
