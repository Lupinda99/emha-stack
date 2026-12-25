// Räume mit mehreren Schränken (2026-12-20): Raum anlegen/ändern/in den Papierkorb, Schrank in Raum, Reihe und Platz
// setzen, Raumansicht laden. Regeln in public/racks-room.js (dieselben prüft die Oberfläche für Vorschau und Dialoge).
//
// Registriert von rack-routes.js (eine Schrank-Welt; rack-raum-db.test.js prüft gegen eine Wegwerf-Datenbank). Kundenkreis: /api/customers/:id/…, /api/rack-rooms/:id und /api/racks/:id/… lösen den
// Kunden über lib/trashed-customer-guard.js auf; Schreiben braucht doku.write (server.js), der Papierkorb doku.delete
// (lib/permission-gates.js).
//
// Sperren: wer Plätze ändert, sperrt zuerst die beteiligten Räume (FOR UPDATE, aufsteigende id), dann den Schrank.
// Zwei gleichzeitige Verschiebungen in dieselbe Reihe laufen so nacheinander; die Eindeutigkeit (Raum, Reihe, Platz)
// prüft die Datenbank zusätzlich beim COMMIT (DEFERRABLE).
"use strict";

const trash = require("./trash");
const cableLog = require("./lib/cable-log");
const R = require("./public/racks-room");

class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ROOM_COLUMNS = "id, customer_id, location_id, name, notes, row_names, created_at";

// Ein Schrank in Raum/Reihe/Platz oder heraus — in der Transaktion des Aufrufers. `target` aus R.placementFrom.
// Rückgabe { rack, before, after, room, locationChanged } für den Verlauf; wirft RoomError.
// opts.requireFree: der Schrank darf (unter der Sperre geprüft) noch in keinem Raum stehen, sonst 409.
async function moveRackTx(client, rackId, target, opts = {}) {
  const first = await client.query(`SELECT id, room_id FROM racks WHERE id = $1`, [rackId]);
  if (!first.rows.length) throw new RoomError(404, "Schrank nicht gefunden");
  const roomIds = [...new Set([first.rows[0].room_id, target.room_id].filter((x) => x != null))].sort((a, b) => a - b);
  const rooms = new Map();
  for (const id of roomIds) {
    const { rows } = await client.query(`SELECT ${ROOM_COLUMNS} FROM rack_rooms WHERE id = $1 FOR UPDATE`, [id]);
    if (rows.length) rooms.set(id, rows[0]);
  }
  const { rows: rk } = await client.query(
    `SELECT id, name, customer_id, location_id, room_id, room_row, room_pos FROM racks WHERE id = $1 FOR UPDATE`, [rackId]
  );
  const rack = rk[0];
  // Zwischen erstem Lesen und Sperre in den Papierkorb gelegt oder gelöscht.
  if (!rack) throw new RoomError(404, "Schrank nicht gefunden");
  // Inzwischen von jemand anderem umgestellt (anderer Raum als eben gesperrt): nicht raten, neu versuchen lassen.
  if (rack.room_id !== first.rows[0].room_id) throw new RoomError(409, "Der Schrank wurde gerade woanders hingestellt. Bitte die Ansicht neu laden.");
  if (opts.requireFree && rack.room_id != null) {
    const at = rooms.get(rack.room_id);
    throw new RoomError(409, `„${rack.name}“ steht schon in einem Raum${at ? ` (${at.name})` : ""}. Erst dort herausnehmen oder im Raum verschieben.`);
  }
  const room = target.room_id != null ? rooms.get(target.room_id) : null;
  if (target.room_id != null) {
    if (!room || room.customer_id !== rack.customer_id) throw new RoomError(404, "Raum nicht gefunden");
    if (target.row > room.row_names.length) throw new RoomError(400, `Den Raum „${room.name}“ gibt es nur mit ${room.row_names.length} ${room.row_names.length === 1 ? "Reihe" : "Reihen"}.`);
  }
  const before = rack.room_id != null ? { room: rooms.get(rack.room_id), row: rack.room_row, pos: rack.room_pos } : null;

  // Heraus aus der alten Reihe, Nachbarn rücken auf.
  if (rack.room_id != null) {
    await client.query(`UPDATE racks SET room_id = NULL, room_row = NULL, room_pos = NULL WHERE id = $1`, [rackId]);
    await client.query(
      `UPDATE racks SET room_pos = room_pos - 1 WHERE room_id = $1 AND room_row = $2 AND room_pos > $3`,
      [rack.room_id, rack.room_row, rack.room_pos]
    );
  }
  let after = null;
  let locationChanged = null;
  if (room) {
    const { rows: rowRacks } = await client.query(
      `SELECT id FROM racks WHERE room_id = $1 AND room_row = $2 ORDER BY room_pos, id`, [room.id, target.row]
    );
    if (rowRacks.length >= R.LIMITS.pos[1]) throw new RoomError(409, `In einer Reihe stehen höchstens ${R.LIMITS.pos[1]} Schränke.`);
    const order = R.insertOrder(rowRacks.map((r) => r.id), rack.id, target.pos);
    await client.query(
      `UPDATE racks r SET room_id = $1, room_row = $2, room_pos = v.pos
         FROM unnest($3::int[]) WITH ORDINALITY AS v(id, pos) WHERE r.id = v.id`,
      [room.id, target.row, order]
    );
    after = { room, row: target.row, pos: order.indexOf(rack.id) + 1 };
    locationChanged = R.locationChange(rack, room);
    if (locationChanged != null) await client.query(`UPDATE racks SET location_id = $1 WHERE id = $2`, [locationChanged, rack.id]);
  }
  return { rack, before, after, room, locationChanged };
}

function placeText(p) {
  if (!p) return "ohne Raum";
  const rowName = p.room.row_names[p.row - 1] || `Reihe ${p.row}`;
  return `Raum „${p.room.name}“, ${rowName}, Platz ${p.pos}`;
}

module.exports = function registerRackRoomRoutes(app, deps) {
  const { pool, logAudit, currentUser, resolveLocationId } = deps;

  async function inTx(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const fail = (res, err) => {
    if (err instanceof RoomError) return res.status(err.status).json({ error: err.message });
    // Eindeutigkeit beim COMMIT verletzt (sollte die Sperre verhindern): als Konflikt melden, nicht als 500.
    if (err && err.code === "23505") return res.status(409).json({ error: "Der Platz wurde gerade belegt. Bitte die Ansicht neu laden." });
    // Deadlock (zwei Änderungen am selben Raum gleichzeitig): Postgres hat eine abgebrochen, nichts ist halb gespeichert.
    if (err && err.code === "40P01") return res.status(409).json({ error: "Gerade hat jemand anderes am selben Raum gearbeitet. Bitte die Ansicht neu laden und noch einmal versuchen." });
    throw err;
  };

  async function locationName(id) {
    if (id == null) return "";
    const { rows } = await pool.query(`SELECT name FROM locations WHERE id = $1`, [id]);
    return rows[0] ? rows[0].name : "";
  }

  // Räume eines Kunden (Schrankliste, Dialoge).
  async function roomsForCustomer(customerId) {
    const { rows } = await pool.query(
      `SELECT rr.id, rr.name, rr.notes, rr.row_names, rr.location_id, rr.created_at, count(r.id)::int AS rack_count
         FROM rack_rooms rr LEFT JOIN racks r ON r.room_id = rr.id
        WHERE rr.customer_id = $1 GROUP BY rr.id ORDER BY rr.name, rr.id`,
      [customerId]
    );
    return rows;
  }

  // Raum mit allen Schränken, Geräten, Ports und den Verbindungen, die einen dieser Ports berühren.
  async function getRoomFullData(roomId) {
    const roomRes = await pool.query(
      `SELECT rr.id, rr.customer_id, rr.location_id, rr.name, rr.notes, rr.row_names, c.name AS customer_name,
              COALESCE(l.name, '') AS location_name
         FROM rack_rooms rr JOIN customers c ON c.id = rr.customer_id LEFT JOIN locations l ON l.id = rr.location_id
        WHERE rr.id = $1`,
      [roomId]
    );
    if (!roomRes.rows.length) return null;
    const room = roomRes.rows[0];
    const racks = (await pool.query(
      `SELECT id, name, height_u, depth_mm, location_id, room_id, room_row, room_pos FROM racks WHERE room_id = $1 ORDER BY room_row, room_pos, id`,
      [roomId]
    )).rows;
    const rackIds = racks.map((r) => r.id);
    const devices = rackIds.length ? (await pool.query(
      `SELECT id, rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, power_source,
              mount_side, depth_mm, power_w, power_port_count, library_model, shelf_id, shelf_x_mm, width_mm, height_mm,
              planned, plan_note, plan_done_at, plan_done_by
         FROM devices WHERE rack_id = ANY($1::int[]) ORDER BY rack_id, position_u, mount_side, shelf_x_mm NULLS FIRST`,
      [rackIds]
    )).rows : [];
    const deviceIds = devices.map((d) => d.id);
    const ports = deviceIds.length ? (await pool.query(
      `SELECT id, device_id, port_number, kind, label, mark, mark_note FROM ports WHERE device_id = ANY($1::int[]) ORDER BY device_id, kind, port_number`,
      [deviceIds]
    )).rows : [];
    const connections = deviceIds.length ? (await pool.query(
      `SELECT conn.id, conn.port_a_id, conn.port_b_id, conn.vlan, conn.cable_type, conn.speed, conn.note,
              conn.trunk, conn.tagged_vlans, conn.purpose, conn.length_cm, conn.cable_color, conn.cable_no, conn.planned, conn.plan_done_at, conn.plan_done_by,
              ${cableLog.END_COLUMNS("conn")}
         FROM connections conn ${cableLog.END_JOIN("conn")}
        WHERE conn.port_a_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[]))
           OR conn.port_b_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[]))`,
      [deviceIds]
    )).rows : [];
    const portsOf = new Map();
    for (const p of ports) {
      if (!portsOf.has(p.device_id)) portsOf.set(p.device_id, []);
      portsOf.get(p.device_id).push(p);
    }
    const devicesOf = new Map();
    for (const d of devices) {
      if (!devicesOf.has(d.rack_id)) devicesOf.set(d.rack_id, []);
      devicesOf.get(d.rack_id).push({ ...d, ports: portsOf.get(d.id) || [] });
    }
    // Für die Dialoge: übrige Schränke und Räume des Kunden (nur Namen und Lage).
    const [otherRacks, rooms, locations] = await Promise.all([
      pool.query(
        `SELECT r.id, r.name, r.location_id, r.room_id, r.room_row, r.room_pos, COALESCE(rr.name, '') AS room_name
           FROM racks r LEFT JOIN rack_rooms rr ON rr.id = r.room_id WHERE r.customer_id = $1 ORDER BY r.name, r.id`,
        [room.customer_id]
      ),
      roomsForCustomer(room.customer_id),
      pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [room.customer_id]),
    ]);
    return {
      room,
      racks: racks.map((r) => ({ ...r, devices: devicesOf.get(r.id) || [] })),
      connections,
      customerRacks: otherRacks.rows,
      customerRooms: rooms,
      locations: locations.rows,
    };
  }

  // Lage eines Schranks im Raum für die Schrankansicht: Raum, Reihe, Nachbarn links/rechts (Blick von vorn).
  async function rackRoomContext(rackId) {
    const { rows } = await pool.query(
      `SELECT r.room_id, r.room_row, r.room_pos, rr.name, rr.row_names FROM racks r JOIN rack_rooms rr ON rr.id = r.room_id WHERE r.id = $1`,
      [rackId]
    );
    if (!rows.length) return null;
    const x = rows[0];
    const { rows: row } = await pool.query(
      `SELECT id, name, room_id, room_row, room_pos FROM racks WHERE room_id = $1 AND room_row = $2 ORDER BY room_pos, id`,
      [x.room_id, x.room_row]
    );
    const nb = R.neighbours({ id: Number(rackId), room_id: x.room_id, room_row: x.room_row }, row);
    const slim = (r) => (r ? { id: r.id, name: r.name } : null);
    return {
      id: x.room_id, name: x.name, row: x.room_row, rowName: x.row_names[x.room_row - 1] || `Reihe ${x.room_row}`,
      pos: x.room_pos, rows: x.row_names.length, left: slim(nb.left), right: slim(nb.right),
    };
  }

  // --- Routen ------------------------------------------------------------------------------------

  app.post("/api/customers/:id/rack-rooms", async (req, res) => {
    const fields = R.roomFieldsFrom(req.body, null);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const rawIds = req.body.rack_ids === undefined ? [] : req.body.rack_ids;
    if (!Array.isArray(rawIds) || rawIds.length > R.LIMITS.pos[1]) return res.status(400).json({ error: "Ungültige Schrankliste." });
    const rackIds = [...new Set(rawIds.map(Number))];
    if (rackIds.some((n) => !Number.isInteger(n) || n < 1)) return res.status(400).json({ error: "Ungültige Schrankliste." });
    const customerRes = await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [req.params.id]);
    if (!customerRes.rows.length) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const customerId = Number(req.params.id);

    // Ablehnende Prüfung vor dem Speichern: jeder Schrank gehört dem Kunden und steht noch in keinem Raum.
    let racks = [];
    if (rackIds.length) {
      racks = (await pool.query(
        `SELECT r.id, r.name, r.location_id, r.room_id, COALESCE(rr.name, '') AS room_name
           FROM racks r LEFT JOIN rack_rooms rr ON rr.id = r.room_id WHERE r.id = ANY($1::int[]) AND r.customer_id = $2`,
        [rackIds, customerId]
      )).rows;
      if (racks.length !== rackIds.length) return res.status(404).json({ error: "Mindestens ein Schrank wurde nicht gefunden." });
      const placed = racks.filter((r) => r.room_id != null);
      if (placed.length) {
        return res.status(409).json({ error: `Schon in einem Raum: ${placed.map((r) => `„${r.name}“ (${r.room_name})`).join(", ")}. Erst dort herausnehmen oder im Raum verschieben.` });
      }
    }
    // Standort: angegeben, sonst der gemeinsame der Schränke, sonst wie beim Schrank (einziger bzw. neuer Hauptstandort).
    let locationId = null;
    if (req.body.location_id !== undefined && req.body.location_id !== null && req.body.location_id !== "") {
      locationId = await resolveLocationId(customerId, req.body.location_id);
      if (!locationId) return res.status(400).json({ error: "Ungültiger Standort." });
    } else {
      const common = [...new Set(racks.map((r) => r.location_id).filter((x) => x != null))];
      locationId = common.length === 1 ? common[0] : await resolveLocationId(customerId, undefined);
      if (!locationId) return res.status(400).json({ error: "Bitte einen Standort auswählen." });
    }

    let room;
    const moved = [];
    try {
      room = await inTx(async (client) => {
        const { rows } = await client.query(
          `INSERT INTO rack_rooms (customer_id, location_id, name, notes, row_names) VALUES ($1, $2, $3, $4, $5) RETURNING ${ROOM_COLUMNS}`,
          [customerId, locationId, fields.value.name, fields.value.notes, fields.value.row_names]
        );
        // Reihenfolge der Auswahl = Reihenfolge von links nach rechts in Reihe 1.
        for (const id of rackIds) moved.push(await moveRackTx(client, id, { room_id: rows[0].id, row: 1, pos: null }, { requireFree: true }));
        return rows[0];
      });
    } catch (err) {
      return fail(res, err);
    }
    const actor = currentUser(req);
    const customerName = customerRes.rows[0].name;
    await logAudit(pool, {
      customerId, customerName, entityType: "rack_room", entityName: room.name, action: "created",
      detail: [`${room.row_names.length} ${room.row_names.length === 1 ? "Reihe" : "Reihen"}`, moved.length ? `${moved.length} Schränke hineingestellt` : ""].filter(Boolean).join(" · "),
      actor,
    });
    for (const m of moved) await auditMove(customerId, customerName, m, actor);
    res.status(201).json({ room });
  });

  async function auditMove(customerId, customerName, m, actor) {
    const loc = m.locationChanged != null ? ` · Standort übernommen: ${await locationName(m.locationChanged)}` : "";
    await logAudit(pool, {
      customerId, customerName, entityType: "rack", entityName: m.rack.name, action: "updated",
      detail: `Aufstellung: ${placeText(m.before)} → ${placeText(m.after)}${loc}`, actor,
    });
  }

  app.get("/api/rack-rooms/:id", async (req, res) => {
    const data = await getRoomFullData(req.params.id);
    if (!data) return res.status(404).json({ error: "Raum nicht gefunden" });
    res.json(data);
  });

  app.patch("/api/rack-rooms/:id", async (req, res) => {
    const cur = await pool.query(
      `SELECT rr.*, c.name AS customer_name FROM rack_rooms rr JOIN customers c ON c.id = rr.customer_id WHERE rr.id = $1`, [req.params.id]
    );
    if (!cur.rows.length) return res.status(404).json({ error: "Raum nicht gefunden" });
    const before = cur.rows[0];
    const fields = R.roomFieldsFrom(req.body, before);
    if (fields.error) return res.status(400).json({ error: fields.error });
    let locationId = before.location_id;
    if (req.body.location_id !== undefined) {
      // Ein Raum steht an einem Standort: leer oder ungültig wird abgelehnt, nicht still geleert (sonst fehlt er in der Schrankliste).
      const wanted = /^\d+$/.test(String(req.body.location_id)) ? parseInt(req.body.location_id, 10) : 0;
      if (!wanted) return res.status(400).json({ error: "Ungültiger Standort." });
      const check = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [wanted, before.customer_id]);
      if (!check.rows.length) return res.status(400).json({ error: "Ungültiger Standort." });
      locationId = wanted;
    }
    let room;
    let followed = 0;
    try {
      room = await inTx(async (client) => {
        const locked = await client.query(`SELECT row_names FROM rack_rooms WHERE id = $1 FOR UPDATE`, [req.params.id]);
        if (!locked.rows.length) throw new RoomError(404, "Raum nicht gefunden");
        // Weniger Reihen: nur, wenn die wegfallenden leer sind (unter der Sperre, mit frischem Stand).
        const keep = fields.value.row_names.length;
        const busy = await client.query(
          `SELECT room_row, count(*)::int AS n FROM racks WHERE room_id = $1 AND room_row > $2 GROUP BY room_row ORDER BY room_row`,
          [req.params.id, keep]
        );
        if (busy.rows.length) {
          const names = busy.rows.map((b) => `${locked.rows[0].row_names[b.room_row - 1] || `Reihe ${b.room_row}`} (${b.n} ${b.n === 1 ? "Schrank" : "Schränke"})`);
          throw new RoomError(409, `Diese Reihen sind nicht leer: ${names.join(", ")}. Erst die Schränke in eine andere Reihe stellen.`);
        }
        const { rows } = await client.query(
          `UPDATE rack_rooms SET name = $1, notes = $2, row_names = $3, location_id = $4 WHERE id = $5 RETURNING ${ROOM_COLUMNS}`,
          [fields.value.name, fields.value.notes, fields.value.row_names, locationId, req.params.id]
        );
        // Schränke im Raum stehen dort, wo der Raum steht.
        if (locationId != null && locationId !== before.location_id) {
          const r = await client.query(`UPDATE racks SET location_id = $1 WHERE room_id = $2 AND location_id IS DISTINCT FROM $1`, [locationId, req.params.id]);
          followed = r.rowCount;
        }
        return rows[0];
      });
    } catch (err) {
      return fail(res, err);
    }
    const parts = [];
    if (before.name !== room.name) parts.push(`Umbenannt von „${before.name}“`);
    if ((before.notes || "") !== room.notes) parts.push("Notiz geändert");
    if (before.row_names.join("\u0000") !== room.row_names.join("\u0000")) parts.push(`Reihen: ${room.row_names.join(", ")}`);
    if (before.location_id !== room.location_id) parts.push(`Standort: ${(await locationName(room.location_id)) || "ohne"}${followed ? ` (${followed} ${followed === 1 ? "Schrank zieht" : "Schränke ziehen"} mit)` : ""}`);
    await logAudit(pool, {
      customerId: room.customer_id, customerName: before.customer_name, entityType: "rack_room", entityName: room.name,
      action: "updated", detail: parts.join(" · "), actor: currentUser(req),
    });
    res.json({ room });
  });

  // In den Papierkorb: die Schränke bleiben und stehen danach „ohne Raum“; das Wiederherstellen stellt sie zurück
  // (trash.js CHILDREN.rack_rooms), soweit ihr Platz noch frei ist.
  app.delete("/api/rack-rooms/:id", async (req, res) => {
    const existing = await pool.query(
      `SELECT rr.name, rr.customer_id, c.name AS customer_name FROM rack_rooms rr JOIN customers c ON c.id = rr.customer_id WHERE rr.id = $1`,
      [req.params.id]
    );
    if (!existing.rows.length) return res.status(204).end();
    const payload = await trash.moveToTrashTx(pool, {
      table: "rack_rooms", id: req.params.id, customerId: existing.rows[0].customer_id, actor: currentUser(req),
    });
    const counts = trash.childCounts("rack_rooms", payload && payload.children);
    await logAudit(pool, {
      customerId: existing.rows[0].customer_id, customerName: existing.rows[0].customer_name, entityType: "rack_room",
      entityName: existing.rows[0].name, action: "deleted",
      detail: `In den Papierkorb verschoben; ${counts.racks || 0} ${counts.racks === 1 ? "Schrank steht" : "Schränke stehen"} jetzt ohne Raum`,
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  // Schrank in Raum, Reihe und Platz setzen, zwischen Reihen und Räumen verschieben oder herausnehmen (room_id: null).
  app.post("/api/racks/:id/room", async (req, res) => {
    const target = R.placementFrom(req.body);
    if (target.error) return res.status(400).json({ error: target.error });
    const ctx = await pool.query(
      `SELECT r.customer_id, c.name AS customer_name FROM racks r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`, [req.params.id]
    );
    if (!ctx.rows.length) return res.status(404).json({ error: "Schrank nicht gefunden" });
    let m;
    try {
      m = await inTx((client) => moveRackTx(client, Number(req.params.id), target.value));
    } catch (err) {
      return fail(res, err);
    }
    const same = m.before && m.after && m.before.room.id === m.after.room.id && m.before.row === m.after.row && m.before.pos === m.after.pos;
    if (!same && (m.before || m.after)) await auditMove(ctx.rows[0].customer_id, ctx.rows[0].customer_name, m, currentUser(req));
    res.json({
      room_id: m.after ? m.after.room.id : null,
      room_row: m.after ? m.after.row : null,
      room_pos: m.after ? m.after.pos : null,
      location_changed: m.locationChanged != null,
    });
  });

  return { roomsForCustomer, getRoomFullData, rackRoomContext, moveRackTx, RoomError, placeText };
};

module.exports.moveRackTx = moveRackTx;
module.exports.RoomError = RoomError;
