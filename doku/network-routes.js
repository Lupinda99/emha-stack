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
const commandQueue = require("./rmm/command-queue");
const commandState = require("./rmm/command-state");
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

// Online wie in der Oberfläche (rmm-routes.js: 10 Minuten). Der Weckruf wartet ohnehin, bis der
// Weckende ihn beim nächsten Heartbeat abholt — und die Richtlinie erlaubt bis zu 600 s Abstand.
const RELAY_ONLINE_SECONDS = 10 * 60;

// Standort eines Agenten: der des verknüpften Geräts in der Doku, sonst der aus dem
// Installationsprofil. rmm_agents.location_id wird beim Verknüpfen nicht nachgezogen — zwei PCs,
// die in der Doku am selben Standort stehen, trugen deshalb verschiedene (oder keine) Standorte
// (Nutzermeldung 2026-09-28: Wecken zwischen zwei PCs am selben Standort ging nicht).
const EFFECTIVE_LOCATION = (a, d) => `COALESCE(${d}.location_id, ${a}.location_id)`;

// Warum ein Agent nicht wecken kann — "" wenn er kann. Ohne bekannten Standort genügt dasselbe
// /24 wie das Ziel (dann liegt er im selben Broadcast-Netz).
function relayRejection(a, target, net) {
  if (a.silent_seconds === null || a.silent_seconds === undefined) return "hat sich noch nie gemeldet";
  if (a.silent_seconds > RELAY_ONLINE_SECONDS) return `offline seit ${Math.round(a.silent_seconds / 60)} Minuten`;
  if (!a.service_mode) return "läuft nicht als Dienst";
  if (commandState.compareVersions(a.agent_version || "0.0.0", "2.5.0") < 0) return `Version ${a.agent_version || "unbekannt"}, Wecken ab 2.5`;
  if (target.location_id && a.eff_location_id && Number(a.eff_location_id) !== Number(target.location_id)) return "anderer Standort";
  if (target.location_id && !a.eff_location_id && !(net && subnet24(a.ip_address) === net)) return "Standort unbekannt und anderes Netz";
  return "";
}

// Alle aktiven Agenten desselben Kunden (außer dem Ziel), jeder mit Grund, falls er nicht weckt.
// target: {customer_id, id (Agent, der selbst nicht weckt; 0 bei Geräten ohne Agent), location_id, ip_address}
async function relayCandidates(db, target) {
  const { rows } = await db.query(
    `SELECT a.*, ${EFFECTIVE_LOCATION("a", "d")} AS eff_location_id,
            EXTRACT(EPOCH FROM (now() - ${LAST_CONTACT("a")}))::int AS silent_seconds
       FROM rmm_agents a LEFT JOIN general_devices d ON d.id = a.general_device_id
      WHERE a.customer_id = $1 AND a.id <> $2 AND a.status = 'active'
      ORDER BY ${LAST_CONTACT("a")} DESC NULLS LAST`,
    [target.customer_id, target.id]);
  const net = subnet24(target.ip_address);
  return rows.map((a) => ({ ...a, why: relayRejection(a, target, net) }));
}

// Welcher Agent weckt? Bestes Ergebnis: gleiches /24 wie das Ziel — Broadcasts gehen nicht über Router.
function bestRelay(candidates, target) {
  const fit = candidates.filter((a) => !a.why);
  const net = subnet24(target.ip_address);
  return fit.find((a) => net && subnet24(a.ip_address) === net) || fit[0] || null;
}

async function pickRelay(db, target) {
  return bestRelay(await relayCandidates(db, target), target);
}

// Satz für die Oberfläche, wenn keiner weckt: wer da wäre und woran es scheitert.
function noRelayText(candidates) {
  if (!candidates.length) return "Beim Kunden ist kein weiterer Agent aktiv, der das Gerät wecken könnte.";
  const list = candidates.slice(0, 5).map((a) => `${a.hostname || `Agent #${a.id}`}: ${a.why}`).join("; ");
  return `Kein Agent an diesem Standort kann gerade wecken (${list}${candidates.length > 5 ? "; …" : ""}).`;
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

// commandSource(req): 'api' für Aufrufe der öffentlichen API (lib/rmm-api.js), sonst 'manual'.
function register(app, { pool, requirePermission, logAudit, currentUser, commandSource = () => "manual" }) {
  const agentById = async (id) => {
    const n = Number(id);
    return Number.isInteger(n) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [n])).rows[0] || null : null;
  };
  const agentTarget = async (a) => {
    const d = a.general_device_id
      ? (await pool.query(`SELECT location_id FROM general_devices WHERE id = $1`, [a.general_device_id])).rows[0]
      : null;
    return { customer_id: a.customer_id, id: a.id, location_id: (d && d.location_id) || a.location_id, ip_address: a.ip_address };
  };
  // Vorschau und Auftrag: Weckender oder der Grund, warum keiner da ist.
  const planWake = async (target) => {
    const candidates = await relayCandidates(pool, target);
    const relay = bestRelay(candidates, target);
    return { relay, blocked: relay ? "" : noRelayText(candidates) };
  };

  // Wer könnte wecken? Für die Oberfläche, bevor jemand klickt.
  app.get("/api/agents/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const target = await agentById(req.params.id);
    if (!target) return res.status(404).json({ error: "Agent nicht gefunden." });
    const { relay, blocked } = await planWake(await agentTarget(target));
    res.json({ mac: normMac(target.mac_address), relay: relay ? { id: relay.id, hostname: relay.hostname } : null, blocked });
  });

  app.post("/api/agents/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.power.wake")) return;
    const target = await agentById(req.params.id);
    if (!target) return res.status(404).json({ error: "Agent nicht gefunden." });
    const mac = normMac(target.mac_address);
    if (!MAC.test(mac)) return res.status(409).json({ error: "Für dieses Gerät ist keine MAC-Adresse bekannt." });
    const { relay, blocked } = await planWake(await agentTarget(target));
    if (!relay) return res.status(409).json({ error: blocked });
    const out = await commandQueue.enqueue(pool, {
      agent: relay, type: "WAKE_ON_LAN", params: { mac }, createdBy: currentUser(req), logAudit, source: commandSource(req),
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
    const { relay, blocked } = await planWake(deviceTarget(d));
    res.json({ mac: firstMac(d.mac_adresse), relay: relay ? { id: relay.id, hostname: relay.hostname } : null, blocked });
  });

  app.post("/api/devices/:id/wake", async (req, res) => {
    if (!requirePermission(req, res, "rmm.power.wake")) return;
    const d = await deviceById(req.params.id);
    if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const mac = firstMac(d.mac_adresse);
    if (!mac) return res.status(409).json({ error: "Für dieses Gerät ist keine MAC-Adresse dokumentiert." });
    const { relay, blocked } = await planWake(deviceTarget(d));
    if (!relay) return res.status(409).json({ error: blocked });
    const out = await commandQueue.enqueue(pool, {
      agent: relay, type: "WAKE_ON_LAN", params: { mac }, createdBy: currentUser(req), logAudit, source: commandSource(req),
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

module.exports = { register, ingestScan, matchDevices, normMac, subnet24, pickRelay, relayRejection, noRelayText, isPrivateCidr };
