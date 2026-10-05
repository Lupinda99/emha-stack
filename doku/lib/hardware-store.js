"use strict";
// hardware-store.js — Inventar-Tiefe in der Datenbank (rmm_device_hardware, Migration 080).
//
//   save(db, agentId, data)              je Agent der zuletzt gemeldete, BEREINIGTE Block (normalizeHardware lief
//                                        im Eingang, agent-api.js); collectedAt wandert in die eigene Spalte.
//   forAgent(db, {agentId, customerId})  Geräteseite: Block, Alter, Agent-Version — Kundenbindung in SQL
//                                        (fremder oder gelöschter Kunde → null → 404).
//   byAgents(db, ids)                    Map agentId → { …data, collected_at } für Grundschutz und Bericht.

const hw = require("./hardware-inventory");

const berlinToday = (now = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));

async function save(db, agentId, data, { now = Date.now() } = {}) {
  if (!data || typeof data !== "object") return null;
  const { collectedAt, ...rest } = data;
  await db.query(
    `INSERT INTO rmm_device_hardware (agent_id, data, collected_at, received_at) VALUES ($1, $2::jsonb, $3, $4)
     ON CONFLICT (agent_id) DO UPDATE SET data = EXCLUDED.data, collected_at = EXCLUDED.collected_at, received_at = EXCLUDED.received_at`,
    [agentId, JSON.stringify(rest), collectedAt || null, new Date(now)]);
  return data;
}

async function forAgent(db, { agentId, customerId }, { now = Date.now() } = {}) {
  const { rows } = await db.query(
    `SELECT a.id, a.agent_version, a.hostname, a.general_device_id, COALESCE(gd.anschaffungsdatum, '') AS anschaffungsdatum,
            h.data, h.collected_at, h.received_at
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
       LEFT JOIN rmm_device_hardware h ON h.agent_id = a.id
      WHERE a.id = $1 AND a.customer_id = $2`, [agentId, customerId]);
  const r = rows[0];
  if (!r) return null;
  const data = r.data && typeof r.data === "object" ? r.data : null;
  const purchaseDate = hw.validDay(r.anschaffungsdatum);
  return {
    agentId: r.id,
    agentVersion: r.agent_version || "",
    minAgent: hw.MIN_AGENT,
    reported: Boolean(data),
    notReported: data ? "" : hw.NOT_REPORTED,
    collectedAt: r.collected_at ? new Date(r.collected_at).toISOString() : null,
    receivedAt: r.received_at ? new Date(r.received_at).toISOString() : null,
    purchaseDate,
    age: data ? hw.estimateAge(data, { purchaseDate, today: berlinToday(now) }) : null,
    hardware: data,
  };
}

async function byAgents(db, ids) {
  const out = new Map();
  if (!ids || !ids.length) return out;
  const { rows } = await db.query(`SELECT agent_id, data, collected_at, received_at FROM rmm_device_hardware WHERE agent_id = ANY($1::int[])`, [ids]);
  for (const r of rows) {
    const at = r.collected_at || r.received_at;
    out.set(r.agent_id, { ...(r.data || {}), collected_at: at ? new Date(at).toISOString() : null });
  }
  return out;
}

module.exports = { save, forAgent, byAgents, berlinToday };
