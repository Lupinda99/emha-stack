// Tags und Standort-Massenzuordnung
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const { parseBulkLocationTarget } = require("../lib/bulk-location");

module.exports = function register(app, deps) {
  const { currentUser, customerNameOf, locationInfo, logAudit, pool, viaAssistant } = deps;
  // Erst weiter unten in server.js angelegt: beim Aufruf über deps auflösen.
  const fkFieldValue = (...args) => deps.fkFieldValue(...args);
  const sendFieldError = (...args) => deps.sendFieldError(...args);

  // --- Tags (2026-09-15) ---
  // Free-form labels a customer's Geräte and Lizenzen can be grouped by ("Kasse", "kritisch",
  // "Warenwirtschaft") — the scaling answer to "which of these 140 devices belong together", where
  // Gerätetyp alone is too coarse. Deliberately per customer (see schema.sql) and deliberately
  // created-on-use: typing a new name in the tag field creates the tag, there is no separate
  // "tag management" screen to keep in sync.
  // Seit Runde 3 (2026-09-22) auch Benutzer und Zugänge: beides sind Listen, die bei einem größeren
  // Kunden dieselbe Grenze erreichen wie die Geräte („welche dieser 40 Zugänge gehören zur Kasse").
  const TAGGABLE_TYPES = {
    general_device: { table: "general_devices", label: "Gerät" },
    license: { table: "licenses", label: "Lizenz" },
    it_user: { table: "it_users", label: "Benutzer" },
    access_credential: { table: "access_credentials", label: "Zugang" },
  };
  const MAX_TAGS_PER_ENTITY = 25;
  const MAX_TAG_LENGTH = 40;

  // Trimmed, whitespace-collapsed, length-capped, de-duplicated case-insensitively — the same
  // normalization the unique index enforces, applied before the value ever reaches SQL so "Kasse",
  // " kasse " and "Kasse" can't become three chips on one row.
  function normalizeTagNames(input) {
    if (!Array.isArray(input)) return [];
    const byLower = new Map();
    for (const raw of input.slice(0, MAX_TAGS_PER_ENTITY)) {
      const name = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LENGTH);
      if (!name) continue;
      if (!byLower.has(name.toLowerCase())) byLower.set(name.toLowerCase(), name);
    }
    return [...byLower.values()];
  }

  // Creates the missing ones and returns every id — the ON CONFLICT targets the same
  // (customer_id, lower(name)) unique index, so a concurrent create of the same tag resolves to the
  // existing row instead of erroring, and the no-op DO UPDATE is what makes RETURNING give that id.
  async function ensureTagIds(customerId, names, actor) {
    const ids = [];
    for (const name of names) {
      const { rows } = await pool.query(
        `INSERT INTO tags (customer_id, name, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, lower(name)) DO UPDATE SET name = tags.name
       RETURNING id`,
        [customerId, name, actor]
      );
      ids.push(rows[0].id);
    }
    return ids;
  }

  async function tagsForEntities(entityType, ids) {
    const map = new Map();
    if (!ids || ids.length === 0) return map;
    const { rows } = await pool.query(
      `SELECT a.entity_id, t.name FROM tag_assignments a JOIN tags t ON t.id = a.tag_id
     WHERE a.entity_type = $1 AND a.entity_id = ANY($2::int[]) ORDER BY lower(t.name)`,
      [entityType, ids]
    );
    for (const r of rows) {
      if (!map.has(r.entity_id)) map.set(r.entity_id, []);
      map.get(r.entity_id).push(r.name);
    }
    return map;
  }

  async function tagsForEntity(entityType, id) {
    return (await tagsForEntities(entityType, [Number(id)])).get(Number(id)) || [];
  }

  // Replaces one row's tags with exactly `names` (the shape the edit dialog submits). An empty array
  // clears them; the delete-then-insert is scoped to this one entity so nothing else is touched.
  async function setEntityTags(customerId, entityType, entityId, names, actor) {
    const wanted = normalizeTagNames(names);
    const ids = await ensureTagIds(customerId, wanted, actor);
    await pool.query(`DELETE FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2 AND NOT (tag_id = ANY($3::int[]))`, [
      entityType,
      entityId,
      ids,
    ]);
    for (const tagId of ids) {
      await pool.query(
        `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
        [tagId, entityType, entityId, actor]
      );
    }
    return wanted;
  }

  // A customer's whole tag vocabulary + how often each is used, per entity type — feeds both the
  // autocomplete list and the record list's filter chips (a chip for a tag nothing carries anymore
  // would just be a dead end, so the frontend can skip those).
  app.get("/api/customers/:id/tags", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT t.id, t.name,
            count(a.id) FILTER (WHERE a.entity_type = 'general_device')::int AS device_count,
            count(a.id) FILTER (WHERE a.entity_type = 'license')::int AS license_count
     FROM tags t LEFT JOIN tag_assignments a ON a.tag_id = t.id
     WHERE t.customer_id = $1
     GROUP BY t.id ORDER BY lower(t.name)`,
      [req.params.id]
    );
    res.json({ tags: rows });
  });

  // Bulk assignment on top of the record list's existing multi-select (the same checkboxes bulk
  // delete already uses). `add` and `remove` are applied in that order; ids are filtered against the
  // customer's own rows first, so a manipulated request can't tag another customer's records.
  app.post("/api/customers/:id/tags/bulk", async (req, res) => {
    const spec = Object.prototype.hasOwnProperty.call(TAGGABLE_TYPES, String(req.body.entity_type)) ? TAGGABLE_TYPES[req.body.entity_type] : null;
    if (!spec) return res.status(400).json({ error: "Unbekannter Eintragstyp." });
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 1000);
    if (ids.length === 0) return res.status(400).json({ error: "Keine Einträge ausgewählt." });
    const ownRes = await pool.query(`SELECT id FROM ${spec.table} WHERE customer_id = $1 AND id = ANY($2::int[])`, [
      req.params.id,
      ids,
    ]);
    const ownIds = ownRes.rows.map((r) => r.id);
    if (ownIds.length === 0) return res.status(400).json({ error: "Keine passenden Einträge gefunden." });
    const actor = currentUser(req);
    const customerName = await customerNameOf(req.params.id);
    const addNames = normalizeTagNames(req.body.add);
    const removeNames = normalizeTagNames(req.body.remove);

    if (addNames.length > 0) {
      const tagIds = await ensureTagIds(req.params.id, addNames, actor);
      for (const tagId of tagIds) {
        for (const entityId of ownIds) {
          await pool.query(
            `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
            [tagId, req.body.entity_type, entityId, actor]
          );
        }
      }
    }
    if (removeNames.length > 0) {
      await pool.query(
        `DELETE FROM tag_assignments a USING tags t
       WHERE a.tag_id = t.id AND t.customer_id = $1 AND a.entity_type = $2 AND a.entity_id = ANY($3::int[])
         AND lower(t.name) = ANY($4::text[])`,
        [req.params.id, req.body.entity_type, ownIds, removeNames.map((n) => n.toLowerCase())]
      );
    }
    await logAudit(pool, {
      customerId: req.params.id,
      customerName,
      entityType: "tag",
      entityName: [...addNames, ...removeNames].join(", "),
      action: "updated",
      detail: viaAssistant(
        req,
        `${ownIds.length} ${spec.label}(e): ${[addNames.length ? `+${addNames.join(", ")}` : "", removeNames.length ? `−${removeNames.join(", ")}` : ""]
        .filter(Boolean)
        .join(" ")}`
      ),
      actor,
    });
    res.json({ updated: ownIds.length });
  });

  // Bulk-Standortzuweisung — the companion to the location_id column: existing customers have their
  // devices imported long before Standorte existed, with an empty free-text Standort, so nothing can
  // be backfilled automatically (verified against the real data: 124 devices, 3 Standorte, no
  // free-text value to match on). Without this, assigning them would mean opening 124 dialogs.
  app.post("/api/customers/:id/general-devices/bulk-location", async (req, res) => {
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 1000);
    if (ids.length === 0) return res.status(400).json({ error: "Keine Geräte ausgewählt." });
    // Abschluss-Fixrunde 3 (I1): leere/fehlende Auswahl löscht nie vorhandene Zuordnungen.
    const target = parseBulkLocationTarget(req.body);
    if (target.error) return res.status(400).json({ error: target.error });
    let locationId = null;
    try {
      if (!target.clear) locationId = await fkFieldValue("location_id", target.locationValue, req.params.id);
    } catch (err) {
      if (sendFieldError(res, err)) return;
      throw err;
    }
    const { rowCount } = await pool.query(
      `UPDATE general_devices SET location_id = $1 WHERE customer_id = $2 AND id = ANY($3::int[])`,
      [locationId, req.params.id, ids]
    );
    const loc = locationId ? await locationInfo(locationId) : null;
    await logAudit(pool, {
      customerId: req.params.id,
      customerName: await customerNameOf(req.params.id),
      entityType: "general_device",
      entityName: `${rowCount} Geräte`,
      action: "updated",
      detail: loc ? `Standort gesetzt: ${loc.name}` : "Standortzuordnung entfernt",
      actor: currentUser(req),
    });
    res.json({ updated: rowCount });
  });

  // Deleting the tag itself (not just one assignment) — cascades its assignments away via the FK.
  // The only way to get rid of a typo'd tag, since tags are otherwise created implicitly on use.
  app.delete("/api/tags/:id", async (req, res) => {
    const { rows } = await pool.query(`SELECT t.id, t.name, t.customer_id, c.name AS customer_name
     FROM tags t JOIN customers c ON c.id = t.customer_id WHERE t.id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(204).end();
    await pool.query(`DELETE FROM tags WHERE id = $1`, [req.params.id]);
    await logAudit(pool, {
      customerId: rows[0].customer_id,
      customerName: rows[0].customer_name,
      entityType: "tag",
      entityName: rows[0].name,
      action: "deleted",
      actor: currentUser(req),
    });
    res.status(204).end();
  });


  return { setEntityTags, tagsForEntities, tagsForEntity };
};
