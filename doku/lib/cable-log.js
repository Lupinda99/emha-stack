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
// Einzelheiten zu einem Gerät im Schrank, mit dem Schrank am Ende – derselbe Wortlaut wie beim Kabel. Daran findet „Änderungen in
// diesem Schrank“ (Suche im Verlauf) die Einträge.
const inRack = (rackName, more) => [more, rackName ? `Schrank ${rackName}` : ""].filter(Boolean).join(" · ");

module.exports = { portNames, describePorts, endText, cableName, cablePlace, cableDetail, inRack };
