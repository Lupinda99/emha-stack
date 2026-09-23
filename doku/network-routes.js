// Netzwerk-Knoten (Masterplan Kap. 106–108): ein Agent am Standort arbeitet für Geräte, die das
// selbst nicht können.
//
//   Wake-on-LAN: ein ausgeschaltetes Gerät kann keinen Befehl abholen. Ein anderer Agent am selben
//     Standort, der gerade online ist, schickt das Magic Packet ins lokale Netz. Bevorzugt wird
//     einer im selben /24 wie die zuletzt bekannte Adresse des Ziels — Broadcasts gehen nicht über
//     Router.
//   Netzwerksuche: Ping + ARP + Namensauflösung (+ optional SNMP) über das lokale Netz des Agenten.
//     Das Ergebnis wird gegen die Doku abgeglichen (MAC, sonst IP) — was dort fehlt, zeigt die
//     Oberfläche als "nicht dokumentiert". Übernommen wird nichts automatisch (Kap. 54).
const commandQueue = require("./command-queue");
const commandState = require("./command-state");
const { lookupMacVendor } = require("./lib/mac-vendor");

// Letzter Kontakt — derselbe Ausdruck wie in rmm-routes.js/central-customers.js (Dienstmodus
// meldet sich per Heartbeat, sonst zählt der letzte Datenupload).
const LAST_CONTACT = (a) => `COALESCE(CASE WHEN ${a}.service_mode THEN ${a}.last_heartbeat_at ELSE ${a}.last_seen_at END, ${a}.last_seen_at)`;

const MAC = /^([0-9A-F]{2}[:-]?){5}[0-9A-F]{2}$/i;

function normMac(v) {
  const hex = String(v || "").replace(/[^0-9a-f]/gi, "").toUpperCase();
  return hex.length === 12 ? hex.match(/../g).join(":") : "";
}

// Private Netze (RFC 1918, 100.64/10): nur dort sucht ein Standort-Agent. Ein öffentlicher Bereich
// wäre ein Scan fremder Netze vom Anschluss des Kunden aus (Review 2026-09-23).
function isPrivateCidr(cidr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\/\d{1,2}$/.exec(String(cidr || ""));
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const clean = (v, max) => String(v || "").replace(/\u0000/g, "").slice(0, max);

function subnet24(ip) {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(String(ip || "").split(",")[0].trim());
  return m ? m[1] : "";
}

// Welcher Agent weckt? Aktiv, Dienstmodus, neu genug, in den letzten 3 Minuten gemeldet, gleicher
// Kunde und — wenn bekannt — gleicher Standort. Bestes Ergebnis: gleiches /24 wie das Ziel.
// target: {customer_id, id (Agent, der selbst nicht weckt; 0 bei Geräten ohne Agent), location_id, ip_address}
async function pickRelay(db, target) {
  const { rows } = await db.query(
    `SELECT a.* FROM rmm_agents a
      WHERE a.customer_id = $1 AND a.id <> $2 AND a.status = 'active' AND a.service_mode
        AND ($3::int IS NULL OR a.location_id = $3)
        AND ${LAST_CONTACT("a")} > now() - interval '3 minutes'
      ORDER BY ${LAST_CONTACT("a")} DESC`,
    [target.customer_id, target.id, target.location_id]);
  const fit = rows.filter((a) => commandState.compareVersions(a.agent_version || "0.0.0", "2.5.0") >= 0);
  const net = subnet24(target.ip_address);
  return fit.find((a) => net && subnet24(a.ip_address) === net) || fit[0] || null;
}

// Beobachtete Geräte gegen Doku und Agenten abgleichen.
async function matchDevices(db, customerId, devices) {
  const docs = (await db.query(
    `SELECT id, name, ip_adresse, mac_adresse FROM general_devices WHERE customer_id = $1`, [customerId])).rows;
  const agents = (await db.query(
    `SELECT id, hostname, ip_address, mac_address FROM rmm_agents WHERE customer_id = $1 AND status <> 'revoked'`, [customerId])).rows;
  const byMac = new Map();
  const byIp = new Map();
  for (const d of docs) {
    for (const m of String(d.mac_adresse || "").split(/[\s,;]+/)) if (normMac(m)) byMac.set(normMac(m), { kind: "device", id: d.id, name: d.name });
    for (const ip of String(d.ip_adresse || "").split(/[\s,;]+/)) if (ip) byIp.set(ip, { kind: "device", id: d.id, name: d.name });
  }
  for (const a of agents) {
    if (normMac(a.mac_address) && !byMac.has(normMac(a.mac_address))) byMac.set(normMac(a.mac_address), { kind: "agent", id: a.id, name: a.hostname });
  }
  return (devices || []).map((d) => {
    const mac = normMac(d.mac);
    const hit = (mac && byMac.get(mac)) || byIp.get(d.ip) || null;
    return { ...d, mac, vendor: mac ? lookupMacVendor(mac) : "", known: hit };
  });
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  const agentById = async (id) => {
    const n = Number(id);
    return Number.isInteger(n) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [n])).rows[0] || null : null;
  };

  // Wer könnte wecken? Für die Oberfläche, bevor jemand klickt.
  app.get("/api/agents/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const target = await agentById(req.params.id);
    if (!target) return res.status(404).json({ error: "Agent nicht gefunden." });
    const relay = await pickRelay(pool, target);
    res.json({ mac: normMac(target.mac_address), relay: relay ? { id: relay.id, hostname: relay.hostname } : null });
  });

  app.post("/api/agents/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.power.wake")) return;
    const target = await agentById(req.params.id);
    if (!target) return res.status(404).json({ error: "Agent nicht gefunden." });
    const mac = normMac(target.mac_address);
    if (!MAC.test(mac)) return res.status(409).json({ error: "Für dieses Gerät ist keine MAC-Adresse bekannt." });
    const relay = await pickRelay(pool, target);
    if (!relay) return res.status(409).json({ error: "Kein anderer Agent an diesem Standort ist gerade online (ab Version 2.5)." });
    const out = await commandQueue.enqueue(pool, {
      agent: relay, type: "WAKE_ON_LAN", params: { mac }, createdBy: currentUser(req), logAudit,
      auditDetail: `Wake-on-LAN für ${target.hostname} (${mac}) über ${relay.hostname}`,
    });
    if (out.error) return res.status(409).json({ error: `${relay.hostname}: ${out.error}` });
    res.json({ ...out, relay: { id: relay.id, hostname: relay.hostname } });
  });

  // Wake-on-LAN für ein dokumentiertes Gerät OHNE Agent (NAS, Drucker, zweiter PC): MAC und
  // Standort aus der Doku, geweckt von einem Agenten am selben Standort.
  const deviceById = async (id) => {
    const n = Number(id);
    return Number.isInteger(n) ? (await pool.query(
      `SELECT id, customer_id, location_id, name, ip_adresse, mac_adresse FROM general_devices WHERE id = $1`, [n])).rows[0] || null : null;
  };
  const deviceTarget = (d) => ({ customer_id: d.customer_id, id: 0, location_id: d.location_id, ip_address: d.ip_adresse });
  const firstMac = (v) => String(v || "").split(/[\s,;]+/).map(normMac).find(Boolean) || "";

  app.get("/api/devices/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const d = await deviceById(req.params.id);
    if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const relay = await pickRelay(pool, deviceTarget(d));
    res.json({ mac: firstMac(d.mac_adresse), relay: relay ? { id: relay.id, hostname: relay.hostname } : null });
  });

  app.post("/api/devices/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.power.wake")) return;
    const d = await deviceById(req.params.id);
    if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const mac = firstMac(d.mac_adresse);
    if (!mac) return res.status(409).json({ error: "Für dieses Gerät ist keine MAC-Adresse dokumentiert." });
    const relay = await pickRelay(pool, deviceTarget(d));
    if (!relay) return res.status(409).json({ error: "Kein Agent an diesem Standort ist gerade online (ab Version 2.5)." });
    const out = await commandQueue.enqueue(pool, {
      agent: relay, type: "WAKE_ON_LAN", params: { mac }, createdBy: currentUser(req), logAudit,
      auditDetail: `Wake-on-LAN für ${d.name || "Gerät " + d.id} (${mac}) über ${relay.hostname}`,
    });
    if (out.error) return res.status(409).json({ error: `${relay.hostname}: ${out.error}` });
    res.json({ ...out, relay: { id: relay.id, hostname: relay.hostname } });
  });

  app.post("/api/agents/:id/network-scan", async (req, res) => {
    if (!requirePermission(req, res, "rmm.network.scan")) return;
    const agent = await agentById(req.params.id);
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const cidr = String(req.body?.cidr || "").trim();
    if (cidr && !isPrivateCidr(cidr)) return res.status(400).json({ error: "Gesucht wird nur in privaten Netzen (10/8, 172.16/12, 192.168/16, 100.64/10)." });
    const community = String(req.body?.community || "");
    if (community && !/^[\x21-\x7e]{1,64}$/.test(community)) return res.status(400).json({ error: "SNMP-Community ungültig." });
    const out = await commandQueue.enqueue(pool, {
      agent, type: "NETWORK_SCAN", params: cidr ? { cidr } : {}, secrets: community ? { community } : null,
      createdBy: currentUser(req), logAudit,
      auditDetail: `Netzwerksuche ${cidr || "(eigenes Netz)"}${community ? " mit SNMP" : ""}`,
    });
    if (out.error) return res.status(out.error.startsWith("Parameter") ? 400 : 409).json({ error: out.error });
    res.json(out);
  });

  // Jüngste Suche dieses Agenten, frisch abgeglichen (die Doku kann sich seitdem geändert haben).
  app.get("/api/agents/:id/network-scan", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agent = await agentById(req.params.id);
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const scan = (await pool.query(
      `SELECT id, network, devices, created_by, created_at FROM rmm_network_scans WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [agent.id])).rows[0];
    const pending = (await pool.query(
      `SELECT id, status, created_at FROM rmm_commands WHERE agent_id = $1 AND type = 'NETWORK_SCAN'
        ORDER BY created_at DESC LIMIT 1`, [agent.id])).rows[0] || null;
    if (!scan) return res.json({ scan: null, lastCommand: pending });
    res.json({ scan: { ...scan, devices: await matchDevices(pool, agent.customer_id, scan.devices) }, lastCommand: pending });
  });
}

// Ergebnis von NETWORK_SCAN speichern (Aufruf aus agent-api.js).
async function ingestScan(db, agent, command, data) {
  const list = Array.isArray(data?.devices) ? data.devices.slice(0, 1024) : [];
  const devices = list
    .filter((d) => d && typeof d.ip === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(d.ip))
    .map((d) => ({
      ip: d.ip, mac: normMac(d.mac), name: clean(d.name, 255), ping: d.ping === true,
      rttMs: Number.isFinite(d.rttMs) ? d.rttMs : null,
      snmpName: clean(d.snmpName, 255), snmpDescr: clean(d.snmpDescr, 500),
    }));
  await db.query(
    `INSERT INTO rmm_network_scans (customer_id, location_id, agent_id, command_id, network, devices, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [agent.customer_id, agent.location_id, agent.id, command.id, String(data?.network || "").slice(0, 32),
     JSON.stringify(devices), command.created_by || ""]);
}

module.exports = { register, ingestScan, matchDevices, normMac, subnet24, pickRelay, isPrivateCidr };
