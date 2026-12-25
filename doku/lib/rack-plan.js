"use strict";
// Geplantes im Schrank (2026-12-25): Geräte und Kabel, die schon eingetragen, aber noch nicht eingebaut bzw. gesteckt sind
// (devices.planned, connections.planned). Sie belegen Platz und Anschluss, zählen sonst aber nirgends als vorhanden.
//
//   - Ein Kabel an einem geplanten Gerät ist selbst nur geplant; ein Gerät auf einem geplanten Fachboden auch.
//   - Abhaken heißt „steht bzw. steckt jetzt wirklich so da“. Ein Kabel setzt die Geräte an seinen Enden voraus, ein Gerät seinen Fachboden: sie
//     gelten damit auch als eingebaut. Haken weg = wieder nur geplant, beim Gerät mit allem, was daran steckt.
//   - plan_hold: war schon eingebaut bzw. gesteckt und gilt nur als geplant, weil sein Gerät bzw. Boden es ist. Der Haken an genau diesem Gerät
//     bringt es zurück, samt altem Haken – ein versehentlich weggenommener Haken kostet also nichts.
//   - Sonst gilt: Was als geplant dasteht, bleibt es, bis es jemand abhakt. Kam das Gerät nur als Voraussetzung eines seiner Kabel mit, sagt das
//     nichts über die übrigen; und Umstecken, Umstellen, Tauschen oder Zurückholen aus dem Papierkorb steckt auch nichts ein.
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

// Stand dieser Geräte und Kabel und von allem, was auf und an den Geräten ist, samt dem Platz. Daran erkennt ein Rückgängig, ob sich seither
// etwas geändert hat – auch, ob etwas dazukam.
async function stateNow(client, { deviceIds = [], cableIds = [] }) {
  const STATE = "planned, plan_hold, plan_done_at, plan_done_by";
  const { rows: devices } = await client.query(`SELECT id, shelf_id, ${STATE} FROM devices WHERE id = ANY($1::int[]) OR shelf_id = ANY($1::int[]) ORDER BY id`, [deviceIds]);
  const { rows: cables } = await client.query(`SELECT id, port_a_id, port_b_id, ${STATE} FROM connections WHERE ${AT_THESE} OR id = ANY($2::int[]) ORDER BY id`, [ids(devices), cableIds]);
  return { devices, cables };
}

const HOLD = "planned = true, plan_hold = true";
const RELEASE = "planned = false, plan_hold = false";
const OPEN = "plan_hold = false, plan_done_at = NULL, plan_done_by = ''"; // bleibt geplant, jetzt auf eigene Rechnung
// Ein neuer Haken. Auf die Millisekunde: genauer kommt die Zeit über Papierkorb und Rückgängig (JSON) nicht zurück.
const DONE = `${RELEASE}, plan_done_at = date_trunc('milliseconds', now())`;

// Kabel nach ihren Geräten richten (zurückgeholt, umgesteckt): An einem geplanten Gerät gilt auch ein gestecktes als geplant. Steht das Gerät
// inzwischen, bleibt eines, das nur seinetwegen geplant war, trotzdem offen.
async function settleCables(client, connIds) {
  await client.query(`UPDATE connections SET ${HOLD} WHERE id = ANY($1::int[]) AND NOT planned AND ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
  await client.query(`UPDATE connections SET ${OPEN} WHERE id = ANY($1::int[]) AND plan_hold AND NOT ${AT_PLANNED("port_a_id", "port_b_id")}`, [connIds]);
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
  if (!was) return client.query(`UPDATE connections SET ${OPEN} WHERE id = $1 AND plan_hold`, [connId]);
  await putState(client, "connections", [{ id: connId, ...was }]);
  return settleCables(client, [connId]);
}

// Ein Tausch wurde zurückgenommen, seine Kabel sind wieder am alten Gerät: [{ id, was }]. Was nur wegen des neuen Geräts als geplant galt, steckt
// wieder. `was` = galt schon vor dem Tausch nur wegen seines anderen Endes als geplant; das gilt wieder, wenn es noch niemand abgehakt hat.
async function cablesHome(client, list) {
  const known = list.filter((x) => x.was);
  await client.query(`UPDATE connections SET ${RELEASE} WHERE id = ANY($1::int[]) AND plan_hold AND NOT ${AT_PLANNED("port_a_id", "port_b_id")}`, [ids(list.filter((x) => !x.was))]);
  const { rows: open } = await client.query(`SELECT id FROM connections WHERE id = ANY($1::int[]) AND planned AND NOT plan_hold`, [ids(known)]);
  await putState(client, "connections", known.filter((x) => open.some((c) => c.id === x.id)).map((x) => ({ id: x.id, ...x.was })));
  await settleCables(client, ids(list));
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

// Geräte nach ihrem Fachboden richten, samt ihren Kabeln: zurückgeholt oder (`moved`) gerade umgestellt. Auf einem geplanten Boden sind sie
// geplant – umgestellt mit eigenem Haken, denn dort standen sie noch nie. Rückgabe: die geänderten Zeilen.
async function followShelf(client, deviceIds, { moved = false } = {}) {
  await lock(client, { deviceIds });
  const onPlanned = "EXISTS (SELECT 1 FROM devices s WHERE s.id = d.shelf_id AND s.planned)";
  const run = async (set, where) => (await client.query(`UPDATE devices d SET ${set} WHERE d.id = ANY($1::int[]) AND ${where} RETURNING ${DEVICE_ROW}`, [deviceIds])).rows;
  const open = await run(OPEN, moved ? "d.plan_hold" : `d.plan_hold AND NOT ${onPlanned}`);
  const down = await run(moved ? `planned = true, ${OPEN}` : HOLD, `NOT d.planned AND ${onPlanned}`);
  await holdWith(client, ids(down));
  return [...down, ...open];
}

// Als eingebaut bzw. gesteckt eintragen. Rückgabe { devices, cables, before }: die Zeilen, die sich geändert haben, und der Stand davor.
async function markDone(client, { deviceIds = [], cableIds = [], actor }) {
  const near = await lock(client, { deviceIds, cableIds });
  const was = await stateNow(client, { deviceIds: near, cableIds });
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
  const now = await stateNow(client, { deviceIds: near, cableIds });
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

// Den Stand von vorher (`before` aus markDone) wieder eintragen – nur, wenn sich daran seither nichts geändert hat: der Aufrufer sperrt (lock)
// und vergleicht vorher stateNow. whereOf: beide nehmen dasselbe entgegen.
const whereOf = ({ devices, cables }) => ({ deviceIds: ids(devices), cableIds: ids(cables) });
const restore = async (client, { devices, cables }) => ({ devices: await putState(client, "devices", devices), cables: await putState(client, "connections", cables) });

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

module.exports = { AT_PLANNED, lock, stateOf, stateNow, settleCables, cableMoved, cablesHome, followShelf, markDone, markPlanned, whereOf, restore, logEntries };
