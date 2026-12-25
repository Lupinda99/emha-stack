// Patchen und Gebäudeverkabelung (2026-12-21): Daten für Weg/Patchliste/Dosenliste laden, mehrere Steck-Schritte in
// EINER Transaktion ausführen (Patch-Modus, „Reihe patchen", Umstecken, Rückgängig), Dosen bzw. Strecken auf der
// Rückseite von Patchfeld-Ports pflegen, Dosenliste als CSV. Regeln in public/racks-patch.js (dieselben zeigt die
// Oberfläche vorher als Vorschau).
//
// Registriert von rack-routes.js. Alle Routen hängen unter /api/customers/:id/…: Kundenkreis und Papierkorb-Riegel
// lösen den Kunden aus dem Pfad (lib/trashed-customer-guard.js, lib/scope-map.js), Schreiben braucht doku.write
// (server.js). Zusätzlich muss jeder genannte Port und jede genannte Verbindung zu genau diesem Kunden gehören – sonst
// 404, ohne zu verraten, ob es die Kennung woanders gibt (unbekannt und fremd gleich, Review 3 K3).
//
// Rechte (Review 3, B1/W1/W3): Trennen und Umstecken eines bestehenden Kabels sowie Abnehmen oder Ersetzen einer
// vorhandenen Dose/Strecke brauchen `doku.delete` – wie DELETE /api/connections/:id. Geprüft in lib/permission-gates.js
// (aus dem Rumpf) UND hier (auch, was erst unter Sperre sichtbar ist). Entferntes geht immer in den Papierkorb.
// Rückgängig entscheidet der Server: Ein Gegen-Schritt trägt einen signierten Nachweis (`undo_token`: Verbindung, beide
// Enden, Stand der Felder, Benutzer, Sitzung des Patch-Modus). Ohne `doku.delete` darf nur ein Kabel zurückgenommen
// werden, das derselbe Benutzer in derselben Sitzung gesteckt hat und das seitdem unverändert ist; abweichender Stand
// → 409 für alle. Der Schlüssel lebt nur im Prozess: nach einem Neustart gibt es kein Rückgängig mehr.
// Ein zurückgenommenes Trennen holt dasselbe Kabel aus dem Papierkorb (gleiche Kennung), damit auch die Schritte davor sich noch
// zurücknehmen lassen; ist der Eintrag weg oder der Nachweis ungültig, wird neu gesteckt.
//
// Sperren: wie beim Einbau erst sperren, dann mit frischem Schnappschuss prüfen. Gesperrt werden alle beteiligten Ports
// (FOR UPDATE, aufsteigende id); POST /api/connections sperrt seine beiden Ports genauso, zwei gleichzeitige Stecker auf
// denselben Port laufen also nacheinander, der zweite sieht den ersten.
"use strict";

const crypto = require("crypto");
const trash = require("./trash");
const cableLog = require("./lib/cable-log");
const cableNumbers = require("./lib/cable-numbers");
const rackPlan = require("./lib/rack-plan");
const { isDeadlock, DEADLOCK_TEXT } = require("./lib/deadlock");
const rackModel = require("./public/racks-model");
const P = require("./public/racks-patch");

class PatchError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Kennungen: nur ganze Zahlen im Bereich der INTEGER-Spalten (Review 3, K4: sonst 500 aus Postgres).
const MAX_ID = 2147483647;
const intOf = (v) => {
  const n = typeof v === "number" ? v : /^\d{1,10}$/.test(String(v ?? "").trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n > 0 && n <= MAX_ID ? n : null;
};

// Aufzählung von Anschlüssen für Meldungen und Verlauf: „Port 1, Port 2 … (24 Anschlüsse)“.
const portListText = (names) => (names.length > 6 ? `${names.slice(0, 5).join(", ")} … (${names.length} Anschlüsse)` : names.join(", "));

const CONN_FIELDS = ["port_a_id", "port_b_id", "vlan", "cable_type", "speed", "note", "trunk", "tagged_vlans", "purpose", "length_cm", "cable_color", "cable_no", "planned"];
const END_FIELDS = ["end_device_id", "end_name", "end_room"]; // Gerät außerhalb des Schranks statt port_b_id

// Angaben zu einem Gerät außerhalb des Schranks (racks-patch.js outsideEndFrom) gegen das Inventar des Kunden auflösen. Ein genannter
// Name gilt, wenn es das Inventargerät nicht mehr gibt (Rückgängig); ohne Namen ist es ein 404 – unbekannt und fremd gleich.
async function resolveOutsideEnd(db, customerId, end) {
  if (!end.end_device_id) return end;
  const { rows } = await db.query(`SELECT name FROM general_devices WHERE id = $1 AND customer_id = $2 FOR KEY SHARE`, [end.end_device_id, customerId]);
  if (!rows.length && !end.end_name) throw new PatchError(404, "Dieses Gerät gibt es im Inventar nicht (mehr).");
  return rows.length ? { ...end, end_name: (rows[0].name || end.end_name || "Gerät ohne Namen").slice(0, P.LIMITS.endName) } : { ...end, end_device_id: null };
}

// --- Rückgängig-Nachweis --------------------------------------------------------------------------------------------
const UNDO_KEY = crypto.randomBytes(32);
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const connState = (c) => crypto.createHash("sha256").update(JSON.stringify([...CONN_FIELDS, ...END_FIELDS].map((f) => (c[f] === undefined ? null : c[f])))).digest("base64url");
const sign = (data) => crypto.createHmac("sha256", UNDO_KEY).update(data).digest("base64url");
function undoToken(kind, conn, actor, session, more = {}) {
  if (!session) return undefined;
  const data = Buffer.from(JSON.stringify({ k: kind, c: conn.id, a: conn.port_a_id, b: conn.port_b_id, h: connState(conn), u: actor, s: session, ...more })).toString("base64url");
  return `${data}.${sign(data)}`;
}
function readUndoToken(token) {
  const [data, mac] = String(token || "").split(".");
  if (!data || !mac) return null;
  const want = Buffer.from(sign(data));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

module.exports = function registerRackPatchRoutes(app, deps) {
  const { pool, logAudit, currentUser } = deps;
  // Fehlen die Rechte-Helfer (Tests ohne server.js), gilt „kein Löschrecht“ – nie still erlaubt.
  const hasPermission = typeof deps.hasPermission === "function" ? deps.hasPermission : () => false;
  const requirePermission = typeof deps.requirePermission === "function"
    ? deps.requirePermission
    : (req, res, name) => {
      if (hasPermission(req, name)) return true;
      res.status(403).json({ error: "Dafür fehlt das Recht.", permission: name });
      return false;
    };
  // VLAN-Prüfung wie beim Verbinden per Dialog (Review 3, K1).
  const vlanFrom = typeof deps.vlanFrom === "function" ? deps.vlanFrom : (raw) => {
    const t = raw === "" || raw == null ? null : String(raw).trim();
    const v = t === null ? null : /^\d{1,4}$/.test(t) ? Number(t) : NaN;
    return v !== null && (!Number.isInteger(v) || v < 1 || v > 4094) ? { error: "VLAN muss eine Zahl zwischen 1 und 4094 sein" } : { value: v };
  };
  const parseVlanList = typeof deps.parseVlanList === "function" ? deps.parseVlanList : (v) => String(v || "").trim();

  // Alle Daten, die Weg, Patchliste, Dosenliste und „Reihe patchen" brauchen – ohne jedes Zugangsdaten-Feld.
  async function patchData(db, customerId) {
    // Als Funktionen: ein Client in einer offenen Transaktion (Gerät tauschen) führt nur eine Abfrage nach der anderen aus.
    const queries = [
      () => db.query(`SELECT id, name, height_u, depth_mm, room_id, room_row, room_pos, location_id FROM racks WHERE customer_id = $1 ORDER BY name, id`, [customerId]),
      () => db.query(
        `SELECT d.id, d.name, d.type, d.rack_id, d.library_model, d.position_u, d.height_u, d.mount_side, d.shelf_id, d.shelf_x_mm,
                d.width_mm, d.height_mm, d.depth_mm, d.port_count, d.sfp_port_count, d.power_port_count, d.poe, d.power_source,
                d.planned, d.plan_hold, d.plan_note, d.plan_done_at, d.plan_done_by,
                (SELECT g.id FROM general_devices g WHERE g.customer_id = r.customer_id AND g.linked_device_id = d.id::text ORDER BY g.id LIMIT 1) AS inventory_id
           FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY d.rack_id, d.position_u, d.id`,
        [customerId]
      ),
      () => db.query(
        `SELECT p.id, p.device_id, p.port_number, p.kind, p.label, p.mark, p.mark_note
           FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY p.device_id, p.port_number`,
        [customerId]
      ),
      () => db.query(
        `SELECT c.id, c.port_a_id, c.port_b_id, c.purpose, c.cable_type, c.cable_color, c.length_cm, c.vlan, c.trunk, c.tagged_vlans, c.speed, c.note,
                c.cable_no, c.planned, c.plan_hold, c.plan_done_at, c.plan_done_by,
                ${cableLog.END_COLUMNS("c")}
           FROM connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
           ${cableLog.END_JOIN("c")}
          WHERE r.customer_id = $1 ORDER BY c.id`,
        [customerId]
      ),
      () => db.query(
        `SELECT o.id, o.port_id, o.label, o.room, o.location_id, COALESCE(l.name, '') AS location_name, o.note, o.peer_port_id
           FROM patch_outlets o LEFT JOIN locations l ON l.id = o.location_id WHERE o.customer_id = $1 ORDER BY o.id`,
        [customerId]
      ),
      () => db.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name, id`, [customerId]),
      () => db.query(`SELECT cable_no_next, central_id FROM customers WHERE id = $1`, [customerId]),
    ];
    const answers = [];
    if (db === pool) answers.push(...(await Promise.all(queries.map((q) => q()))));
    else for (const q of queries) answers.push(await q());
    const [racks, devices, ports, connections, outlets, locations, counter] = answers;
    const byDevice = new Map(devices.rows.map((d) => [d.id, { ...d, ports: [] }]));
    for (const p of ports.rows) {
      const d = byDevice.get(p.device_id);
      if (d) d.ports.push({ id: p.id, port_number: p.port_number, kind: p.kind, label: p.label, ...(p.mark ? { mark: p.mark, mark_note: p.mark_note } : {}) });
    }
    return {
      racks: racks.rows, devices: [...byDevice.values()], connections: connections.rows, outlets: outlets.rows, locations: locations.rows,
      cable_no_next: counter.rows.length ? counter.rows[0].cable_no_next : null, central_id: counter.rows.length ? counter.rows[0].central_id : null,
    };
  }

  async function customerName(customerId) {
    const { rows } = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
    return rows[0] ? rows[0].name : null;
  }

  // Letzter SNMP-Stand der Switches: das Schrankgerät ist mit einem Inventargerät verknüpft, das ein Agent abfragt
  // (public/racks-portstatus.js).
  async function portStatus(customerId) {
    const { rows } = await pool.query(
      `SELECT d.id AS device_id, s.collected_at, s.ok, s.data -> 'interfaces' AS interfaces
         FROM devices d JOIN racks r ON r.id = d.rack_id
         JOIN general_devices g ON g.customer_id = r.customer_id AND g.linked_device_id = d.id::text
         JOIN rmm_snmp_targets t ON t.general_device_id = g.id AND t.enabled AND t.profile = 'switch'
         JOIN rmm_snmp_status s ON s.target_id = t.id
        WHERE r.customer_id = $1 AND (NOT s.ok OR jsonb_typeof(s.data -> 'interfaces') = 'array') ORDER BY d.rack_id, d.position_u, d.id`,
      [customerId]
    );
    return rows;
  }

  app.get("/api/customers/:id/patch", async (req, res) => {
    const customerId = intOf(req.params.id);
    if (!customerId || !(await customerName(customerId))) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const data = await patchData(pool, customerId);
    // Portzustände nur für Leute, die das RMM sehen dürfen.
    if (hasPermission(req, "rmm.view")) data.port_status = await portStatus(customerId);
    res.json(data);
  });

  // Ports dieses Kunden sperren und beschreiben (Gerät, Art, Patchfeld); Name wie am Gerät für Meldungen. Fremde Ports
  // werden weder gesperrt noch geliefert (Review 3, K3). `lock: false` nur beschreiben. Erst sperren, dann lesen: was während des
  // Wartens am Gerät geändert wurde (nur geplant, eingebaut), zählt schon.
  async function lockPorts(client, customerId, portIds, { lock = true } = {}) {
    const ids = [...new Set(portIds)].sort((a, b) => a - b);
    if (!ids.length) return new Map();
    const OWN = `FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE p.id = ANY($1::int[]) AND r.customer_id = $2 ORDER BY p.id`;
    if (lock) await client.query(`SELECT p.id ${OWN} FOR UPDATE OF p`, [ids, customerId]);
    const { rows } = await client.query(
      `SELECT p.id, p.kind, p.port_number, p.device_id, p.mark, p.mark_note, d.type, d.name AS device_name, d.library_model, d.planned, r.customer_id, r.id AS rack_id, r.name AS rack_name ${OWN}`,
      [ids, customerId]
    );
    const names = await cableLog.portNames(client, rows);
    const out = new Map();
    for (const r of rows) {
      const port = names.get(r.id);
      // text: für Meldungen; end: ein Ende des Kabels für den Verlauf (lib/cable-log.js).
      out.set(r.id, { ...r, text: `„${r.device_name}“, ${port}`, end: { device: r.device_name, port, rack: r.rack_name } });
    }
    return out;
  }

  // Reservierungen, die ein Rückgängig-Schritt wieder einträgt: höchstens die beiden Enden des Kabels.
  const marksFrom = (raw) => (Array.isArray(raw) ? raw : []).slice(0, 2)
    .map((m) => ({ id: intOf(m && m.port_id), note: String((m && m.note) || "").slice(0, P.LIMITS.markNote) })).filter((m) => m.id);

  // Ein Steck-Schritt aus dem Rumpf. Rückgabe normalisierte Form oder wirft PatchError(400).
  function normalizeOp(raw, i) {
    const o = raw || {};
    const at = `Schritt ${i + 1}: `;
    if (o.op === "connect") {
      const a = intOf(o.port_a_id);
      // Statt eines zweiten Anschlusses: `end` = Gerät, das in keinem Schrank hängt.
      const end = o.end ? P.outsideEndFrom(o.end) : null;
      const b = end ? null : intOf(o.port_b_id);
      if (!a || (!b && !end)) throw new PatchError(400, `${at}Ungültige Ports.`);
      if (end && end.error) throw new PatchError(400, at + end.error);
      const defaults = P.cableDefaultsFrom(o);
      if (defaults.error) throw new PatchError(400, at + defaults.error);
      const vlanRes = vlanFrom(o.vlan);
      if (vlanRes.error) throw new PatchError(400, `${at}${vlanRes.error}.`);
      const no = P.cableNoFrom(o.cable_no);
      if (no.error) throw new PatchError(400, at + no.error);
      const text = (v, max) => String(v || "").trim().slice(0, max);
      return {
        op: "connect", a, b, end, raw: o, vlan: vlanRes.value, ...defaults, no: no.value, planned: o.planned === true,
        speed: text(o.speed, 100), note: text(o.note, 2000), trunk: !!o.trunk, tagged_vlans: o.trunk ? parseVlanList(o.tagged_vlans).slice(0, 500) : "",
        // Anschlüsse, deren Reservierung die Oberfläche schon genannt hat („Kabel stecken“ am reservierten Anschluss): nicht noch einmal fragen.
        reserved: (Array.isArray(o.reserved) ? o.reserved : []).slice(0, 2).map(intOf).filter(Boolean),
        token: typeof o.undo_token === "string" && o.undo_token ? o.undo_token : null,
      };
    }
    if (o.op === "disconnect") {
      const id = intOf(o.id);
      if (!id) throw new PatchError(400, `${at}Ungültige Verbindung.`);
      return { op: "disconnect", id, token: typeof o.undo_token === "string" && o.undo_token ? o.undo_token : null, marks: marksFrom(o.marks) };
    }
    if (o.op === "move") {
      const id = intOf(o.id);
      const from = intOf(o.from_port_id);
      const to = intOf(o.to_port_id);
      if (!id || !from || !to) throw new PatchError(400, `${at}Umstecken braucht Verbindung, alten und neuen Port.`);
      return { op: "move", id, from, to, token: typeof o.undo_token === "string" && o.undo_token ? o.undo_token : null, marks: marksFrom(o.marks) };
    }
    throw new PatchError(400, `${at}Unbekannter Schritt.`);
  }

  // Ein eben getrenntes Kabel zurückholen: das Original aus dem Papierkorb, wenn der Nachweis dieses Trennens gilt und der Eintrag noch
  // genau dieses Kabel zwischen diesen Anschlüssen ist. Holt es gerade jemand anders zurück (SKIP LOCKED), wird neu gesteckt. Rückgabe
  // { connection, notes } – notes: was dabei nicht wie vorher ist (die Nummer hat inzwischen ein anderes Kabel) – oder null.
  async function takeBack(client, customerId, o, actor, session) {
    const t = o.token ? readUndoToken(o.token) : null;
    if (!t || t.k !== "cut" || t.u !== actor || !session || t.s !== session || t.a !== o.a || t.b !== o.b) return null;
    const { rows: bin } = await client.query(
      `SELECT record_id FROM record_trash WHERE id = $1 AND customer_id = $2 AND table_name = 'connections' AND record_id = $3
          AND NOT EXISTS (SELECT 1 FROM connections WHERE id = $3) FOR UPDATE SKIP LOCKED`, [t.t, customerId, t.c]
    );
    if (!bin.length) return null;
    const { skipped } = await trash.restoreFromTrash(client, t.t);
    return { connection: (await client.query(`SELECT * FROM connections WHERE id = $1`, [t.c])).rows[0], notes: skipped };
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
    // Trennen/Umstecken eines bestehenden Kabels = Löschen (B1). Ausgenommen nur der Rückgängig-Schritt mit Nachweis;
    // ob der gilt, wird unten unter Sperre geprüft.
    if (ops.some((o) => o.op === "move" || (o.op === "disconnect" && !o.token)) && !requirePermission(req, res, "doku.delete")) return;
    const session = typeof body.session === "string" && SESSION_RE.test(body.session) ? body.session : "";
    const actor = currentUser(req);
    // Woher ein Stapel Kabel kommt („Anschlussliste.csv“, „Viele Kabel stecken“): steht im Verlauf jedes gesteckten Kabels.
    const label = String(body.label || "").trim().slice(0, 60);
    const client = await pool.connect();
    const audits = [];
    let results;
    let undo;
    try {
      await client.query("BEGIN");
      // Verbindungen der Schritte (Trennen/Umstecken) zuerst lesen, um ihre Ports mitzusperren – nur die dieses Kunden;
      // unbekannt und fremd sind gleich „nicht gefunden“ (K3).
      const connIds = [...new Set(ops.filter((o) => o.op !== "connect").map((o) => o.id))];
      const { rows: connRows } = connIds.length
        ? await client.query(
          `SELECT c.* FROM connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
            WHERE c.id = ANY($1::int[]) AND r.customer_id = $2`,
          [connIds, customerId]
        )
        : { rows: [] };
      if (connRows.length !== connIds.length) throw new PatchError(404, "Verbindung nicht gefunden (inzwischen getrennt?). Bitte neu laden.");
      const portIds = [];
      for (const o of ops) {
        if (o.op === "connect") portIds.push(o.a, o.b);
        if (o.op === "move") portIds.push(o.from, o.to);
      }
      for (const c of connRows) portIds.push(c.port_a_id, c.port_b_id);
      const ports = await lockPorts(client, customerId, portIds.filter(Boolean));
      for (const o of ops) if (o.end) o.end = await resolveOutsideEnd(client, customerId, o.end);
      // Verbindungen nach der Sperre frisch lesen (zwischen erstem Lesen und Sperre getrennt?).
      const { rows: fresh } = await client.query(
        `SELECT * FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[]) OR id = ANY($2::int[])`,
        [[...ports.keys()], connIds]
      );
      const conns = new Map(fresh.map((c) => [c.id, c]));
      // Geräte außerhalb des Schranks: das Ende ohne Anschluss, für Meldungen und Verlauf.
      const outside = await cableLog.outsideEnds(client, fresh);
      const busy = new Map();
      for (const c of fresh) {
        busy.set(c.port_a_id, c.id);
        if (c.port_b_id) busy.set(c.port_b_id, c.id);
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
        const to = o ? o.text : outside.has(cid) ? cableLog.endText(outside.get(cid)) : "";
        return `${ports.get(id).text} ist schon ${c && c.planned ? "verplant" : "belegt"}${to ? ` (→ ${to})` : ""}.`;
      };
      // Gerät außerhalb: passt an jeden Anschluss, belegt nur diesen einen.
      const farSide = (p) => ({ portId: null, deviceId: null, kind: p.kind, patch: false, customerId: p.customer_id, busy: "" });
      const textOf = (c, id) => (id ? ports.get(id).text : cableLog.endText(outside.get(c.id)));
      const info = (p) => ({
        portId: p.id, deviceId: p.device_id, kind: p.kind, patch: p.type === "patchpanel", customerId: p.customer_id, text: p.text, mark: p.mark, markNote: p.mark_note,
      });

      // 1. Prüfen (Schritt für Schritt auf dem gedachten Zustand), nichts schreiben.
      const problems = [];
      const warnings = [];
      ops.forEach((o, i) => {
        const at = ops.length > 1 ? `Schritt ${i + 1}: ` : "";
        if (o.op === "connect") {
          const pa = portOf(o.a);
          const pb = o.b ? portOf(o.b) : null;
          const end = (p) => ({ ...info(p), busy: busyText(p.id), ...(p.mark === "reserviert" && o.reserved.includes(p.id) ? { mark: "" } : {}) });
          const res = P.checkConnect(end(pa), pb ? end(pb) : farSide(pa));
          const extras = rackModel.connectionExtrasFrom(o.raw, {}, [pa.kind, (pb || pa).kind]);
          // Sagt die Prüfung schon, was nicht geht (z. B. Strom an Daten), nicht noch einmal mit anderen Worten (Live-Prüfung 2026-12-21).
          if (extras.error) { if (!res.errors.length) res.errors.push(extras.error); }
          else Object.assign(o, extras);
          res.errors.forEach((t) => problems.push(at + t));
          res.warnings.forEach((t) => warnings.push(at + t));
          if (!res.errors.length) {
            busy.set(o.a, -1 - i);
            if (o.b) busy.set(o.b, -1 - i);
          }
        } else {
          const c = conns.get(o.id);
          if (!c) throw new PatchError(404, "Verbindung nicht gefunden (inzwischen getrennt?). Bitte neu laden.");
          // Zwischen erstem Lesen und Sperre umgesteckt: der neue Port ist nicht gesperrt (K5).
          if (!ports.has(c.port_a_id) || (c.port_b_id && !ports.has(c.port_b_id))) {
            throw new PatchError(409, "Die Verbindung wurde gerade umgesteckt. Bitte neu laden.");
          }
          if (busy.get(c.port_a_id) !== c.id) {
            problems.push(`${at}Die Verbindung kommt in mehreren Schritten vor oder ist schon getrennt. Bitte neu laden.`);
            return;
          }
          portOf(c.port_a_id);
          if (c.port_b_id) portOf(c.port_b_id);
          // Rückgängig (W3): nur mit gültigem Nachweis aus dieser Sitzung und nur, solange die Verbindung unverändert ist.
          if (o.token) {
            const t = readUndoToken(o.token);
            const kind = o.op === "disconnect" ? "created" : "moved";
            if (!t || t.k !== kind || t.c !== c.id || t.u !== actor || !session || t.s !== session || (kind === "created" && c.created_by !== actor)) {
              problems.push(`${at}Rückgängig geht hier nicht mehr (andere Sitzung oder anderer Benutzer). Bitte neu laden.`);
              return;
            }
            if (t.a !== c.port_a_id || t.b !== c.port_b_id || t.h !== connState(c)) {
              problems.push(`${at}Die Verbindung ${textOf(c, c.port_a_id)} ↔ ${textOf(c, c.port_b_id)} wurde inzwischen geändert (umgesteckt oder bearbeitet, siehe Verlauf). Rückgängig würde diese Änderung überschreiben und ist deshalb gesperrt.`);
              return;
            }
            o.undoOk = true;
          }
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
          const pt = portOf(o.to);
          // Ein Rückgängig darf zurück an ein Gerät, das inzwischen nur noch geplant ist: das Kabel gilt dann wie dessen übrige als geplant.
          if (pt.planned && !c.planned && !o.undoOk) {
            problems.push(`${at}„${pt.device_name}“ ist nur geplant, ein gestecktes Kabel lässt sich dorthin nicht umstecken. Bitte das Gerät erst als eingebaut abhaken.`);
            return;
          }
          // Das stehende Ende steckt schon: seine Markierung zählt hier nicht.
          const res = P.checkConnect({ ...(keep ? info(portOf(keep)) : farSide(portOf(o.from))), busy: "", mark: "" }, { ...info(pt), busy: busyText(o.to) });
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
      // Name mit Anschluss, Detail mit Schrank: so sagt der Verlauf hinterher, was wo gesteckt war.
      // `far` = Kabel ohne zweiten Anschluss: das Gerät außerhalb.
      const endOf = (id, far) => (id ? ports.get(id).end : far);
      const pairName = (a, b, far) => cableLog.cableName(endOf(a), endOf(b, far));
      const detail = (a, b, more, far) => cableLog.cableDetail(endOf(a), endOf(b, far), more);
      // Ein Kabel an einem reservierten Anschluss löst die Reservierung ein. Rückgabe { text, marks }: Zusatz für den Verlauf und
      // was ein Rückgängig wieder einträgt.
      const redeem = async (...ids) => {
        const hit = ids.filter(Boolean).map((id) => ports.get(id)).filter((p) => p.mark === "reserviert");
        if (!hit.length) return { text: "", marks: undefined };
        await client.query(`UPDATE ports SET mark = '', mark_note = '' WHERE id = ANY($1::int[])`, [hit.map((p) => p.id)]);
        const marks = hit.map((p) => ({ port_id: p.id, note: p.mark_note }));
        for (const p of hit) Object.assign(p, { mark: "", mark_note: "" });
        const notes = marks.map((m) => m.note).filter(Boolean);
        return { text: `Reservierung eingelöst${notes.length ? ` (${notes.join(", ")})` : ""}`, marks };
      };
      // Rückgängig: die Reservierung kommt zurück, wenn der Anschluss wieder frei und nicht inzwischen anders markiert ist.
      const reserveAgain = async (o, ends) => {
        for (const m of o.undoOk ? o.marks : []) {
          if (ends.includes(m.id)) await client.query(`UPDATE ports SET mark = 'reserviert', mark_note = $2 WHERE id = $1 AND mark = ''`, [m.id, m.note]);
        }
      };
      const numbers = cableNumbers.numbering(client, customerId, (text) => new PatchError(409, text));
      for (const o of ops) {
        if (o.op === "connect") {
          const e = o.end || { end_device_id: null, end_name: "", end_room: "" };
          const far = o.end ? cableLog.outsideEnd(e) : null;
          const kept = await redeem(o.a, o.b);
          const back = await takeBack(client, customerId, o, actor, session);
          const conn = back ? back.connection : (await client.query(
            `INSERT INTO connections (port_a_id, port_b_id, vlan, cable_type, speed, note, created_by, trunk, tagged_vlans, purpose, length_cm, cable_color,
                                      end_device_id, end_name, end_room, cable_no, planned)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17 OR ${rackPlan.AT_PLANNED("$1", "$2")}) RETURNING *`,
            [o.a, o.b, o.vlan, o.cable_type, o.speed, o.note, actor, o.trunk, o.tagged_vlans, o.purpose, o.length_cm, o.cable_color, e.end_device_id, e.end_name, e.end_room,
              await numbers.take(o.no, { soft: !!o.token }), o.planned]
          )).rows[0];
          results.push({ op: "connect", connection: conn, ...(back && back.notes.length ? { notes: back.notes } : {}) });
          undo.unshift({ op: "disconnect", id: conn.id, undo_token: undoToken("created", conn, actor, session), marks: kept.marks });
          audits.push({ entityName: pairName(o.a, o.b, far), action: conn.planned ? "planned" : "created", detail: detail(o.a, o.b, [cableLog.numberText(conn), label, kept.text].filter(Boolean).join(" · "), far) });
        } else if (o.op === "disconnect") {
          const c = conns.get(o.id);
          const far = outside.get(c.id);
          // Ein zurückgenommenes Stecken gibt seine Nummer wieder her: das nächste Kabel bekommt sie, das im Papierkorb hat keine mehr.
          if (o.undoOk && (await numbers.giveBack(c.cable_no))) await client.query(`UPDATE connections SET cable_no = '' WHERE id = $1`, [c.id]);
          // Immer Papierkorb – auch beim Rückgängig (nie endgültig, B1).
          const bin = await trash.moveToTrash(client, {
            table: "connections", id: c.id, customerId, actor, displayName: pairName(c.port_a_id, c.port_b_id, far),
          });
          // Zwischen Lesen und Löschen hat es jemand im Verbindungsdialog getrennt.
          if (!bin) throw new PatchError(404, "Verbindung nicht gefunden (inzwischen getrennt?). Bitte neu laden.");
          const fresh = !!o.undoOk;
          await reserveAgain(o, [c.port_a_id, c.port_b_id]);
          results.push({ op: "disconnect", id: c.id });
          const back = { op: "connect", undo_token: undoToken("cut", c, actor, session, { t: bin.trashId }) };
          for (const f of CONN_FIELDS) back[f] = c[f];
          if (!c.port_b_id) back.end = { device_id: c.end_device_id, name: c.end_name, room: c.end_room };
          undo.unshift(back);
          audits.push({ entityName: pairName(c.port_a_id, c.port_b_id, far), action: "deleted", detail: detail(c.port_a_id, c.port_b_id, [cableLog.numberText(c), c.planned ? "war nur geplant" : "", fresh ? "Rückgängig gemacht" : ""].filter(Boolean).join(" · "), far) });
        } else {
          const c = o.conn;
          const col = c.port_a_id === o.from ? "port_a_id" : "port_b_id";
          await client.query(`UPDATE connections SET ${col} = $1 WHERE id = $2`, [o.to, c.id]);
          await rackPlan.followDevices(client, [c.id]);
          const { rows } = await client.query(`SELECT * FROM connections WHERE id = $1`, [c.id]);
          results.push({ op: "move", connection: rows[0] });
          await reserveAgain(o, [o.from]);
          const kept = await redeem(o.to);
          undo.unshift({ op: "move", id: c.id, from_port_id: o.to, to_port_id: o.from, undo_token: undoToken("moved", rows[0], actor, session), marks: kept.marks });
          const far = outside.get(c.id);
          // Ein Gerät außerhalb steht immer hinten, sein Anschluss im Schrank vorn.
          const [x, y] = o.keep ? [o.keep, o.to] : [o.to, null];
          audits.push({ entityName: pairName(x, y, far), action: "updated", detail: detail(x, y, [`Umgesteckt: ${cableLog.endText(ports.get(o.from).end)} → ${cableLog.endText(ports.get(o.to).end)}`, kept.text].filter(Boolean).join(" · "), far) });
        }
      }
      await numbers.save();
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof PatchError) return res.status(err.status).json({ error: err.message, ...err.extra });
      if (isDeadlock(err)) return res.status(409).json({ error: DEADLOCK_TEXT });
      throw err;
    } finally {
      client.release();
    }
    for (const a of audits) {
      await logAudit(pool, { customerId, customerName: name, entityType: "connection", entityName: a.entityName, action: a.action, detail: a.detail, actor });
    }
    res.json({ results, undo });
  });

  // --- Anschlüsse markieren ----------------------------------------------------------------------------------------
  //
  // PUT /api/devices/:id/port-marks  { port_ids: [id], mark: 'reserviert' | 'defekt' | '', note }
  // Setzt oder löst die Markierung mehrerer Anschlüsse eines Geräts in einem Schritt (ein Eintrag im Verlauf). Reservieren
  // geht nur an freien Anschlüssen; defekt kann auch einer sein, in dem noch ein Kabel steckt.
  app.put("/api/devices/:id/port-marks", async (req, res) => {
    const deviceId = intOf(req.params.id);
    const { rows: found } = deviceId
      ? await pool.query(
        `SELECT d.id, d.name, r.name AS rack_name, r.customer_id, c.name AS customer_name
           FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id WHERE d.id = $1`,
        [deviceId]
      )
      : { rows: [] };
    if (!found.length) return res.status(404).json({ error: "Gerät nicht gefunden" });
    const device = found[0];
    const fields = P.markFieldsFrom(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const ids = [...new Set((Array.isArray(req.body.port_ids) ? req.body.port_ids : []).map(intOf))];
    if (!ids.length) return res.status(400).json({ error: "Bitte mindestens einen Anschluss wählen." });
    if (ids.some((id) => !id) || ids.length > P.LIMITS.markPorts) return res.status(400).json({ error: "Ungültige Anschlüsse." });
    let changed = [];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ports = await lockPorts(client, device.customer_id, ids);
      if (ids.some((id) => !ports.has(id) || ports.get(id).device_id !== deviceId)) throw new PatchError(404, "Anschluss nicht gefunden. Bitte neu laden.");
      const list = [...ports.values()].sort((a, b) => a.port_number - b.port_number);
      if (fields.mark === "reserviert") {
        const { rows } = await client.query(
          `SELECT p.id FROM ports p WHERE p.id = ANY($1::int[]) AND EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = p.id OR c.port_b_id = p.id)`, [ids]
        );
        const busy = list.filter((p) => rows.some((r) => r.id === p.id)).map((p) => p.end.port);
        if (busy.length) throw new PatchError(409, `Reservieren lässt sich nur ein freier Anschluss. Belegt: ${portListText(busy)}.`);
      }
      changed = list.filter((p) => p.mark !== fields.mark || p.mark_note !== fields.note);
      if (changed.length) await client.query(`UPDATE ports SET mark = $2, mark_note = $3 WHERE id = ANY($1::int[])`, [changed.map((p) => p.id), fields.mark, fields.note]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof PatchError) return res.status(err.status).json({ error: err.message });
      if (isDeadlock(err)) return res.status(409).json({ error: DEADLOCK_TEXT });
      throw err;
    } finally {
      client.release();
    }
    if (changed.length) {
      const names = portListText(changed.map((p) => p.end.port));
      const what = fields.mark ? `${names} ${fields.mark}${fields.note ? `: ${fields.note}` : ""}` : `Markierung aufgehoben: ${names}`;
      await logAudit(pool, {
        customerId: device.customer_id, customerName: device.customer_name, entityType: "device", entityName: device.name, action: "updated",
        detail: cableLog.inRack(device.rack_name, what), actor: currentUser(req),
      });
    }
    res.json({ port_ids: ids, mark: fields.mark, mark_note: fields.note, changed: changed.length });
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
    const mayDelete = hasPermission(req, "doku.delete");
    const client = await pool.connect();
    const changedByDevice = new Map();
    const removed = [];
    let changed = 0;
    try {
      await client.query("BEGIN");
      const ports = await lockPorts(client, customerId, [...touched]);
      const itemPorts = new Set([...norm.map((n) => n.port), ...norm.filter((n) => n.peer).map((n) => n.peer)]);
      for (const id of touched) {
        const p = ports.get(id);
        if (!p) throw new PatchError(404, "Port nicht gefunden");
        if (p.type !== "patchpanel") throw new PatchError(400, `${p.text}: Dosen und Strecken gibt es nur an Patchfeld-Ports.`);
        // Strom-Ports eines Patchfelds tragen weder Dose noch Strecke (Review 3, K7; die Oberfläche filtert sie auch).
        if (itemPorts.has(id) && p.kind === "power") throw new PatchError(400, `${p.text}: Dosen und Strecken gibt es nur an Daten-Ports.`);
      }
      const locIds = [...new Set(norm.filter((n) => n.location_id).map((n) => n.location_id))];
      if (locIds.length) {
        const { rows } = await client.query(`SELECT id FROM locations WHERE id = ANY($1::int[]) AND customer_id = $2`, [locIds, customerId]);
        if (rows.length !== locIds.length) throw new PatchError(400, "Standort nicht gefunden.");
      }
      // Was bisher an den Ports hing (auch das Gegenende einer alten Strecke).
      const { rows: old } = await client.query(
        `SELECT * FROM patch_outlets WHERE customer_id = $2 AND (port_id = ANY($1::int[]) OR peer_port_id = ANY($1::int[])) ORDER BY id FOR UPDATE`,
        [[...touched], customerId]
      );
      const oldByPort = new Map(old.map((o) => [o.port_id, o]));
      // Gegenenden alter Strecken an nicht genannten Ports nur beschreiben (für Meldungen), nicht sperren.
      const farIds = old.filter((o) => !ports.has(o.port_id)).map((o) => o.port_id);
      const far = farIds.length ? await lockPorts(client, customerId, farIds, { lock: false }) : new Map();
      const portText = (id) => (ports.get(id) || far.get(id) || { text: "anderes Patchfeld" }).text;

      // Plan: was bleibt (gleich), was nur Text ändert (doku.write), was entfernt wird (doku.delete, Papierkorb).
      // Eine Strecke wird nur als Ganzes entfernt; ihr Eintrag im Papierkorb trägt beide Zeilen (trash.js).
      const removals = new Map(); // id der Hauptzeile → { row, text, implicit }
      const removedIds = new Set();
      const removeAt = (portId, implicit) => {
        const row = oldByPort.get(portId);
        if (!row || removedIds.has(row.id)) return;
        removedIds.add(row.id);
        const partner = row.peer_port_id ? oldByPort.get(row.peer_port_id) : null;
        if (partner && partner.peer_port_id === row.port_id) removedIds.add(partner.id);
        const text = row.peer_port_id ? `Strecke ${portText(row.port_id)} ↔ ${portText(row.peer_port_id)}` : `Dose ${row.label} an ${portText(row.port_id)}`;
        removals.set(row.id, { row, text, implicit });
      };
      const updates = [];
      const inserts = [];
      for (const id of clear) removeAt(id, false);
      for (const n of norm) {
        if (n.peer) {
          const rp = oldByPort.get(n.port);
          const rq = oldByPort.get(n.peer);
          // Gleiche Strecke schon da: nichts tun (doppelt gesendet = keine Änderung, K6).
          if (rp && rq && rp.peer_port_id === n.peer && rq.peer_port_id === n.port) continue;
          removeAt(n.port, true);
          removeAt(n.peer, true);
          inserts.push(n);
          continue;
        }
        const row = oldByPort.get(n.port);
        if (row && !row.peer_port_id) {
          const same = row.label === n.label && row.room === n.room && (row.location_id || null) === (n.location_id || null) && row.note === n.note;
          if (!same) updates.push({ id: row.id, ...n });
          continue;
        }
        if (row) removeAt(n.port, true);
        inserts.push(n);
      }
      if (removals.size && !mayDelete) {
        throw new PatchError(403, "Dafür fehlt das Recht.", { needPermission: "doku.delete" });
      }
      // Was nicht ausdrücklich abgenommen wird, aber beim Ersetzen wegfällt (auch am Gegen-Port): erst nachfragen (K6).
      const implicit = [...removals.values()].filter((r) => r.implicit).map((r) => r.text);
      if (implicit.length && !b.confirm) {
        throw new PatchError(409, implicit.length === 1 ? `Wird ersetzt: ${implicit[0]}.` : `${implicit.length} Einträge werden ersetzt: ${implicit.slice(0, 3).join(", ")}${implicit.length > 3 ? " …" : ""}.`, {
          needs_confirm: true, warnings: implicit.map((t) => `Wird ersetzt (Papierkorb): ${t}`),
        });
      }
      const note = (portId, text) => {
        const p = ports.get(portId);
        if (!p) return;
        if (!changedByDevice.has(p.device_id)) changedByDevice.set(p.device_id, { name: p.device_name, rack: p.rack_name, list: [] });
        changedByDevice.get(p.device_id).list.push(text);
      };
      // Entfernen = Papierkorb (W1), mit dem vollständigen Vorher-Stand im Eintrag.
      for (const { row, text } of removals.values()) {
        await trash.moveToTrash(client, { table: "patch_outlets", id: row.id, customerId, actor, displayName: text });
        const at = ports.get(row.port_id) || far.get(row.port_id);
        removed.push({ text, rack: at && at.rack_name });
      }
      for (const u of updates) {
        await client.query(
          `UPDATE patch_outlets SET label = $2, room = $3, location_id = $4, note = $5 WHERE id = $1`,
          [u.id, u.label, u.room, u.location_id, u.note]
        );
        note(u.port, `Dose ${u.label}`);
      }
      for (const n of inserts) {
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
      changed = updates.length + inserts.length;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof PatchError) {
        if (err.extra.needPermission) return requirePermission(req, res, err.extra.needPermission);
        return res.status(err.status).json({ error: err.message, ...err.extra });
      }
      if (isDeadlock(err)) return res.status(409).json({ error: DEADLOCK_TEXT });
      throw err;
    } finally {
      client.release();
    }
    for (const { name: deviceName, rack, list } of changedByDevice.values()) {
      await logAudit(pool, {
        customerId, customerName: name, entityType: "device", entityName: deviceName, action: "updated",
        detail: cableLog.inRack(rack, `Gebäudeverkabelung: ${list.length > 4 ? `${list.slice(0, 4).join(", ")} … (${list.length} Ports)` : list.join(", ")}`), actor,
      });
    }
    for (const { text, rack } of removed) {
      await logAudit(pool, {
        customerId, customerName: name, entityType: "device", entityName: text, action: "deleted",
        detail: cableLog.inRack(rack, "Gebäudeverkabelung abgenommen (liegt im Papierkorb)"), actor,
      });
    }
    res.json({ ok: true, changed, removed: removed.length });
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

  return { patchData, resolveOutsideEnd };
};

// Nur für Tests ohne Datenbank (Rückgängig-Nachweis, Kennungen).
module.exports._test = { undoToken, readUndoToken, connState, intOf };
