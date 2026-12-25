"use strict";
// Geplantes im Schrank (2026-12-25): Geräte und Kabel, die schon eingetragen, aber noch nicht eingebaut bzw. gesteckt sind
// (devices.planned, connections.planned). Sie belegen Platz und Anschluss, zählen sonst aber nirgends als vorhanden.
//
//   - Ein Kabel an einem geplanten Gerät ist selbst nur geplant; ein Gerät auf einem geplanten Fachboden auch.
//   - Abhaken heißt „steht bzw. steckt jetzt wirklich so da“: ein abgehaktes Kabel macht die Geräte an seinen Enden mit eingebaut, ein
//     abgehaktes Gerät seinen Fachboden. Haken weg = wieder nur geplant, beim Gerät mit allem, was daran steckt.
//
// Sperren in der Reihenfolge aller Schrank-Routen: Geräte, dann Anschlüsse.
const cableLog = require("./cable-log");

const PLAN_COLUMNS = "planned, plan_done_at, plan_done_by";

// SQL-Bedingung: eines der beiden Enden sitzt an einem geplanten Gerät.
const AT_PLANNED = (a, b) => `EXISTS (SELECT 1 FROM ports pp JOIN devices pd ON pd.id = pp.device_id WHERE pp.id IN (${a}, ${b}) AND pd.planned)`;

// Nach dem Wiederherstellen von Kabeln: was an einem inzwischen geplanten Gerät hängt, ist wieder nur geplant.
const followDevices = (client, connIds) => client.query(
  `UPDATE connections SET planned = true, plan_done_at = NULL, plan_done_by = '' WHERE id = ANY($1::int[]) AND NOT planned AND ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]
);

const lockPorts = (client, deviceIds, cableIds) => client.query(
  `SELECT id FROM ports WHERE device_id = ANY($1::int[]) OR id IN (SELECT port_a_id FROM connections WHERE id = ANY($2::int[]) UNION SELECT port_b_id FROM connections WHERE id = ANY($2::int[]))
    ORDER BY id FOR UPDATE`,
  [deviceIds, cableIds]
);

// Als eingebaut bzw. gesteckt eintragen. Rückgabe { devices, cables } = die Zeilen, die sich geändert haben.
async function markDone(client, { deviceIds = [], cableIds = [], actor }) {
  const ends = await client.query(
    `SELECT DISTINCT p.device_id AS id FROM connections c JOIN ports p ON p.id IN (c.port_a_id, c.port_b_id) WHERE c.id = ANY($1::int[])`, [cableIds]
  );
  const direct = [...new Set([...deviceIds, ...ends.rows.map((r) => r.id)])];
  const { rows: devices } = await client.query(
    `UPDATE devices SET planned = false, plan_done_at = now(), plan_done_by = $2
      WHERE planned AND id IN (SELECT id FROM devices WHERE id = ANY($1::int[]) UNION SELECT shelf_id FROM devices WHERE id = ANY($1::int[])) RETURNING id, name, rack_id, plan_note, ${PLAN_COLUMNS}`,
    [direct, actor]
  );
  await lockPorts(client, [], cableIds);
  const { rows: cables } = await client.query(
    `UPDATE connections SET planned = false, plan_done_at = now(), plan_done_by = $2 WHERE id = ANY($1::int[]) AND planned RETURNING *`, [cableIds, actor]
  );
  return { devices, cables };
}

// Nur noch geplant. `ticked`: nur, was einmal geplant war und abgehakt wurde (Haken in der Planliste zurücknehmen).
async function markPlanned(client, { deviceIds = [], cableIds = [], ticked = false }) {
  const only = ticked ? "AND plan_done_at IS NOT NULL" : "";
  const { rows: devices } = await client.query(
    `UPDATE devices SET planned = true, plan_done_at = NULL, plan_done_by = '' WHERE id = ANY($1::int[]) AND NOT planned ${only} RETURNING id, name, rack_id, plan_note, ${PLAN_COLUMNS}`, [deviceIds]
  );
  const ids = devices.map((d) => d.id);
  if (ids.length) {
    devices.push(...(await client.query(
      `UPDATE devices SET planned = true, plan_done_at = NULL, plan_done_by = '' WHERE shelf_id = ANY($1::int[]) AND NOT planned RETURNING id, name, rack_id, plan_note, ${PLAN_COLUMNS}`, [ids]
    )).rows);
  }
  const all = devices.map((d) => d.id);
  await lockPorts(client, all, cableIds);
  const { rows: cables } = await client.query(
    `UPDATE connections SET planned = true, plan_done_at = NULL, plan_done_by = ''
      WHERE NOT planned AND ((id = ANY($1::int[]) ${only})
         OR port_a_id IN (SELECT id FROM ports WHERE device_id = ANY($2::int[])) OR port_b_id IN (SELECT id FROM ports WHERE device_id = ANY($2::int[]))) RETURNING *`,
    [cableIds, all]
  );
  return { devices, cables };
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

module.exports = { AT_PLANNED, followDevices, markDone, markPlanned, logEntries };
