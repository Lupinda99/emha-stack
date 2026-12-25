"use strict";
// Geplantes im Schrank (2026-12-25): Geräte und Kabel, die schon eingetragen, aber noch nicht eingebaut bzw. gesteckt sind
// (devices.planned, connections.planned). Sie belegen Platz und Anschluss, zählen sonst aber nirgends als vorhanden.
//
//   - Ein Kabel an einem geplanten Gerät ist selbst nur geplant; ein Gerät auf einem geplanten Fachboden auch.
//   - Abhaken heißt „steht bzw. steckt jetzt wirklich so da“. Ein Kabel setzt die Geräte an seinen Enden voraus, ein Gerät seinen Fachboden: sie
//     gelten damit auch als eingebaut. Haken weg = wieder nur geplant, beim Gerät mit allem, was daran steckt.
//   - plan_hold: war schon eingebaut bzw. gesteckt und gilt nur als geplant, weil sein Gerät bzw. Boden es ist. Hakt man genau das ab, ist es
//     wieder wie vorher, samt altem Haken – ein versehentlich weggenommener Haken kostet also nichts. Kam das Gerät nur als Voraussetzung mit (ein
//     Kabel daran wurde abgehakt), sagt das nichts über die übrigen: sie sind ab da gewöhnlich geplant und werden einzeln abgehakt. Dasselbe
//     gilt, wenn man so ein Kabel oder Gerät umsteckt bzw. umstellt und es weiter an Geplantem hängt.
//
// Sperren in der Reihenfolge aller Schrank-Routen: Schränke, Geräte, Anschlüsse, je nach Kennung; der Kunde zuletzt. `lock` gehört vor jede
// andere Sperre von Anschlüssen, wenn danach markDone, markPlanned oder restore kommt.
const cableLog = require("./cable-log");
const { busy } = require("./deadlock");

const DEVICE_ROW = "id, name, rack_id, plan_note, planned, plan_hold, plan_done_at, plan_done_by";
const ids = (list) => list.map((x) => x.id);

// SQL-Bedingung: eines der beiden Enden sitzt an einem geplanten Gerät.
const AT_PLANNED = (a, b) => `EXISTS (SELECT 1 FROM ports pp JOIN devices pd ON pd.id = pp.device_id WHERE pp.id IN (${a}, ${b}) AND pd.planned)`;
// … hängt an einem dieser Geräte ($1).
const AT_THESE = "(port_a_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[])) OR port_b_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[])))";
const ENDS_OF = "SELECT p.device_id AS id FROM connections c JOIN ports p ON p.id IN (c.port_a_id, c.port_b_id) WHERE c.id = ANY($2::int[])";
// Diese Geräte ($1) und die an den Enden dieser Kabel ($2), die Fachböden darunter und was sonst noch auf den Böden steht.
const NEAR = `WITH named AS (SELECT unnest($1::int[]) AS id UNION ${ENDS_OF}),
    base AS (SELECT id FROM named UNION SELECT d.shelf_id FROM devices d JOIN named n ON n.id = d.id WHERE d.shelf_id IS NOT NULL)
  SELECT id FROM base UNION SELECT d.id FROM devices d JOIN base b ON b.id = d.shelf_id`;

// Alles sperren, was ein Haken an diesen Geräten und Kabeln ändern kann, samt den Gegenstellen der Kabel. Rückgabe: die Kennungen der Geräte.
async function lock(client, { deviceIds = [], cableIds = [] }) {
  const args = [deviceIds, cableIds];
  await client.query(`SELECT id FROM racks WHERE id IN (SELECT rack_id FROM devices WHERE id IN (${NEAR})) ORDER BY id FOR NO KEY UPDATE`, args);
  const near = ids((await client.query(`SELECT id FROM devices WHERE id IN (${NEAR}) ORDER BY id FOR NO KEY UPDATE`, args)).rows);
  await client.query(
    `SELECT id FROM ports WHERE device_id = ANY($1::int[]) OR id IN (SELECT unnest(ARRAY[port_a_id, port_b_id]) FROM connections WHERE ${AT_THESE} OR id = ANY($2::int[]))
      ORDER BY id FOR UPDATE`, [near, cableIds]
  );
  // Während des Wartens umgesteckt: das Gerät am neuen Ende ist nicht gesperrt.
  const { rows: ends } = await client.query(`SELECT id FROM (${ENDS_OF}) e WHERE NOT id = ANY($1::int[])`, [near, cableIds]);
  if (ends.length) throw busy();
  return near;
}

// Jetziger Stand dieser Geräte und Kabel, nach Kennung sortiert.
async function stateNow(client, { devices, cables }) {
  const read = async (table, list) => (await client.query(
    `SELECT id, planned, plan_hold, plan_done_at, plan_done_by FROM ${table} WHERE id = ANY($1::int[]) ORDER BY id`, [ids(list)]
  )).rows;
  return { devices: await read("devices", devices), cables: await read("connections", cables) };
}

const HOLD = "planned = true, plan_hold = true";
const RELEASE = "planned = false, plan_hold = false";
const OPEN = "plan_hold = false, plan_done_at = NULL, plan_done_by = ''"; // bleibt geplant, jetzt auf eigene Rechnung
// Ein neuer Haken. Auf die Millisekunde: genauer kommt die Zeit über Papierkorb und Rückgängig (JSON) nicht zurück.
const DONE = `${RELEASE}, plan_done_at = date_trunc('milliseconds', now())`;

// Kabel nach ihren Geräten richten (zurückgeholt, umgesteckt): an einem geplanten Gerät gelten sie als geplant, danach wieder als gesteckt.
async function followDevices(client, connIds) {
  await client.query(`UPDATE connections SET ${HOLD} WHERE id = ANY($1::int[]) AND NOT planned AND ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
  await client.query(`UPDATE connections SET ${RELEASE} WHERE id = ANY($1::int[]) AND plan_hold AND NOT ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
}
// Einen gemerkten Stand (stateOf) wieder eintragen. Rückgabe: die Zeilen, die es noch gibt.
const stateOf = ({ planned, plan_hold, plan_done_at, plan_done_by }) => ({ planned, plan_hold, plan_done_at, plan_done_by });
const putState = async (client, table, list) => (await client.query(
  `UPDATE ${table} t SET planned = v.planned, plan_hold = v.plan_hold, plan_done_at = v.plan_done_at, plan_done_by = v.plan_done_by
     FROM jsonb_to_recordset($1::jsonb) AS v(id int, planned boolean, plan_hold boolean, plan_done_at timestamptz, plan_done_by text)
    WHERE t.id = v.id RETURNING t.*`, [JSON.stringify(list)]
)).rows;

// Ein Kabel wurde umgesteckt; `was` = das Umstecken wurde zurückgenommen, so war es davor. Seine Anschlüsse hat der Aufrufer gesperrt.
async function cableMoved(client, connId, was = null) {
  if (was) await putState(client, "connections", [{ id: connId, ...was }]);
  await followDevices(client, [connId]);
  if (!was) await client.query(`UPDATE connections SET ${OPEN} WHERE id = $1 AND plan_hold`, [connId]);
}

// Diese Geräte sind nur noch geplant: was auf ihnen steht und was daran steckt, gilt so lange auch als geplant.
async function holdWith(client, deviceIds) {
  const { rows: devices } = await client.query(`UPDATE devices SET ${HOLD} WHERE NOT planned AND shelf_id = ANY($1::int[]) RETURNING ${DEVICE_ROW}`, [deviceIds]);
  const { rows: cables } = await client.query(`UPDATE connections SET ${HOLD} WHERE NOT planned AND ${AT_THESE} RETURNING *`, [[...deviceIds, ...ids(devices)]]);
  return { devices, cables };
}
const releaseCables = async (client, deviceIds) => (await client.query(
  `UPDATE connections SET ${RELEASE} WHERE plan_hold AND ${AT_THESE} AND NOT ${AT_PLANNED("port_a_id", "port_b_id")} RETURNING *`, [deviceIds]
)).rows;

// Geräte nach ihrem Fachboden richten, samt ihren Kabeln. `moved`: gerade dorthin umgestellt – da stand es noch nie, also zählt es erst mit
// einem eigenen Haken; zurückgeholt steht es wieder, sobald der Boden es tut.
async function followShelf(client, deviceIds, { moved = false } = {}) {
  await lock(client, { deviceIds });
  const onPlanned = "EXISTS (SELECT 1 FROM devices s WHERE s.id = d.shelf_id AND s.planned)";
  const run = async (set, where) => (await client.query(`UPDATE devices d SET ${set} WHERE d.id = ANY($1::int[]) AND ${where} RETURNING ${DEVICE_ROW}`, [deviceIds])).rows;
  const free = await run(RELEASE, `d.plan_hold AND NOT ${onPlanned}`);
  const held = await run(moved ? `planned = true, ${OPEN}` : HOLD, `(NOT d.planned${moved ? " OR d.plan_hold" : ""}) AND ${onPlanned}`);
  await holdWith(client, ids(held));
  await releaseCables(client, ids(free));
  return [...held, ...free];
}

// Als eingebaut bzw. gesteckt eintragen. Rückgabe { devices, cables, before }: die Zeilen, die sich geändert haben, und der Stand davor.
async function markDone(client, { deviceIds = [], cableIds = [], actor }) {
  const near = await lock(client, { deviceIds, cableIds });
  const { rows: here } = await client.query(`SELECT id FROM connections WHERE ${AT_THESE} OR id = ANY($2::int[])`, [near, cableIds]);
  const was = await stateNow(client, { devices: near.map((id) => ({ id })), cables: here });
  const { rows: devices } = await client.query(
    `WITH named AS (SELECT unnest($1::int[]) AS id UNION ${ENDS_OF})
     UPDATE devices SET ${DONE}, plan_done_by = $3
      WHERE planned AND (id IN (SELECT id FROM named) OR id IN (SELECT d.shelf_id FROM devices d JOIN named n ON n.id = d.id)) RETURNING ${DEVICE_ROW}`,
    [deviceIds, cableIds, actor]
  );
  const { rows: cables } = await client.query(
    `UPDATE connections SET ${DONE}, plan_done_by = $2 WHERE id = ANY($1::int[]) AND planned RETURNING *`, [cableIds, actor]
  );
  // Was nur an einer Voraussetzung hing, wird einzeln abgehakt; was am Genannten hing, ist wieder wie vorher.
  const named = ids(devices).filter((id) => deviceIds.includes(id));
  const needed = ids(devices).filter((id) => !deviceIds.includes(id));
  await client.query(`UPDATE devices SET ${OPEN} WHERE plan_hold AND shelf_id = ANY($1::int[])`, [needed]);
  await client.query(`UPDATE connections SET ${OPEN} WHERE plan_hold AND ${AT_THESE}`, [needed]);
  devices.push(...(await client.query(`UPDATE devices SET ${RELEASE} WHERE plan_hold AND shelf_id = ANY($1::int[]) RETURNING ${DEVICE_ROW}`, [named])).rows);
  cables.push(...(await releaseCables(client, ids(devices).filter((id) => !needed.includes(id)))));
  const now = await stateNow(client, was);
  const changed = (key) => was[key].filter((x, i) => JSON.stringify(x) !== JSON.stringify(now[key][i]));
  return { devices, cables, before: { devices: changed("devices"), cables: changed("cables") } };
}

// Nur noch geplant. `ticked`: nur, was einmal geplant war und abgehakt wurde (Haken in der Planliste zurücknehmen).
async function markPlanned(client, { deviceIds = [], cableIds = [], ticked = false }) {
  await lock(client, { deviceIds, cableIds });
  const run = async (table, named, ret) => (await client.query(
    `UPDATE ${table} SET planned = true, ${OPEN} WHERE id = ANY($1::int[]) AND (NOT planned OR plan_hold) ${ticked ? "AND plan_done_at IS NOT NULL" : ""} RETURNING ${ret}`, [named]
  )).rows;
  const devices = await run("devices", deviceIds, DEVICE_ROW);
  const cables = await run("connections", cableIds, "*");
  const held = await holdWith(client, ids(devices));
  return { devices: [...devices, ...held.devices], cables: [...cables, ...held.cables] };
}

// Den Stand von vorher (`before` aus markDone) wieder eintragen: Rückgängig eines Hakens, Tausch zurückgenommen. Was inzwischen gelöscht ist,
// fehlt einfach; was seither neu an einem wieder geplanten Gerät steckt oder auf ihm steht, gilt mit ihm als geplant.
async function restore(client, { devices = [], cables = [] }) {
  await lock(client, { deviceIds: ids(devices), cableIds: ids(cables) });
  const back = { devices: await putState(client, "devices", devices), cables: await putState(client, "connections", cables) };
  await followShelf(client, ids(back.devices));
  await holdWith(client, ids(back.devices.filter((d) => d.planned)));
  await followDevices(client, ids(back.cables));
  return back;
}

// Einträge für den Verlauf nach markDone, markPlanned und restore: je Gerät und je Kabel einer.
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

module.exports = { AT_PLANNED, lock, stateOf, stateNow, followDevices, cableMoved, followShelf, markDone, markPlanned, restore, logEntries };
