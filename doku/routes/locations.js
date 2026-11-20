// Standorte
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const trash = require("../trash");

module.exports = function register(app, deps) {
  const { currentUser, locationInfo, logAudit, pool } = deps;

  // --- Standorte (locations) ---
  // A customer can have more than one physical site; Schränke (racks) and the Netzwerkübersicht
  // both belong to a location now (see schema.sql's 2026-09-15 migration). Kept deliberately thin —
  // name + free-text notes — everything site-specific that actually needs structure lives on the
  // location's own network-overview/WLANs, not here.

  // Adresse, Zugang/Schlüssel und Arbeitsplätze (seit dem Kunden-Starter, Migration 202611201800).
  // Fehlende Felder im Rumpf bleiben beim Ändern unverändert; "" leert sie.
  const COLS = "id, name, notes, street, zip, city, access_notes, workplaces, created_at";
  function siteFields(body, current = {}) {
    const text = (key, max) => {
      if (body[key] === undefined) return { value: current[key] ?? null };
      const v = String(body[key] ?? "").trim();
      if (v.length > max) return { error: `${key} ist zu lang (höchstens ${max} Zeichen)` };
      return { value: v || null };
    };
    const out = {};
    for (const [key, max] of [["street", 200], ["zip", 20], ["city", 120], ["access_notes", 2000]]) {
      const r = text(key, max);
      if (r.error) return { error: r.error };
      out[key] = r.value;
    }
    if (body.workplaces === undefined) out.workplaces = current.workplaces ?? null;
    else if (body.workplaces === null || String(body.workplaces).trim() === "") out.workplaces = null;
    else {
      const n = Number(body.workplaces);
      if (!Number.isInteger(n) || n < 0 || n > 100000) return { error: "Arbeitsplätze: ganze Zahl von 0 bis 100000" };
      out.workplaces = n;
    }
    return { value: out };
  }

  app.get("/api/customers/:id/locations", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT l.id, l.name, l.notes, l.street, l.zip, l.city, l.access_notes, l.workplaces, l.created_at, count(r.id)::int AS rack_count
     FROM locations l LEFT JOIN racks r ON r.location_id = l.id
     WHERE l.customer_id = $1 GROUP BY l.id ORDER BY l.name`,
      [req.params.id]
    );
    res.json({ locations: rows });
  });

  app.post("/api/customers/:id/locations", async (req, res) => {
    const name = (req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    const site = siteFields(req.body);
    if (site.error) return res.status(400).json({ error: site.error });
    const customerRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const s = site.value;
    const { rows } = await pool.query(
      `INSERT INTO locations (customer_id, name, notes, street, zip, city, access_notes, workplaces)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
      [req.params.id, name, (req.body.notes || "").trim(), s.street, s.zip, s.city, s.access_notes, s.workplaces]
    );
    const location = rows[0];
    await logAudit(pool, {
      customerId: req.params.id,
      customerName: customerRes.rows[0].name,
      entityType: "location",
      entityName: location.name,
      action: "created",
      actor: currentUser(req),
    });
    res.status(201).json({ location });
  });

  app.patch("/api/locations/:id", async (req, res) => {
    const name = (req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    const before = await pool.query(
      `SELECT l.name, l.customer_id, l.street, l.zip, l.city, l.access_notes, l.workplaces, c.name AS customer_name
         FROM locations l JOIN customers c ON c.id = l.customer_id WHERE l.id = $1`,
      [req.params.id]
    );
    if (before.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
    const site = siteFields(req.body, before.rows[0]);
    if (site.error) return res.status(400).json({ error: site.error });
    const s = site.value;
    const { rows } = await pool.query(
      `UPDATE locations SET name = $1, notes = $2, street = $3, zip = $4, city = $5, access_notes = $6, workplaces = $7
        WHERE id = $8 RETURNING ${COLS}`,
      [name, (req.body.notes || "").trim(), s.street, s.zip, s.city, s.access_notes, s.workplaces, req.params.id]
    );
    await logAudit(pool, {
      customerId: before.rows[0].customer_id,
      customerName: before.rows[0].customer_name,
      entityType: "location",
      entityName: name,
      action: "updated",
      detail: before.rows[0].name !== name ? `Umbenannt von "${before.rows[0].name}"` : "",
      actor: currentUser(req),
    });
    res.json({ location: rows[0] });
  });

  // Was beim Löschen eines Standorts mitgeht — für die Rückfrage im Frontend („2 WLANs, Netzwerkdaten
  // mit Domänen-Admin-Passwort, 3 Schränke verlieren ihren Standort"). Nur Zahlen, nie Werte.
  app.get("/api/locations/:id/delete-preview", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
    const { rows } = await pool.query(
      `SELECT (SELECT count(*)::int FROM wlans WHERE location_id = $1) AS wlans,
            (SELECT count(*)::int FROM racks WHERE location_id = $1) AS racks,
            (SELECT count(*)::int FROM general_devices WHERE location_id = $1) AS devices,
            EXISTS (SELECT 1 FROM network_overview WHERE location_id = $1) AS network_overview,
            EXISTS (SELECT 1 FROM network_overview WHERE location_id = $1 AND domaenen_admin_passwort <> '') AS domain_admin_password`,
      [req.params.id]
    );
    res.json({ name: loc.name, ...rows[0] });
  });

  // Papierkorb statt endgültig (Tiefen-Audit A1, Befund 3): bisher löschte die Kaskade die
  // Netzwerkübersicht samt Domänen-Admin-Passwort und alle WLANs samt Passwörtern unwiderruflich.
  // Jetzt wandert der Standort mit diesen Kindern (Chiffrat unverändert, AAD bleibt der Kunde), den
  // Standort-Richtlinien des RMM und der Liste der Zeilen, die ihren Standort verlieren, in
  // record_trash (trash.js). Schränke und Geräte bleiben stehen ("kein Standort", ON DELETE SET NULL)
  // und bekommen ihn beim Wiederherstellen zurück.
  app.delete("/api/locations/:id", async (req, res) => {
    const loc = await locationInfo(req.params.id);
    if (!loc) return res.status(204).end();
    await trash.moveToTrashTx(pool, { table: "locations", id: req.params.id, customerId: loc.customer_id, actor: currentUser(req) });
    await logAudit(pool, {
      customerId: loc.customer_id,
      customerName: loc.customer_name,
      entityType: "location",
      entityName: loc.name,
      action: "deleted",
      detail: "In den Papierkorb verschoben (mit Netzwerkdaten und WLANs)",
      actor: currentUser(req),
    });
    res.status(204).end();
  });

};
