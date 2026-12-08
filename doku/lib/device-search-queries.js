// device-search-queries.js — die Abfragen der vertieften Gerätesuche (Paket rl-suche-bericht), die
// nicht in einer der großen Routendateien stehen sollen: die Geräteliste eines Kunden und die
// Zusatztreffer für Strg+K / die Suche über alle Kunden. Die Bausteine (MAC-Normalisierung, Muster,
// Hinweistext) stehen in lib/device-search.js, das echte SQL prüft device-search-db.test.js.
"use strict";

const deviceSearch = require("./device-search");

// Kunde › Geräte, die Liste links der Geräteseite (GET /api/customers/:id/devices-overview).
// Bewusst schlank und ohne Passwortfelder. `rmm`: der Aufrufer hat rmm.view (Benutzer, Hostname).
// Jede Zeile trägt `match_reason` (Seriennummer, MAC, Hostname, Benutzer, Tag) oder null bei einem
// direkten Treffer bzw. ohne Suchbegriff.
// Ohne rmm.view keine RMM-Angaben (Review Welle I): `last_seen_at`/`last_source` schreibt nur der Agent (Collector – letzter Lauf
// und Herkunft), `open_alerts` zählt RMM-Alarme, `agent_id` verrät den Agenten. Dann null bzw. '' – die Liste zeigt dazu „–“.
async function devicesOverview(pool, customerId, { q = "", limit = 100, offset = 0, rmm = false } = {}) {
  const params = [customerId];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  let where = "gd.customer_id = $1";
  let reasonSql = "NULL::text";
  const search = deviceSearch.parseSearch(q, { rmm });
  if (search) {
    const m = deviceSearch.buildMatch(search, {
      add, idExpr: "gd.id", serialExpr: "gd.serial",
      direct: (like) => `gd.name ILIKE ${like} OR gd.ip_adresse ILIKE ${like} OR gd.geraetetyp ILIKE ${like} OR gd.os ILIKE ${like} OR COALESCE(l.name,'') ILIKE ${like}`,
    });
    where += ` AND ${m.where}`;
    reasonSql = m.reason;
  }
  const limitP = add(limit);
  const offsetP = add(offset);
  const rmmP = add(Boolean(rmm));
  const { rows } = await pool.query(
    `SELECT gd.id, gd.name, gd.geraetetyp, gd.ip_adresse, gd.location_id,
            CASE WHEN ${rmmP}::boolean THEN gd.last_seen_at END AS last_seen_at,
            CASE WHEN ${rmmP}::boolean THEN gd.last_source ELSE '' END AS last_source,
            NULLIF(btrim(gd.os), '') AS os,
            COALESCE(l.name, '') AS location_name,
            (SELECT count(*)::int FROM rmm_sync_suggestions s
              WHERE s.general_device_id = gd.id AND s.status = 'pending') AS pending_suggestions,
            CASE WHEN ${rmmP}::boolean THEN (SELECT count(*)::int FROM rmm_alerts al
              WHERE al.general_device_id = gd.id AND al.status IN ('open','acknowledged')) END AS open_alerts,
            CASE WHEN ${rmmP}::boolean THEN (SELECT a.id FROM rmm_agents a WHERE a.general_device_id = gd.id AND a.status <> 'revoked' LIMIT 1) END AS agent_id,
            -- Fernsteuerungs-Recht, das MeshCentral nicht bestätigen kann (Filter ?filter=fernsteuerung der Attention):
            -- RMM-Angabe, deshalb nur mit rmm.view (sonst immer false).
            (${rmmP}::boolean AND EXISTS (SELECT 1 FROM rmm_remote_grants g JOIN rmm_agents ra ON ra.id = g.agent_id
              WHERE ra.general_device_id = gd.id AND ((NOT g.mesh_synced AND g.mesh_missing_since IS NOT NULL)
                OR (g.share_public_id IS NOT NULL AND g.share_removed_at IS NULL AND g.share_remove_failures >= 5 AND g.expires_at > now())))) AS mesh_unsynced,
            -- Abschluss-Fixrunde 3 (Review M6): Tags für den Tag-Filter von Kunde › Geräte gleich mit,
            -- statt die ganze Geräteliste ein zweites Mal zu laden.
            COALESCE((SELECT array_agg(t.name ORDER BY lower(t.name)) FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id
                       WHERE ta.entity_type = 'general_device' AND ta.entity_id = gd.id), '{}') AS tags,
            ${reasonSql} AS match_reason,
            count(*) OVER ()::int AS total
       FROM general_devices gd
       LEFT JOIN locations l ON l.id = gd.location_id
      WHERE ${where}
      ORDER BY COALESCE(l.name, 'ZZZ') , lower(gd.name)
      LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );
  const total = rows.length
    ? rows[0].total
    : (search ? 0 : (await pool.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`, [customerId])).rows[0].n);
  for (const r of rows) delete r.total;
  return { items: rows, total };
}

// Zusatztreffer für die Palette (Strg+K) und die Suche über alle Kunden: Geräte, die nur über
// Seriennummer, MAC, Hostname, Benutzer oder Tag zum Begriff passen — die Treffer über Name, IP usw.
// liefert die Registry-Suche in server.js (globalSearch) schon. `rmm`: rmm.view (Benutzer, Hostname);
// `serial`: Seriennummer darf mitsuchen (in der Palette nur mit rmm.view). Papierkorb-Kunden nie.
async function extraDeviceHits(pool, q, { rmm = false, serial = false, limit = 10 } = {}) {
  const search = deviceSearch.parseSearch(q, { rmm });
  if (!search) return [];
  const params = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const m = deviceSearch.buildMatch(search, { add, idExpr: "gd.id", serialExpr: serial ? "gd.serial" : null, direct: null });
  const limitP = add(limit);
  const { rows } = await pool.query(
    `SELECT gd.id, gd.name, gd.customer_id, c.name AS customer_name, ${m.reason} AS match_reason
       FROM general_devices gd JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
      WHERE ${m.extWhere}
      ORDER BY lower(gd.name), gd.id
      LIMIT ${limitP}`,
    params
  );
  return rows;
}

module.exports = { devicesOverview, extraDeviceHits };
