// Geräte-Beziehungen und Kunden-Dashboard
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const fieldValidate = require("../lib/field-validate");
const overviewText = require("../lib/rmm-overview-text");
const deviceAudit = require("../lib/device-audit");
const assetsRoutes = require("../assets-routes");

module.exports = function register(app, deps) {
  const { CUSTOMER_COLUMNS, currentUser, customerNameOf, expiringLicenseRows, hasPermission, logAudit, pool } = deps;

  // --- Geräte-Beziehungen (2026-09-15) ---
  // "Eine kleine Variante" by explicit request: a flat, directed A→B list with a short label, shown
  // inside the device dialog. No diagram, no topology view, no transitive/dependency resolution —
  // those were considered and deliberately declined.
  const RELATION_LABELS = ["hostet", "läuft auf", "hängt an", "versorgt", "Backup von", "ersetzt", "gehört zu"];

  // Both directions from one device's point of view: the relations it declared itself, plus the ones
  // pointing at it (shown mirrored, e.g. "hostet" on the other side reads as "läuft auf" here only in
  // wording chosen by the admin — the label is stored once and displayed as-is with a direction
  // marker, never rewritten, since guessing an inverse for free text would be wrong more often than right).
  app.get("/api/general-devices/:id/relations", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id, r.label, 'out' AS direction, g.id AS device_id, g.name AS device_name, g.geraetetyp
       FROM device_relations r JOIN general_devices g ON g.id = r.related_device_id
      WHERE r.general_device_id = $1
     UNION ALL
     SELECT r.id, r.label, 'in' AS direction, g.id AS device_id, g.name AS device_name, g.geraetetyp
       FROM device_relations r JOIN general_devices g ON g.id = r.general_device_id
      WHERE r.related_device_id = $1
     ORDER BY direction, device_name`,
      [req.params.id]
    );
    res.json({ items: rows, labels: RELATION_LABELS });
  });

  app.post("/api/general-devices/:id/relations", async (req, res) => {
    const relatedId = parseInt(req.body.related_device_id, 10);
    if (!Number.isInteger(relatedId)) return res.status(400).json({ error: "Kein Gerät ausgewählt." });
    if (String(relatedId) === String(req.params.id)) return res.status(400).json({ error: "Ein Gerät kann nicht mit sich selbst verknüpft werden." });
    // Both ends must exist AND belong to the same customer — the id comes from a dropdown the
    // frontend filled from that customer's own devices, but that's a UI convenience, not a guarantee.
    const { rows } = await pool.query(`SELECT id, name, customer_id FROM general_devices WHERE id = ANY($1::int[])`, [
      [parseInt(req.params.id, 10), relatedId],
    ]);
    const self = rows.find((r) => String(r.id) === String(req.params.id));
    const other = rows.find((r) => r.id === relatedId);
    if (!self || !other) return res.status(404).json({ error: "Gerät nicht gefunden." });
    if (self.customer_id !== other.customer_id) return res.status(400).json({ error: "Geräte gehören zu verschiedenen Kunden." });
    const label = String(req.body.label || "").trim().slice(0, 40);
    const customerName = await customerNameOf(self.customer_id);
    const ins = await pool.query(
      `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING RETURNING id`,
      [self.id, other.id, label, currentUser(req)]
    );
    if (ins.rows.length === 0) return res.status(409).json({ error: "Diese Verknüpfung gibt es schon." });
    await logAudit(pool, {
      customerId: self.customer_id,
      customerName,
      entityType: "general_device",
      entityName: self.name,
      action: "updated",
      detail: `Verknüpfung: ${label || "verbunden mit"} „${other.name}"`,
      actor: currentUser(req),
    });
    res.status(201).json({ id: ins.rows[0].id });
  });

  app.delete("/api/device-relations/:id", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id, r.label, g.name AS device_name, g.customer_id, o.name AS other_name
       FROM device_relations r JOIN general_devices g ON g.id = r.general_device_id
       JOIN general_devices o ON o.id = r.related_device_id WHERE r.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(204).end();
    await pool.query(`DELETE FROM device_relations WHERE id = $1`, [req.params.id]);
    await logAudit(pool, {
      customerId: rows[0].customer_id,
      customerName: await customerNameOf(rows[0].customer_id),
      entityType: "general_device",
      entityName: rows[0].device_name,
      action: "updated",
      detail: `Verknüpfung entfernt: ${rows[0].label || "verbunden mit"} „${rows[0].other_name}"`,
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  // Die Notizen-Routen (/api/customers/:id/notes, /api/notes/:id, /api/note-steps/:id) sind mit
  // Migration 021 entfallen (Spezifikation 2026-09-22-doku-runde3 §4.2): Notizen sind Kundendokumente
  // geworden, ihre Schritte Markdown-Aufgabenzeilen (`- [ ]`) mit POST /api/documents/:id/task zum
  // Abhaken. Die alten Zeilen stehen als notes_legacy/note_steps_legacy weiter in der Datenbank.

  // --- Kunden-Dashboard (2026-09-15) ---
  // Everything the customer landing page shows, in one request — the alternative (the page firing
  // eight separate list endpoints and counting client-side) would decrypt and ship every password of
  // every record just to produce a handful of numbers. Nothing here returns a credential field at all.
  app.get("/api/customers/:id/dashboard", async (req, res) => {
    const customerId = req.params.id;
    const customerRes = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const recentRmmFilter = deviceAudit.feedWhere({ rmm: hasPermission(req, "rmm.view") });

    const [locationsRes, countsRes, unassignedRes, typesRes, expiringRes, recentRes, tagsRes] = await Promise.all([
      pool.query(
        `SELECT l.id, l.name, l.notes,
              (SELECT count(*)::int FROM racks r WHERE r.location_id = l.id) AS rack_count,
              (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.location_id = l.id) AS rack_device_count,
              (SELECT count(*)::int FROM general_devices g WHERE g.location_id = l.id) AS device_count,
              (SELECT count(*)::int FROM wlans w WHERE w.location_id = l.id) AS wlan_count,
              (SELECT count(*)::int FROM network_overview n WHERE n.location_id = l.id AND (n.gateway <> '' OR n.ip_adressbereich <> '' OR n.domaene <> '')) AS overview_filled
       FROM locations l WHERE l.customer_id = $1 ORDER BY l.name`,
        [customerId]
      ),
      pool.query(
        `SELECT
         (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) AS devices,
         (SELECT count(*)::int FROM rmm_sync_suggestions WHERE customer_id = $1 AND status = 'pending') AS pending_suggestions,
         (SELECT count(*)::int FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')) AS open_alerts,
         (SELECT severity FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')
            ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END LIMIT 1) AS worst_alert,
         (SELECT count(*)::int FROM it_users WHERE customer_id = $1) AS users,
         (SELECT count(*)::int FROM licenses WHERE customer_id = $1) AS licenses,
         -- Provider sind seit Migration 021 Zugänge der Kategorie "provider". Der Schlüssel heißt
         -- weiter providers: die Reifegrad-Bewertung (lib/completeness.js) und die Kacheln lesen
         -- ihn, und "wie viele Anbieter sind hinterlegt" bleibt genau dieselbe Aussage.
         (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1 AND kategorie = 'provider') AS providers,
         (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1) AS credentials,
         (SELECT count(*)::int FROM vlans WHERE customer_id = $1) AS vlans,
         (SELECT count(*)::int FROM racks WHERE customer_id = $1) AS racks,
         (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1) AS rack_devices,
         (SELECT count(*)::int FROM it_users WHERE customer_id = $1 AND linked_general_device_id <> '') AS linked_users,
         -- Zähler für die Bereichsgruppe der Kundenakte (Auftrag Punkt 6): Dokumente, Assets und
         -- Standorte fehlten bisher als Zahl, obwohl sie eigene Ansichten haben.
         (SELECT count(*)::int FROM documents WHERE customer_id = $1 AND deleted_at IS NULL) AS documents,
         (SELECT count(*)::int FROM assets WHERE customer_id = $1 AND deleted_at IS NULL) AS assets,
         (SELECT count(*)::int FROM locations WHERE customer_id = $1) AS locations,
         -- Kachel „MFA x/y" (M365-Import, Migration 037): aktive Mitgliedskonten verbundener Tenants.
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member') AS m365_members,
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member' AND u.mfa_state = 'registered') AS m365_mfa,
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member' AND u.mfa_state = 'unknown') AS m365_mfa_unknown`,
        [customerId]
      ),
      pool.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1 AND location_id IS NULL`, [customerId]),
      // Gerätetyp is free text, so this groups on the stored value as-is (trimmed) — no keyword
      // bucketing here; the frontend maps a type name to its color the same way the list table does.
      pool.query(
        `SELECT CASE WHEN btrim(geraetetyp) = '' THEN 'Ohne Typ' ELSE btrim(geraetetyp) END AS typ, count(*)::int AS n
       FROM general_devices WHERE customer_id = $1 GROUP BY 1 ORDER BY n DESC, 1`,
        [customerId]
      ),
      // Same guard as /api/licenses/expiring: ablaufdatum is free text in older rows, and one
      // malformed value (even "2026-02-30", which passes a plain regex) must not 500 the dashboard.
      pool.query(
        `SELECT id, produkt, lizenz, ablaufdatum, installiert_auf,
              (${fieldValidate.safeDateSql("ablaufdatum")} - CURRENT_DATE) AS days_left
       FROM licenses
       WHERE customer_id = $1
         AND ${fieldValidate.safeDateSql("ablaufdatum")} <= (CURRENT_DATE + INTERVAL '90 days')
       ORDER BY ablaufdatum ASC LIMIT 8`,
        [customerId]
      ),
      // „Letzte Änderungen": ohne rmm.view keine RMM-Einträge (Befehle, Alarme, Agenten …) — dieselbe Regel wie
      // der Verlauf auf der Geräteseite (lib/device-audit.js), im SQL, damit trotzdem acht Zeilen kommen.
      pool.query(
        `SELECT id, entity_type, entity_name, action, detail, result, actor, created_at FROM audit_log
       WHERE customer_id = $1${recentRmmFilter ? ` AND ${recentRmmFilter}` : ""} ORDER BY created_at DESC LIMIT 8`,
        [customerId]
      ),
      pool.query(
        `SELECT t.name, count(a.id)::int AS n FROM tags t JOIN tag_assignments a ON a.tag_id = t.id
       WHERE t.customer_id = $1 GROUP BY t.name ORDER BY n DESC, lower(t.name) LIMIT 8`,
        [customerId]
      ),
    ]);

    // Ablauf-Kachel (2026-09-21): dieselben 90 Tage, aber über BEIDE Quellen — die Lizenzen oben sind
    // auf acht Zeilen begrenzt (Anzeige), die Kachel braucht die echte Gesamtzahl. Die vollständige
    // Liste steht unter #/ablauf; hier stehen nur die Zahl und die nächsten paar Asset-Termine.
    const [licenseExpiries, assetExpiries] = await Promise.all([
      expiringLicenseRows(90, customerId),
      assetsRoutes.expiringAssets(pool, { days: 90, customerId }),
    ]);

    res.json({
      customer: customerRes.rows[0],
      locations: locationsRes.rows,
      counts: { ...countsRes.rows[0], devices_without_location: unassignedRes.rows[0].n },
      deviceTypes: typesRes.rows,
      expiringLicenses: expiringRes.rows,
      expiring: {
        days: 90,
        total: licenseExpiries.length + assetExpiries.length,
        assets: assetExpiries.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8),
      },
      // Die Zeile „Letzte Änderungen" als deutscher Satz — dieselben Texte wie der Feed der Aktivitäten (lib/rmm-overview-text.js), nie „command-created".
      recent: recentRes.rows.map((r) => { const a = overviewText.auditActivity(r); return { ...r, title: a.title, text_detail: a.detail }; }),
      topTags: tagsRes.rows,
    });
  });

};
