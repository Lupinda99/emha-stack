// Geräteansicht und Doku-Vorschläge
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const deviceSearchQueries = require("../lib/device-search-queries");
const deviceMatch = require("../device-match");
const syncSuggestions = require("../sync-suggestions");
const documentsRoutes = require("../documents-routes");

module.exports = function register(app, deps) {
  const { currentUser, getPermissions, hasPermission, logAudit, maskSecret, pool, requirePermission } = deps;

  // --- Geräteansicht (Master-Detail) --------------------------------------------------------
  //
  // Zwei Endpunkte statt einem: die linke Liste braucht wenige Felder von VIELEN Geräten, die rechte
  // Detailansicht viele Felder von EINEM. Beides in einer Abfrage zu liefern hieße, bei 3000 Geräten
  // (Masterplan Kap. 161) jedes Mal alles mitzuschicken, damit eine Seitenleiste einen Punkt in der
  // richtigen Farbe malen kann.

  // Die Liste links. Bewusst schlank gehalten und ohne Passwortfelder — hier wird nur ausgewählt.
  // Seitenweise (Kap. 161): Standard 100, höchstens 500, Suche serverseitig — bei 3000 Geräten darf
  // die Liste nicht mehr komplett in den Browser wandern. Ohne Parameter verhält sie sich für
  // kleine Kunden wie vorher (alles auf einer Seite).
  app.get("/api/customers/:id/devices-overview", async (req, res) => {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const q = String(req.query.q || "").trim().slice(0, 100);
    // Ein Suchfeld für Name, IP, Typ, Betriebssystem, Standort, Seriennummer, MAC, Tags — und mit
    // rmm.view auch Agent-Hostname und zuletzt angemeldeter Benutzer (lib/device-search.js). Jede Zeile
    // sagt über match_reason, warum sie passt, wenn der Grund nicht in der Zeile steht.
    const { items, total } = await deviceSearchQueries.devicesOverview(pool, req.params.id, { q, limit, offset, rmm: hasPermission(req, "rmm.view") });
    res.json({ items, total, offset, limit });
  });

  // Ein Gerät mit allem, was die Detailansicht zeigt. Die Zugangsdaten hängen an der
  // canViewSecrets-Berechtigung wie überall sonst auch (siehe getPermissions). Messwerte, offene Alarme, der
  // Befehls-Verlauf, der Agent im Kopf und das Live-Inventar nur mit rmm.view (lib/device-detail-routes.js,
  // Nachbesserung Welle H, Review Welle I).
  require("../lib/device-detail-routes").register(app, {
    pool, getPermissions, hasPermission, maskSecret, documentsFor: documentsRoutes.documentsFor,
  });

  // --- Doku-Vorschläge (Masterplan Kap. 54/55/122) -----------------------------------------------
  //
  // Was ein Agent meldet, wird hier NICHT geschrieben, sondern entschieden. Drei Antworten, wie in
  // Kap. 54: übernehmen, ignorieren, oder für dieses Feld künftig automatisch übernehmen (dann legt
  // die Agent-API beim nächsten Inventar selbst Hand an — nur für dieses Feld, nur an diesem Gerät).

  // Die Vorschläge sieht jeder doku-Nutzer – ohne den Rechnernamen ihres Agenten (`agent_hostname`, RMM-Angabe, von keiner
  // Oberfläche gezeigt; Review Welle I, wie lib/device-detail-routes.js).
  app.get("/api/general-devices/:id/suggestions", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT s.* FROM rmm_sync_suggestions s
      WHERE s.general_device_id = $1 AND s.status = 'pending'
      ORDER BY s.detected_at DESC`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  app.post("/api/suggestions/:id/decide", async (req, res) => {
    // Befund 6: hier wird ein vom Agenten gemeldeter Wert in die Dokumentation übernommen — und
    // mit "accept_always" sogar ein stehender Kanal eröffnet, durch den künftig eine Maschine
    // unbeaufsichtigt in general_devices schreibt. Das ist genau dieselbe Vertrauensentscheidung
    // wie bei /api/agents/:id/link ("die Daten dieses Agenten gehören an dieses Gerät"), also
    // dasselbe Recht statt eines neuen.
    if (!requirePermission(req, res, "rmm.agent.link")) return;
    // Die globale Schreibsperre oben fängt doku-readonly bereits ab; hier nur noch die Sachprüfung.
    const decision = String(req.body?.decision || "");
    if (!["accept", "ignore", "accept_always"].includes(decision)) {
      return res.status(400).json({ error: "Ungültige Entscheidung." });
    }
    const actor = currentUser(req);
    const sRes = await pool.query(`SELECT * FROM rmm_sync_suggestions WHERE id = $1 AND status = 'pending'`, [req.params.id]);
    const sgt = sRes.rows[0];
    if (!sgt) return res.status(404).json({ error: "Vorschlag nicht gefunden oder bereits entschieden." });
    // Der Spaltenname steht in der Datenbank, wurde dort aber von der Agent-API aus der festen Liste
    // geschrieben. Trotzdem noch einmal prüfen, bevor er in den SQL-Text darf.
    if (!deviceMatch.IMPORT_FIELD_NAMES.includes(sgt.field_name)) return res.status(400).json({ error: "Unbekanntes Feld." });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (decision !== "ignore") {
        await client.query(`UPDATE general_devices SET ${sgt.field_name} = $1 WHERE id = $2`, [
          syncSuggestions.valueToWrite(sgt), sgt.general_device_id,
        ]);
      }
      if (decision === "accept_always") {
        await client.query(
          `INSERT INTO rmm_sync_field_rules (customer_id, general_device_id, field_name, created_by)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [sgt.customer_id, sgt.general_device_id, sgt.field_name, actor]
        );
      }
      await client.query(
        `UPDATE rmm_sync_suggestions SET status = $1, reviewed_at = now(), reviewed_by = $2 WHERE id = $3`,
        [decision === "ignore" ? "ignored" : "accepted", actor, sgt.id]
      );
      const dev = await client.query(`SELECT name FROM general_devices WHERE id = $1`, [sgt.general_device_id]);
      await logAudit(client, {
        customerId: sgt.customer_id,
        entityType: "general_device",
        entityName: dev.rows[0]?.name || "",
        action: decision === "ignore" ? "suggestion-ignored" : "suggestion-accepted",
        deviceId: sgt.general_device_id,
        agentId: sgt.agent_id || undefined,
        detail: `${sgt.field_name}: „${sgt.documented_value}" → „${sgt.detected_value}"${
        decision === "accept_always" ? " (künftig automatisch)" : ""
      }`,
        actor,
      });
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    res.status(204).end();
  });

  // Feldregeln wieder entfernen können — sonst wäre "künftig automatisch" eine Einbahnstraße.
  app.get("/api/customers/:id/sync-rules", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.*, COALESCE(g.name, '') AS device_name FROM rmm_sync_field_rules r
       LEFT JOIN general_devices g ON g.id = r.general_device_id
      WHERE r.customer_id = $1 ORDER BY g.name NULLS FIRST, r.field_name`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  app.delete("/api/sync-rules/:id", async (req, res) => {
    const { rows } = await pool.query(`DELETE FROM rmm_sync_field_rules WHERE id = $1 RETURNING customer_id, field_name, general_device_id`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Regel nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_sync_field_rules", entityName: rows[0].field_name,
      action: "deleted", deviceId: rows[0].general_device_id || undefined,
      detail: "Feldregel „künftig automatisch“ entfernt", actor: currentUser(req),
    });
    res.status(204).end();
  });

  app.get("/api/customers/:id/suggestions-count", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS pending FROM rmm_sync_suggestions WHERE customer_id = $1 AND status = 'pending'`,
      [req.params.id]
    );
    res.json(rows[0]);
  });


};
