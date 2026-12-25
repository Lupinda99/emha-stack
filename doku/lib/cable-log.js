"use strict";
// Wie ein Kabel im Verlauf heißt (2026-12-23): „B Port 7 ↔ Aruba 1960 PoE Port 21“, dazu der Schrank.
//
// Bis dahin stand im Verlauf nur „B ↔ Aruba 1960 PoE“ – bei 24 Anschlüssen je Patchfeld ließ sich hinterher nicht sagen, was
// gesteckt oder getrennt wurde. Name und Ort stehen als Text im Eintrag, weil es das Kabel (und vielleicht den Schrank) später
// nicht mehr gibt. Die Bezeichnung der Anschlüsse ist dieselbe wie am Gerät (racks-model.js portDisplay: „Port 7“, „SFP 1“, „LAN 1“).
const rackModel = require("../public/racks-model.js");

// Namen von Anschlüssen: Map id → „Port 7“. rows: { id, kind, port_number, device_id, library_model }, auch aus lockPorts
// (rack-patch-routes.js). SFP, Strom und Sonderanschlüsse zählen je Art ab 1: dafür braucht es alle Anschlüsse des Geräts.
async function portNames(db, rows) {
  const deviceIds = [...new Set(rows.map((r) => r.device_id))];
  if (!deviceIds.length) return new Map();
  const { rows: siblings } = await db.query(`SELECT id, device_id, port_number, kind FROM ports WHERE device_id = ANY($1::int[])`, [deviceIds]);
  return new Map(rows.map((r) => {
    const device = { library_model: r.library_model, ports: siblings.filter((s) => s.device_id === r.device_id) };
    return [r.id, rackModel.portDisplay(r, device)];
  }));
}

// Ports beschreiben: Map port_id → { device, port, rack }. db = Pool oder Client einer offenen Transaktion.
async function describePorts(db, portIds) {
  const ids = [...new Set((portIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT p.id, p.kind, p.port_number, p.device_id, d.name AS device_name, d.library_model, r.name AS rack_name
       FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
      WHERE p.id = ANY($1::int[])`,
    [ids]
  );
  const names = await portNames(db, rows);
  return new Map(rows.map((r) => [r.id, { device: r.device_name, port: names.get(r.id), rack: r.rack_name }]));
}

// Kabel zu einem Gerät, das in keinem Schrank hängt (connections.port_b_id leer, Migration 202612241500): Name und Raum statt Anschluss.
// SQL-Bausteine für das ferne Ende – ein Inventargerät heißt, wie es heute heißt. `c` = Alias von connections.
const END_JOIN = (c) => `LEFT JOIN general_devices eg ON eg.id = ${c}.end_device_id`;
const END_COLUMNS = (c) => `${c}.end_device_id, COALESCE(NULLIF(eg.name, ''), ${c}.end_name) AS end_name, ${c}.end_room`;
const outsideEnd = (conn) => ({ device: conn.end_name, port: conn.end_room ? `(${conn.end_room})` : "", rack: "" });

// Ferne Enden solcher Kabel: Map connection_id → { device, port, rack }.
async function outsideEnds(db, conns) {
  const list = conns.filter((c) => !c.port_b_id);
  const ids = [...new Set(list.map((c) => c.end_device_id).filter(Boolean))];
  const { rows } = ids.length ? await db.query(`SELECT id, name FROM general_devices WHERE id = ANY($1::int[]) AND name <> ''`, [ids]) : { rows: [] };
  const names = new Map(rows.map((g) => [g.id, g.name]));
  return new Map(list.map((c) => [c.id, outsideEnd({ ...c, end_name: names.get(c.end_device_id) || c.end_name })]));
}

// Beide Enden eines Kabels (Zeile aus connections): [a, b].
async function describeCable(db, conn) {
  const [ports, outside] = [await describePorts(db, [conn.port_a_id, conn.port_b_id]), await outsideEnds(db, [conn])];
  return [ports.get(conn.port_a_id), outside.get(conn.id) || ports.get(conn.port_b_id)];
}

// Ein Ende: „B Port 7“; leer, wenn es den Port inzwischen nicht mehr gibt.
const endText = (e) => (e ? [e.device, e.port].filter(Boolean).join(" ") : "");
// „B Port 7 ↔ Aruba 1960 PoE Port 21“
const cableName = (a, b) => `${endText(a)} ↔ ${endText(b)}`;
// „Schrank Verteiler 1“ bzw. „Schränke Verteiler 1 und Verteiler 2“
function cablePlace(a, b) {
  const racks = [...new Set([a && a.rack, b && b.rack].filter(Boolean))];
  if (racks.length > 1) return `Schränke ${racks.join(" und ")}`;
  return racks.length ? `Schrank ${racks[0]}` : "";
}
const cableDetail = (a, b, more) => [more, cablePlace(a, b)].filter(Boolean).join(" · ");
// „Nr. 107“ – die Nummer auf dem Etikett; leer, wenn das Kabel keine hat.
const numberText = (conn) => (conn && conn.cable_no ? `Nr. ${conn.cable_no}` : "");
// Einzelheiten zu einem Gerät im Schrank, mit dem Schrank am Ende – derselbe Wortlaut wie beim Kabel. Daran findet „Änderungen in
// diesem Schrank“ (Suche im Verlauf) die Einträge.
const inRack = (rackName, more) => [more, rackName ? `Schrank ${rackName}` : ""].filter(Boolean).join(" · ");

module.exports = { portNames, describePorts, END_JOIN, END_COLUMNS, outsideEnd, outsideEnds, describeCable, endText, cableName, cablePlace, cableDetail, numberText, inRack };
