"use strict";
// Geplantes im Schrank (2026-12-25): Geräte und Kabel, die schon eingetragen, aber noch nicht eingebaut bzw. gesteckt sind
// (devices.planned, connections.planned). Sie belegen Platz und Anschluss, zählen sonst aber nirgends als vorhanden.
//
//   - Ein Kabel an einem geplanten Gerät ist selbst nur geplant; ein Gerät auf einem geplanten Fachboden auch.
//   - Abhaken heißt „steht bzw. steckt jetzt wirklich so da“: ein abgehaktes Kabel macht die Geräte an seinen Enden mit eingebaut, ein
//     abgehaktes Gerät seinen Fachboden. Haken weg = wieder nur geplant, beim Gerät mit allem, was daran steckt.
//   - Was nur deshalb geplant ist, weil sein Gerät bzw. Boden es ist, trägt plan_hold: es war schon eingebaut bzw. gesteckt und ist es wieder,
//     sobald das Gerät steht – samt altem Haken. So kostet ein versehentlich weggenommener Haken nichts.
//
// Sperren in der Reihenfolge aller Schrank-Routen: Geräte (nach Kennung), dann Anschlüsse. lockDevices gehört deshalb vor jede Sperre von
// Anschlüssen, wenn danach markDone oder markPlanned kommt.
const cableLog = require("./cable-log");

const PLAN_COLUMNS = "planned, plan_done_at, plan_done_by";
const DEVICE_ROW = `id, name, rack_id, plan_note, ${PLAN_COLUMNS}`;

// SQL-Bedingung: eines der beiden Enden sitzt an einem geplanten Gerät.
const AT_PLANNED = (a, b) => `EXISTS (SELECT 1 FROM ports pp JOIN devices pd ON pd.id = pp.device_id WHERE pp.id IN (${a}, ${b}) AND pd.planned)`;
const PORTS_OF = "(SELECT id FROM ports WHERE device_id = ANY($1::int[]))";

// Geräte samt ihren Fachböden und allem, was auf ihnen steht, dazu die Geräte an den Enden der Kabel.
const lockDevices = (client, { deviceIds = [], cableIds = [] }) => client.query(
  `WITH near AS (
     SELECT unnest($1::int[]) AS id
     UNION SELECT p.device_id FROM connections c JOIN ports p ON p.id IN (c.port_a_id, c.port_b_id) WHERE c.id = ANY($2::int[]))
   SELECT id FROM devices
    WHERE id IN (SELECT id FROM near) OR shelf_id IN (SELECT id FROM near)
       OR id IN (SELECT d.shelf_id FROM devices d JOIN near n ON n.id = d.id)
    ORDER BY id FOR NO KEY UPDATE`,
  [deviceIds, cableIds]
);

const lockPorts = (client, deviceIds, cableIds) => client.query(
  `SELECT id FROM ports WHERE device_id = ANY($1::int[]) OR id IN (SELECT port_a_id FROM connections WHERE id = ANY($2::int[]) UNION SELECT port_b_id FROM connections WHERE id = ANY($2::int[]))
    ORDER BY id FOR UPDATE`,
  [deviceIds, cableIds]
);

// Kabel nach ihren Geräten richten (zurückgeholt, umgesteckt): an einem geplanten Gerät gelten sie als geplant, danach wieder als gesteckt.
async function followDevices(client, connIds) {
  await client.query(`UPDATE connections SET planned = true, plan_hold = true WHERE id = ANY($1::int[]) AND NOT planned AND ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
  await client.query(`UPDATE connections SET planned = false, plan_hold = false WHERE id = ANY($1::int[]) AND plan_hold AND NOT ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
}

// Alles, was an diesen Geräten steckt, gilt nur noch als geplant bzw. steckt wieder.
const holdCables = async (client, ids) => (await client.query(
  `UPDATE connections SET planned = true, plan_hold = true WHERE NOT planned AND (port_a_id IN ${PORTS_OF} OR port_b_id IN ${PORTS_OF}) RETURNING *`, [ids]
)).rows;
const releaseCables = async (client, ids) => (await client.query(
  `UPDATE connections SET planned = false, plan_hold = false
    WHERE plan_hold AND (port_a_id IN ${PORTS_OF} OR port_b_id IN ${PORTS_OF}) AND NOT ${AT_PLANNED("port_a_id", "port_b_id")} RETURNING *`, [ids]
)).rows;

// Geräte nach ihrem Fachboden richten (umgestellt, zurückgeholt), samt ihren Kabeln.
async function followShelf(client, deviceIds) {
  const onPlanned = `EXISTS (SELECT 1 FROM devices s WHERE s.id = d.shelf_id AND s.planned)`;
  const held = (await client.query(`UPDATE devices d SET planned = true, plan_hold = true WHERE d.id = ANY($1::int[]) AND NOT d.planned AND ${onPlanned} RETURNING ${DEVICE_ROW}`, [deviceIds])).rows;
  const free = (await client.query(`UPDATE devices d SET planned = false, plan_hold = false WHERE d.id = ANY($1::int[]) AND d.plan_hold AND NOT ${onPlanned} RETURNING ${DEVICE_ROW}`, [deviceIds])).rows;
  const all = [...held, ...free];
  if (all.length) {
    await lockPorts(client, all.map((d) => d.id), []);
    await holdCables(client, held.map((d) => d.id));
    await releaseCables(client, free.map((d) => d.id));
  }
  return all;
}

// Als eingebaut bzw. gesteckt eintragen. Rückgabe { devices, cables } = die Zeilen, die sich geändert haben.
async function markDone(client, { deviceIds = [], cableIds = [], actor }) {
  await lockDevices(client, { deviceIds, cableIds });
  const { rows: devices } = await client.query(
    `WITH direct AS (
       SELECT unnest($1::int[]) AS id
       UNION SELECT p.device_id FROM connections c JOIN ports p ON p.id IN (c.port_a_id, c.port_b_id) WHERE c.id = ANY($2::int[]))
     UPDATE devices SET planned = false, plan_hold = false, plan_done_at = now(), plan_done_by = $3
      WHERE planned AND (id IN (SELECT id FROM direct) OR id IN (SELECT d.shelf_id FROM devices d JOIN direct x ON x.id = d.id)) RETURNING ${DEVICE_ROW}`,
    [deviceIds, cableIds, actor]
  );
  devices.push(...(await client.query(
    `UPDATE devices SET planned = false, plan_hold = false WHERE shelf_id = ANY($1::int[]) AND plan_hold RETURNING ${DEVICE_ROW}`, [devices.map((d) => d.id)]
  )).rows);
  const ids = devices.map((d) => d.id);
  await lockPorts(client, ids, cableIds);
  const { rows: cables } = await client.query(
    `UPDATE connections SET planned = false, plan_hold = false, plan_done_at = now(), plan_done_by = $2 WHERE id = ANY($1::int[]) AND planned RETURNING *`, [cableIds, actor]
  );
  return { devices, cables: [...cables, ...(await releaseCables(client, ids))] };
}

// Nur noch geplant. `ticked`: nur, was einmal geplant war und abgehakt wurde (Haken in der Planliste zurücknehmen).
async function markPlanned(client, { deviceIds = [], cableIds = [], ticked = false }) {
  const again = (table, ret) => `UPDATE ${table} SET planned = true, plan_hold = false, plan_done_at = NULL, plan_done_by = ''
    WHERE id = ANY($1::int[]) AND NOT planned ${ticked ? "AND plan_done_at IS NOT NULL" : ""} RETURNING ${ret}`;
  await lockDevices(client, { deviceIds });
  const { rows: devices } = await client.query(again("devices", DEVICE_ROW), [deviceIds]);
  devices.push(...(await client.query(
    `UPDATE devices SET planned = true, plan_hold = true WHERE shelf_id = ANY($1::int[]) AND NOT planned RETURNING ${DEVICE_ROW}`, [devices.map((d) => d.id)]
  )).rows);
  const ids = devices.map((d) => d.id);
  await lockPorts(client, ids, cableIds);
  const { rows: cables } = await client.query(again("connections", "*"), [cableIds]);
  return { devices, cables: [...cables, ...(await holdCables(client, ids))] };
}

// Einträge für den Verlauf nach markDone/markPlanned: je Gerät und je Kabel einer.
async function logEntries(client, { devices, cables }, done) {
  const [action, why] = done ? ["plan-done", "war geplant"] : ["planned", "wieder nur geplant"];
  const { rows: racks } = await client.query(`SELECT id, name FROM racks WHERE id = ANY($1::int[])`, [devices.map((d) => d.rack_id)]);
  const rackName = new Map(racks.map((r) => [r.id, r.name]));
  const out = devices.map((d) => ({ entityType: "device", entityName: d.name, action, detail: cableLog.inRack(rackName.get(d.rack_id), why) }));
  for (const c of cables) {
    const [x, y] = await cableLog.describeCable(client, c);
    out.push({ entityType: "connection", entityName: cableLog.cableName(x, y), action, detail: cableLog.cableDetail(x, y, [cableLog.numberText(c), why].filter(Boolean).join(" · ")) });
  }
  return out;
}

module.exports = { AT_PLANNED, lockDevices, followDevices, followShelf, markDone, markPlanned, logEntries };
