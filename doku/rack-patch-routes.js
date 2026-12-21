// Patchen und Gebäudeverkabelung (2026-12-21): Daten für Weg/Patchliste/Dosenliste laden, mehrere Steck-Schritte in
// EINER Transaktion ausführen (Patch-Modus, „Reihe patchen", Umstecken, Rückgängig), Dosen bzw. Strecken auf der
// Rückseite von Patchfeld-Ports pflegen, Dosenliste als CSV. Regeln in public/racks-patch.js (dieselben zeigt die
// Oberfläche vorher als Vorschau).
//
// Registriert von rack-routes.js. Alle Routen hängen unter /api/customers/:id/…: Kundenkreis und Papierkorb-Riegel
// lösen den Kunden aus dem Pfad (lib/trashed-customer-guard.js, lib/scope-map.js), Schreiben braucht doku.write
// (server.js). Zusätzlich muss jeder genannte Port und jede genannte Verbindung zu genau diesem Kunden gehören – sonst
// 404, ohne zu verraten, ob es die Kennung woanders gibt.
//
// Sperren: wie beim Einbau erst sperren, dann mit frischem Schnappschuss prüfen. Gesperrt werden alle beteiligten Ports
// (FOR UPDATE, aufsteigende id); POST /api/connections sperrt seine beiden Ports genauso, zwei gleichzeitige Stecker auf
// denselben Port laufen also nacheinander, der zweite sieht den ersten.
"use strict";

const trash = require("./trash");
const rackModel = require("./public/racks-model");
const P = require("./public/racks-patch");

class PatchError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const intOf = (v) => {
  const n = typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const CONN_FIELDS = ["port_a_id", "port_b_id", "vlan", "cable_type", "speed", "note", "trunk", "tagged_vlans", "purpose", "length_cm", "cable_color"];

module.exports = function registerRackPatchRoutes(app, { pool, logAudit, currentUser }) {
  // Alle Daten, die Weg, Patchliste, Dosenliste und „Reihe patchen" brauchen – ohne jedes Zugangsdaten-Feld.
  async function patchData(db, customerId) {
    const [racks, devices, ports, connections, outlets, locations] = await Promise.all([
      db.query(`SELECT id, name, height_u, depth_mm, room_id, room_row, room_pos, location_id FROM racks WHERE customer_id = $1 ORDER BY name, id`, [customerId]),
      db.query(
        `SELECT d.id, d.name, d.type, d.rack_id, d.library_model, d.position_u, d.height_u, d.mount_side, d.shelf_id, d.shelf_x_mm,
                d.width_mm, d.height_mm, d.depth_mm, d.port_count, d.sfp_port_count, d.power_port_count
           FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY d.rack_id, d.position_u, d.id`,
        [customerId]
      ),
      db.query(
        `SELECT p.id, p.device_id, p.port_number, p.kind, p.label
           FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY p.device_id, p.port_number`,
        [customerId]
      ),
      db.query(
        `SELECT c.id, c.port_a_id, c.port_b_id, c.purpose, c.cable_type, c.cable_color, c.length_cm, c.vlan, c.trunk, c.speed, c.note
           FROM connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
          WHERE r.customer_id = $1 ORDER BY c.id`,
        [customerId]
      ),
      db.query(
        `SELECT o.id, o.port_id, o.label, o.room, o.location_id, COALESCE(l.name, '') AS location_name, o.note, o.peer_port_id
           FROM patch_outlets o LEFT JOIN locations l ON l.id = o.location_id WHERE o.customer_id = $1 ORDER BY o.id`,
        [customerId]
      ),
      db.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name, id`, [customerId]),
    ]);
    const byDevice = new Map(devices.rows.map((d) => [d.id, { ...d, ports: [] }]));
    for (const p of ports.rows) {
      const d = byDevice.get(p.device_id);
      if (d) d.ports.push({ id: p.id, port_number: p.port_number, kind: p.kind, label: p.label });
    }
    return {
      racks: racks.rows, devices: [...byDevice.values()], connections: connections.rows, outlets: outlets.rows, locations: locations.rows,
    };
  }

  async function customerName(customerId) {
    const { rows } = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
    return rows[0] ? rows[0].name : null;
  }

  app.get("/api/customers/:id/patch", async (req, res) => {
    const customerId = intOf(req.params.id);
    if (!customerId || !(await customerName(customerId))) return res.status(404).json({ error: "Kunde nicht gefunden" });
    res.json(await patchData(pool, customerId));
  });

  // Ports sperren und beschreiben (Gerät, Art, Patchfeld, Kunde); Name wie am Gerät für Meldungen.
  async function lockPorts(client, portIds) {
    const ids = [...new Set(portIds)].sort((a, b) => a - b);
    if (!ids.length) return new Map();
    const { rows } = await client.query(
      `SELECT p.id, p.kind, p.port_number, p.device_id, d.type, d.name AS device_name, d.library_model, r.customer_id, r.id AS rack_id
         FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
        WHERE p.id = ANY($1::int[]) ORDER BY p.id FOR UPDATE OF p`,
      [ids]
    );
    const deviceIds = [...new Set(rows.map((r) => r.device_id))];
    const { rows: siblings } = deviceIds.length
      ? await client.query(`SELECT id, device_id, port_number, kind FROM ports WHERE device_id = ANY($1::int[])`, [deviceIds])
      : { rows: [] };
    const out = new Map();
    for (const r of rows) {
      const dev = { id: r.device_id, library_model: r.library_model, ports: siblings.filter((s) => s.device_id === r.device_id) };
      out.set(r.id, { ...r, text: `„${r.device_name}“, ${rackModel.portDisplay({ id: r.id, port_number: r.port_number, kind: r.kind }, dev)}` });
    }
    return out;
  }

  // Ein Steck-Schritt aus dem Rumpf. Rückgabe normalisierte Form oder wirft PatchError(400).
  function normalizeOp(raw, i) {
    const o = raw || {};
    const at = `Schritt ${i + 1}: `;
    if (o.op === "connect") {
      const a = intOf(o.port_a_id);
      const b = intOf(o.port_b_id);
      if (!a || !b) throw new PatchError(400, `${at}Ungültige Ports.`);
      const defaults = P.cableDefaultsFrom(o);
      if (defaults.error) throw new PatchError(400, at + defaults.error);
      const vlan = o.vlan === undefined || o.vlan === null || o.vlan === "" ? null : Number.parseInt(o.vlan, 10);
      if (vlan !== null && (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094)) throw new PatchError(400, `${at}VLAN muss eine Zahl zwischen 1 und 4094 sein.`);
      const text = (v, max) => String(v || "").trim().slice(0, max);
      return {
        op: "connect", a, b, raw: o, vlan, ...defaults,
        speed: text(o.speed, 100), note: text(o.note, 2000), trunk: !!o.trunk, tagged_vlans: o.trunk ? text(o.tagged_vlans, 500) : "",
      };
    }
    if (o.op === "disconnect") {
      const id = intOf(o.id);
      if (!id) throw new PatchError(400, `${at}Ungültige Verbindung.`);
      return { op: "disconnect", id, undo: !!o.undo };
    }
    if (o.op === "move") {
      const id = intOf(o.id);
      const from = intOf(o.from_port_id);
      const to = intOf(o.to_port_id);
      if (!id || !from || !to) throw new PatchError(400, `${at}Umstecken braucht Verbindung, alten und neuen Port.`);
      return { op: "move", id, from, to };
    }
    throw new PatchError(400, `${at}Unbekannter Schritt.`);
  }

  // Mehrere Schritte in einer Transaktion: alles oder nichts. Antwort { results, undo } – `undo` sind die Schritte, die
  // diese Änderung wieder aufheben (der Patch-Modus legt sie auf seinen Rückgängig-Stapel).
  app.post("/api/customers/:id/patch", async (req, res) => {
    const customerId = intOf(req.params.id);
    const name = customerId ? await customerName(customerId) : null;
    if (!name) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const body = req.body || {};
    if (!Array.isArray(body.ops) || body.ops.length === 0) return res.status(400).json({ error: "Keine Schritte angegeben." });
    if (body.ops.length > P.LIMITS.ops) return res.status(400).json({ error: `Höchstens ${P.LIMITS.ops} Schritte auf einmal.` });
    let ops;
    try {
      ops = body.ops.map(normalizeOp);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    const actor = currentUser(req);
    const client = await pool.connect();
    const audits = [];
    let results;
    let undo;
    try {
      await client.query("BEGIN");
      // Verbindungen der Schritte (Trennen/Umstecken) zuerst lesen, um ihre Ports mitzusperren.
      const connIds = [...new Set(ops.filter((o) => o.op !== "connect").map((o) => o.id))];
      const { rows: connRows } = connIds.length ? await client.query(`SELECT * FROM connections WHERE id = ANY($1::int[])`, [connIds]) : { rows: [] };
      const portIds = [];
      for (const o of ops) {
        if (o.op === "connect") portIds.push(o.a, o.b);
        if (o.op === "move") portIds.push(o.from, o.to);
      }
      for (const c of connRows) portIds.push(c.port_a_id, c.port_b_id);
      const ports = await lockPorts(client, portIds);
      // Verbindungen nach der Sperre frisch lesen (zwischen erstem Lesen und Sperre getrennt?).
      const { rows: fresh } = await client.query(
        `SELECT * FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[]) OR id = ANY($2::int[])`,
        [[...ports.keys()], connIds]
      );
      const conns = new Map(fresh.map((c) => [c.id, c]));
      const busy = new Map();
      for (const c of fresh) {
        busy.set(c.port_a_id, c.id);
        busy.set(c.port_b_id, c.id);
      }
      const portOf = (id) => {
        const p = ports.get(id);
        if (!p || p.customer_id !== customerId) throw new PatchError(404, "Port nicht gefunden");
        return p;
      };
      const busyText = (id) => {
        const cid = busy.get(id);
        if (!cid) return "";
        const c = conns.get(cid);
        const other = c ? (c.port_a_id === id ? c.port_b_id : c.port_a_id) : null;
        const o = other ? ports.get(other) : null;
        return `${ports.get(id).text} ist schon belegt${o ? ` (→ ${o.text})` : ""}.`;
      };
      const info = (p) => ({ portId: p.id, deviceId: p.device_id, kind: p.kind, patch: p.type === "patchpanel", customerId: p.customer_id });

      // 1. Prüfen (Schritt für Schritt auf dem gedachten Zustand), nichts schreiben.
      const problems = [];
      const warnings = [];
      ops.forEach((o, i) => {
        const at = ops.length > 1 ? `Schritt ${i + 1}: ` : "";
        if (o.op === "connect") {
          const pa = portOf(o.a);
          const pb = portOf(o.b);
          const res = P.checkConnect({ ...info(pa), busy: busyText(o.a) }, { ...info(pb), busy: busyText(o.b) });
          const extras = rackModel.connectionExtrasFrom(o.raw, {}, [pa.kind, pb.kind]);
          if (extras.error) res.errors.push(extras.error);
          else Object.assign(o, extras);
          res.errors.forEach((t) => problems.push(at + t));
          res.warnings.forEach((t) => warnings.push(at + t));
          if (!res.errors.length) {
            busy.set(o.a, -1 - i);
            busy.set(o.b, -1 - i);
          }
        } else {
          const c = conns.get(o.id);
          if (!c || busy.get(c.port_a_id) !== c.id) {
            problems.push(`${at}Die Verbindung gibt es nicht mehr (inzwischen getrennt?). Bitte neu laden.`);
            return;
          }
          portOf(c.port_a_id);
          portOf(c.port_b_id);
          if (o.op === "disconnect") {
            busy.delete(c.port_a_id);
            busy.delete(c.port_b_id);
            return;
          }
          if (c.port_a_id !== o.from && c.port_b_id !== o.from) {
            problems.push(`${at}Die Verbindung hängt nicht mehr an diesem Port. Bitte neu laden.`);
            return;
          }
          const keep = c.port_a_id === o.from ? c.port_b_id : c.port_a_id;
          const pk = portOf(keep);
          const pt = portOf(o.to);
          const res = P.checkConnect({ ...info(pk), busy: "" }, { ...info(pt), busy: busyText(o.to) });
          res.errors.forEach((t) => problems.push(at + t));
          res.warnings.forEach((t) => warnings.push(at + t));
          busy.delete(o.from);
          busy.set(o.to, c.id);
          o.conn = c;
          o.keep = keep;
        }
      });
      if (problems.length) throw new PatchError(409, problems.length === 1 ? problems[0] : `${problems.length} Schritte gehen nicht: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? " …" : ""}`, { problems });
      if (warnings.length && !body.confirm) {
        throw new PatchError(409, warnings.length === 1 ? warnings[0] : `${warnings.length} Hinweise: ${warnings.slice(0, 3).join(" ")}${warnings.length > 3 ? " …" : ""}`, { needs_confirm: true, warnings });
      }

      // 2. Schreiben.
      results = [];
      undo = [];
      const pairName = (a, b) => `${ports.get(a).device_name} ↔ ${ports.get(b).device_name}`;
      for (const o of ops) {
        if (o.op === "connect") {
          const { rows } = await client.query(
            `INSERT INTO connections (port_a_id, port_b_id, vlan, cable_type, speed, note, created_by, trunk, tagged_vlans, purpose, length_cm, cable_color)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
            [o.a, o.b, o.vlan, o.cable_type, o.speed, o.note, actor, o.trunk, o.tagged_vlans, o.purpose, o.length_cm, o.cable_color]
          );
          results.push({ op: "connect", connection: rows[0] });
          undo.unshift({ op: "disconnect", id: rows[0].id, undo: true });
          audits.push({ entityName: pairName(o.a, o.b), action: "created", detail: "Im Patch-Modus gesteckt" });
        } else if (o.op === "disconnect") {
          const c = conns.get(o.id);
          // Rückgängig eines eben selbst gesteckten Kabels: wirklich weg (kein Papierkorb-Eintrag für einen Fehlklick).
          // Alles andere geht wie „Trennen" in den Papierkorb.
          const fresh = o.undo && c.created_by === actor && Date.now() - new Date(c.created_at).getTime() < 12 * 3600 * 1000;
          if (fresh) await client.query(`DELETE FROM connections WHERE id = $1`, [c.id]);
          else {
            await trash.moveToTrash(client, {
              table: "connections", id: c.id, customerId, actor, displayName: pairName(c.port_a_id, c.port_b_id),
            });
          }
          results.push({ op: "disconnect", id: c.id });
          const back = { op: "connect" };
          for (const f of CONN_FIELDS) back[f] = c[f];
          undo.unshift(back);
          audits.push({ entityName: pairName(c.port_a_id, c.port_b_id), action: "deleted", detail: fresh ? "Rückgängig (Patch-Modus)" : "Im Patch-Modus getrennt" });
        } else {
          const c = o.conn;
          const col = c.port_a_id === o.from ? "port_a_id" : "port_b_id";
          const { rows } = await client.query(`UPDATE connections SET ${col} = $1 WHERE id = $2 RETURNING *`, [o.to, c.id]);
          results.push({ op: "move", connection: rows[0] });
          undo.unshift({ op: "move", id: c.id, from_port_id: o.to, to_port_id: o.from });
          audits.push({ entityName: pairName(o.keep, o.to), action: "updated", detail: `Umgesteckt: ${ports.get(o.from).text} → ${ports.get(o.to).text}` });
        }
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof PatchError) return res.status(err.status).json({ error: err.message, ...err.extra });
      throw err;
    } finally {
      client.release();
    }
    const label = String(body.label || "").trim().slice(0, 60);
    for (const a of audits) {
      await logAudit(pool, {
        customerId, customerName: name, entityType: "connection", entityName: a.entityName, action: a.action,
        detail: label && a.action === "created" ? `${label}` : a.detail, actor,
      });
    }
    res.json({ results, undo });
  });

  // --- Dosen und Strecken auf der Rückseite ------------------------------------------------------------------------
  //
  // PUT /api/customers/:id/outlets  { items: [{ port_id, label, room, location_id, note } | { port_id, peer_port_id }],
  //                                   clear: [port_id] }
  // Setzt bzw. ersetzt die Rückseite der genannten Patchfeld-Ports (Massenpflege „1–24 → Dose 2.01–2.24"); `clear`
  // nimmt sie ab. Eine Strecke zwischen zwei Patchfeldern schreibt beide Enden. Alles oder nichts.
  app.put("/api/customers/:id/outlets", async (req, res) => {
    const customerId = intOf(req.params.id);
    const name = customerId ? await customerName(customerId) : null;
    if (!name) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items : [];
    const clear = Array.isArray(b.clear) ? b.clear.map(intOf) : [];
    if (!items.length && !clear.length) return res.status(400).json({ error: "Nichts zu ändern." });
    if (items.length + clear.length > 4 * P.LIMITS.rowCount) return res.status(400).json({ error: "Zu viele Einträge auf einmal." });
    if (clear.some((x) => !x)) return res.status(400).json({ error: "Ungültiger Port." });
    // Prüfen vor dem Speichern (Felder), dann unter Sperre (Ports, Kunde, Patchfeld, Standort).
    const norm = [];
    for (const [i, it] of items.entries()) {
      const port = intOf(it && it.port_id);
      if (!port) return res.status(400).json({ error: `Eintrag ${i + 1}: Ungültiger Port.` });
      if (it.peer_port_id !== undefined && it.peer_port_id !== null && it.peer_port_id !== "") {
        const peer = intOf(it.peer_port_id);
        if (!peer || peer === port) return res.status(400).json({ error: `Eintrag ${i + 1}: Ungültiger Gegen-Port.` });
        norm.push({ port, peer });
        continue;
      }
      const f = P.outletFieldsFrom(it);
      if (f.error) return res.status(400).json({ error: `Eintrag ${i + 1}: ${f.error}` });
      norm.push({ port, ...f });
    }
    const touched = new Set([...clear, ...norm.map((n) => n.port), ...norm.filter((n) => n.peer).map((n) => n.peer)]);
    if (touched.size !== clear.length + norm.length + norm.filter((n) => n.peer).length) {
      return res.status(400).json({ error: "Ein Port kommt mehrfach vor." });
    }
    const actor = currentUser(req);
    const client = await pool.connect();
    const changedByDevice = new Map();
    try {
      await client.query("BEGIN");
      const ports = await lockPorts(client, [...touched]);
      for (const id of touched) {
        const p = ports.get(id);
        if (!p || p.customer_id !== customerId) throw new PatchError(404, "Port nicht gefunden");
        if (p.type !== "patchpanel") throw new PatchError(400, `${p.text}: Dosen und Strecken gibt es nur an Patchfeld-Ports.`);
      }
      const locIds = [...new Set(norm.filter((n) => n.location_id).map((n) => n.location_id))];
      if (locIds.length) {
        const { rows } = await client.query(`SELECT id FROM locations WHERE id = ANY($1::int[]) AND customer_id = $2`, [locIds, customerId]);
        if (rows.length !== locIds.length) throw new PatchError(400, "Standort nicht gefunden.");
      }
      // Was bisher an den Ports hing (auch das Gegenende einer alten Strecke) – alles davon wird ersetzt.
      const { rows: old } = await client.query(
        `SELECT * FROM patch_outlets WHERE port_id = ANY($1::int[]) OR peer_port_id = ANY($1::int[]) FOR UPDATE`, [[...touched]]
      );
      // Eine alte Strecke zu einem NICHT genannten Port endet mit: dessen Seite muss mit (sonst bliebe eine halbe Strecke).
      const orphanEnds = old.filter((o) => o.peer_port_id && !touched.has(o.port_id)).map((o) => o.port_id);
      if (old.length) await client.query(`DELETE FROM patch_outlets WHERE id = ANY($1::int[])`, [old.map((o) => o.id)]);
      const note = (portId, text) => {
        const p = ports.get(portId);
        if (!p) return;
        if (!changedByDevice.has(p.device_name)) changedByDevice.set(p.device_name, []);
        changedByDevice.get(p.device_name).push(text);
      };
      for (const n of norm) {
        if (n.peer) {
          await client.query(
            `INSERT INTO patch_outlets (customer_id, port_id, peer_port_id, created_by) VALUES ($1, $2, $3, $4), ($1, $3, $2, $4)`,
            [customerId, n.port, n.peer, actor]
          );
          note(n.port, `Strecke hinten zu ${ports.get(n.peer).text}`);
        } else {
          await client.query(
            `INSERT INTO patch_outlets (customer_id, port_id, label, room, location_id, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [customerId, n.port, n.label, n.room, n.location_id, n.note, actor]
          );
          note(n.port, `Dose ${n.label}`);
        }
      }
      for (const id of clear) note(id, "Rückseite frei");
      if (orphanEnds.length) changedByDevice.set("(Gegenende)", [`${orphanEnds.length} Strecke(n) am Gegenende mit entfernt`]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof PatchError) return res.status(err.status).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }
    for (const [deviceName, list] of changedByDevice) {
      await logAudit(pool, {
        customerId, customerName: name, entityType: "device", entityName: deviceName, action: "updated",
        detail: `Gebäudeverkabelung: ${list.length > 4 ? `${list.slice(0, 4).join(", ")} … (${list.length} Ports)` : list.join(", ")}`, actor,
      });
    }
    res.json({ ok: true, changed: norm.length, cleared: clear.length });
  });

  // Dosenliste als CSV (Semikolon, UTF-8 mit BOM für Excel): Dose, Raum/Ort, Standort, Patchfeld, Port, Schrank, Weg.
  app.get("/api/customers/:id/outlets.csv", async (req, res) => {
    const customerId = intOf(req.params.id);
    const name = customerId ? await customerName(customerId) : null;
    if (!name) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const data = await patchData(pool, customerId);
    const g = P.buildGraph(data);
    const lines = [["Dose", "Raum/Ort", "Standort", "Patchfeld", "Port", "Schrank", "Weg", "Notiz"].map(P.csvCell).join(";")];
    const rows = data.outlets
      .filter((o) => !o.peer_port_id)
      .map((o) => {
        const hit = g.ports.get(o.port_id);
        const rack = hit ? g.racks.get(hit.device.rack_id) : null;
        return { o, hit, rack, path: P.pathText(g, P.tracePath(g, o.port_id)) };
      })
      .sort((x, y) => x.o.label.localeCompare(y.o.label, "de", { numeric: true }));
    for (const r of rows) {
      lines.push(
        [r.o.label, r.o.room, r.o.location_name, r.hit ? r.hit.device.name : "", r.hit ? rackModel.portShort(r.hit.port, r.hit.device) : "", r.rack ? r.rack.name : "", r.path, r.o.note]
          .map(P.csvCell).join(";")
      );
    }
    const file = `Dosenliste-${name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 60)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="Dosenliste.csv"; filename*=UTF-8''${encodeURIComponent(file)}`);
    res.send("\ufeff" + lines.join("\r\n") + "\r\n");
  });

  return { patchData };
};
