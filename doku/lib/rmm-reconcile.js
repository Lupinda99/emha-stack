// rmm-reconcile.js — Inventar-Abgleich (Paket P6, 2026-10-01): welche Agenten an keinem Doku-Gerät
// hängen, welche Doku-Geräte keinen Agenten haben, welche Agenten in einem Verknüpfungskonflikt
// stehen, und wie viel des Bestands eines Kunden das RMM abdeckt.
//
// Oben der reine Teil (ohne Datenbank, geprüft in lib/rmm-reconcile.test.js), unten die Abfragen
// (rmm-reconcile-db.test.js, TEST_DB=1). Nur Node-Bordmittel und reine Module — central-customers.js
// lädt diese Datei und muss im nackten node-Image ohne node_modules ladbar bleiben.
//
// Begriffe wie im übrigen RMM:
//   „aktiver Agent"  status 'active' ODER 'quarantined' — genau die Menge, für die der UNIQUE-Index
//                    uq_agents_one_active_per_device (Migration 040) „ein Agent je Gerät" erzwingt.
//                    Ein Gerät mit einem Agenten in Quarantäne ist also nicht verwaist: es wartet
//                    auf Freigabe, nicht auf eine Installation.
//   „unverknüpft"    status 'active', nicht außer Betrieb, ohne Gerät und ohne Konfliktmarke. Agenten
//                    in Quarantäne sind nie verknüpfbar (sie stehen in der Freigabeliste).
//   „Konflikt"       link_conflict_device_id gesetzt: ein starkes Signal zeigte auf ein Gerät, an dem
//                    schon ein anderer aktiver Agent hing (enroll-guard.js, Migration 040).
//
// Inventar schreibt hier NIE in Doku-Felder: die Vorschläge sind Anzeige, verknüpft wird nur über
// eine Handlung (rmm-reconcile-routes.js), und die bestehenden Feldregeln (rmm_sync_field_rules)
// bleiben die einzige Automatik.
"use strict";

const deviceMatch = require("../device-match");
// Derselbe Typkatalog wie die Geräteseite (Symbol nach Gerätetyp bzw. Betriebssystem) — eine Liste,
// nicht zwei. Die Datei ist ein UMD-Modul und ohne DOM ladbar (device-page.test.js tut dasselbe).
const { kindOf } = require("../public/device-page-ui.js");
const { isoWeek } = require("./deadline-digest");
const { alive } = require("./alive-customer");
const { SYSTEM } = require("@emha/stack-core/stack-scope");

// --- Reiner Teil ---------------------------------------------------------------------------------

const AGENT_KINDS = { pc: "Arbeitsplatz", notebook: "Notebook", server: "Server" };
// Der Typkatalog führt NAS/SAN unter „Server" (Symbol), einen Windows-Agenten tragen sie nicht.
const NO_AGENT_TYPE = /\b(nas|san)\b|storage|speicher/i;

function isAgentCapable(type, os) {
  if (NO_AGENT_TYPE.test(String(type || ""))) return false;
  return Object.prototype.hasOwnProperty.call(AGENT_KINDS, kindOf(type, os));
}
function kindWord(type, os) {
  return isAgentCapable(type, os) ? AGENT_KINDS[kindOf(type, os)] : "";
}

const MAX_INT = 2147483647;
// Geräteschlüssel wie in der Geräteakte: g<id> (general_devices) oder die nackte Zahl. r<id>
// (Schrankgerät) ist ein anderes Gerät aus einer anderen Tabelle und hat nie einen Agenten.
function parseDeviceKey(raw) {
  const s = String(raw ?? "").trim();
  const m = /^g?([1-9]\d{0,9})$/.exec(s);
  if (m && Number(m[1]) <= MAX_INT) return { id: Number(m[1]) };
  if (/^r[1-9]\d{0,9}$/.test(s)) return { error: "Schrankgeräte lassen sich nicht mit einem Agenten verknüpfen — bitte das Doku-Gerät wählen." };
  return { error: "Ungültiger Geräteschlüssel." };
}
function parseId(raw) {
  const s = String(raw ?? "").trim();
  return /^[1-9]\d{0,9}$/.test(s) && Number(s) <= MAX_INT ? Number(s) : null;
}

function normMac(v) {
  const hex = String(v || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  return hex.length === 12 && !/^0+$/.test(hex) && hex !== "FFFFFFFFFFFF" ? hex : "";
}
function macList(v) {
  return String(v || "").split(/[\s,;]+/).map(normMac).filter(Boolean);
}
// Hostname ohne Domäne („PC-Weber.musterbau.local" → „pcweber"), Schreibweise wie der Import.
function hostKeys(v) {
  const full = deviceMatch.normName(v);
  const first = deviceMatch.normName(String(v || "").split(".")[0]);
  return [...new Set([full, first].filter(Boolean))];
}

const REASONS = {
  serial: { word: "Seriennummer stimmt", strength: "hoch" },
  hostname: { word: "Hostname stimmt", strength: "mittel" },
  mac: { word: "MAC-Adresse stimmt", strength: "mittel" },
};
const SUGGESTION_MAX = 5;

// Vorschläge für einen Agenten aus den Doku-Geräten DESSELBEN Kunden (die Geräteliste darf mehr
// enthalten — fremde Kunden fallen hier heraus, nicht erst beim Aufrufer). takenBy: Gerät → der
// aktive Agent, der schon daran hängt (dann zeigt die Oberfläche „belegt" statt „Verknüpfen").
function suggestionsFor(agent, devices, { takenBy = new Map() } = {}) {
  const serial = deviceMatch.normIdentity(agent.serial);
  const hosts = hostKeys(agent.hostname);
  const macs = macList(agent.mac_address);
  const out = [];
  for (const d of devices || []) {
    if (d.customer_id !== agent.customer_id) continue;
    const reasons = [];
    if (serial && deviceMatch.normIdentity(d.serial) === serial) reasons.push("serial");
    const name = deviceMatch.normName(d.name);
    if (name && hosts.includes(name)) reasons.push("hostname");
    if (macs.length && macList(d.mac_adresse).some((m) => macs.includes(m))) reasons.push("mac");
    if (!reasons.length) continue;
    out.push({
      deviceId: d.id,
      deviceKey: `g${d.id}`,
      name: d.name,
      type: d.geraetetyp || "",
      location: d.location_name || "",
      strength: reasons.includes("serial") ? "hoch" : "mittel",
      reasons: reasons.map((r) => ({ field: r, word: REASONS[r].word })),
      takenBy: takenBy.get(d.id) || null,
    });
  }
  // Stärke, dann freie vor belegten Geräten (dort geht „Verknüpfen" nicht), dann mehr Gründe.
  out.sort((a, b) => (a.strength === b.strength ? 0 : a.strength === "hoch" ? -1 : 1)
    || Number(Boolean(a.takenBy)) - Number(Boolean(b.takenBy))
    || b.reasons.length - a.reasons.length
    || String(a.name).localeCompare(String(b.name), "de")
    || a.deviceId - b.deviceId);
  return out.slice(0, SUGGESTION_MAX);
}

// Abdeckung aus Gerätezeilen {geraetetyp, os, rmm_exempt, has_agent}. Ein Gerät mit aktivem Agenten
// zählt immer (auch eine alte Ausnahme verliert gegen den Agenten); sonst nur agentenfähige Geräte.
function coverageOf(rows) {
  let withAgent = 0;
  let exempt = 0;
  let orphaned = 0;
  for (const r of rows || []) {
    if (r.has_agent) { withAgent++; continue; }
    if (!isAgentCapable(r.geraetetyp, r.os)) continue;
    if (r.rmm_exempt) exempt++;
    else orphaned++;
  }
  return { withAgent, total: withAgent + exempt + orphaned, exempt, orphaned };
}

function coverageText(c) {
  const parts = [`${c.withAgent}/${c.total} ${c.total === 1 ? "Gerät" : "Geräte"}`];
  if (c.orphaned) parts.push(`${c.orphaned} ohne Agent`);
  if (c.exempt) parts.push(`${c.exempt} bewusst ohne`);
  if (!c.orphaned && !c.exempt) parts.push("vollständig");
  return parts.join(" · ");
}

// Typ eines neuen Doku-Geräts aus dem Agenten: ausdrückliche Rolle vor erkannter Rolle, dann der
// gemeldete Gerätetyp, zuletzt das Betriebssystem. Dieselben Wörter wie die Übernahme aus dem
// Softwarebestand (rmm-software-ui.js ADOPT_TYPES: PC, Notebook, Server).
const ROLE_TYPES = {
  "windows-workstation": "PC", "windows-notebook": "Notebook",
  "windows-server": "Server", "domain-controller": "Server", "terminal-server": "Server", "hyper-v-host": "Server",
};
function typeFromAgent(a) {
  for (const role of [a.role, a.detected_role]) {
    const r = String(role || "").trim();
    if (ROLE_TYPES[r]) return ROLE_TYPES[r];
  }
  const t = String(a.device_type || "").toLowerCase();
  if (/server/.test(t)) return "Server";
  if (/notebook|laptop/.test(t)) return "Notebook";
  if (/desktop|workstation|pc/.test(t)) return "PC";
  const os = String(a.os || "");
  if (/server/i.test(os)) return "Server";
  if (/windows/i.test(os)) return "PC";
  return "";
}

function weekKey(now = new Date()) {
  return isoWeek(now);
}

// Attention (Ops-Console): Kunde mit mehr als drei verwaisten Geräten → ein Eintrag „n Geräte ohne
// Agent", severity info. Der Wochenanteil im Schlüssel lässt einen quittierten Eintrag in der
// nächsten Woche wiederkommen, statt für immer zu verschwinden.
const ORPHAN_ATTENTION_MIN = 4;
function orphanAttention(countsByCustomer, { now = new Date(), link, customer }) {
  const week = weekKey(now);
  const items = [];
  for (const [localId, n] of countsByCustomer) {
    if (!(n >= ORPHAN_ATTENTION_MIN)) continue;
    const url = link(localId);
    const dedupeKey = `rmm-orphaned:${localId}:${week}`;
    items.push({
      id: `doku:${dedupeKey}`,
      dedupeKey,
      severity: "info",
      module: "doku",
      customer: customer(localId),
      object: { type: "Abgleich", label: `${n} Geräte ohne Agent`, url },
      problem: `${n} Geräte ohne Agent`,
      since: null,
      impact: "Keine Überwachung und keine Fernwartung auf diesen Geräten.",
      owner: null,
      ownerName: null,
      action: { label: "Abgleich öffnen", url },
      kind: "abgleich",
      dueAt: null,
    });
  }
  return items;
}

// --- Abfragen ------------------------------------------------------------------------------------

const CONTACT_SQL = (x) => `COALESCE(CASE WHEN ${x}.service_mode THEN ${x}.last_heartbeat_at ELSE ${x}.last_seen_at END, ${x}.last_seen_at)`;
const LIST_MAX = 1000;

// Kundenkreis (Rechte je Kunde): jede Abfrage hier nimmt `scope` als Pflichtargument — req.scope einer
// Anfrage oder SYSTEM für Dienstpfade/Läufe ohne Benutzer. Ohne Kundenkreis wird geworfen.
function needScope(scope, fn) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError(`${fn}: Kundenkreis fehlt (scope)`);
  return scope;
}

// Geräte mit dem, was die Abdeckung braucht. customerIds: null = alle lebenden (sichtbaren) Kunden.
async function loadCoverageRows(db, { customerIds = null, scope } = {}) {
  needScope(scope, "loadCoverageRows");
  const { rows } = await db.query(
    `SELECT gd.customer_id, gd.geraetetyp, gd.os, gd.rmm_exempt,
            EXISTS (SELECT 1 FROM rmm_agents a WHERE a.general_device_id = gd.id AND a.status IN ('active', 'quarantined')) AS has_agent
       FROM general_devices gd
      WHERE ${alive("gd.customer_id", scope)} AND ($1::int[] IS NULL OR gd.customer_id = ANY($1::int[]))`,
    [customerIds]);
  return rows;
}

// Nur Dienstpfad (/api/internal/*, Console-Fan-out — spätere Welle): rechnet ausdrücklich mit SYSTEM.
async function coverageForCustomer(db, customerId) {
  return coverageOf(await loadCoverageRows(db, { customerIds: [customerId], scope: SYSTEM }));
}

// Verwaiste Geräte je Kunde (lokale id → Anzahl), für die Attention-Liste.
// Nur Dienstpfad (/api/internal/*, Console-Fan-out — spätere Welle): rechnet ausdrücklich mit SYSTEM.
async function orphanCountsByCustomer(db) {
  const by = new Map();
  for (const r of await loadCoverageRows(db, { scope: SYSTEM })) {
    if (r.has_agent || r.rmm_exempt || !isAgentCapable(r.geraetetyp, r.os)) continue;
    by.set(r.customer_id, (by.get(r.customer_id) || 0) + 1);
  }
  return by;
}

// Doku-Geräte samt aktivem Agenten (falls einer daran hängt).
async function loadDevices(db, { customerIds = null, scope } = {}) {
  needScope(scope, "loadDevices");
  const { rows } = await db.query(
    `SELECT gd.id, gd.customer_id, c.name AS customer_name, gd.name, gd.geraetetyp, gd.os, gd.serial,
            gd.ip_adresse, gd.mac_adresse, gd.location_id, COALESCE(l.name, '') AS location_name,
            gd.rmm_exempt, gd.rmm_exempt_reason, gd.rmm_exempt_at, gd.last_seen_at,
            ag.id AS agent_id, ag.hostname AS agent_hostname, ag.status AS agent_status
       FROM general_devices gd
       JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
       LEFT JOIN locations l ON l.id = gd.location_id
       LEFT JOIN LATERAL (SELECT a.id, a.hostname, a.status FROM rmm_agents a
                           WHERE a.general_device_id = gd.id AND a.status IN ('active', 'quarantined')
                           ORDER BY (a.status = 'active') DESC, a.id DESC LIMIT 1) ag ON true
      WHERE ($1::int[] IS NULL OR gd.customer_id = ANY($1::int[])) AND ${scope.sql("gd.customer_id")}
      ORDER BY lower(c.name), lower(gd.name), gd.id`,
    [customerIds]);
  return rows;
}

const AGENT_COLS = `a.id, a.customer_id, c.name AS customer_name, a.hostname, a.status, a.os, a.serial, a.ip_address,
                    a.mac_address, a.device_type, a.role, a.detected_role, a.agent_version, a.location_id,
                    COALESCE(l.name, '') AS location_name, a.enrolled_at, ${CONTACT_SQL("a")} AS last_contact`;

async function loadUnlinkedAgents(db, { customerId = null, scope } = {}) {
  needScope(scope, "loadUnlinkedAgents");
  const { rows } = await db.query(
    `SELECT ${AGENT_COLS}
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE a.general_device_id IS NULL AND a.link_conflict_device_id IS NULL
        AND a.status = 'active' AND a.retired_at IS NULL
        AND ($1::int IS NULL OR a.customer_id = $1) AND ${scope.sql("a.customer_id")}
      ORDER BY lower(c.name), lower(a.hostname), a.id LIMIT ${LIST_MAX}`,
    [customerId]);
  return rows;
}

async function loadConflicts(db, { customerId = null, scope } = {}) {
  needScope(scope, "loadConflicts");
  const { rows } = await db.query(
    `SELECT ${AGENT_COLS}, a.link_conflict_device_id AS conflict_device_id, a.link_conflict_at,
            gd.name AS device_name, gd.geraetetyp AS device_type_doc, gd.os AS device_os, gd.serial AS device_serial,
            gd.ip_adresse AS device_ip, gd.mac_adresse AS device_mac, gd.last_seen_at AS device_last_seen,
            COALESCE(gl.name, '') AS device_location,
            o.id AS other_id, o.hostname AS other_hostname, o.status AS other_status, o.os AS other_os,
            o.serial AS other_serial, o.ip_address AS other_ip, o.mac_address AS other_mac,
            o.agent_version AS other_version, o.enrolled_at AS other_enrolled_at, o.last_contact AS other_last_contact
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       JOIN general_devices gd ON gd.id = a.link_conflict_device_id
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN locations gl ON gl.id = gd.location_id
       LEFT JOIN LATERAL (SELECT x.id, x.hostname, x.status, x.os, x.serial, x.ip_address, x.mac_address, x.agent_version,
                                 x.enrolled_at, ${CONTACT_SQL("x")} AS last_contact
                            FROM rmm_agents x
                           WHERE x.general_device_id = gd.id AND x.id <> a.id AND x.status IN ('active', 'quarantined')
                           ORDER BY (x.status = 'active') DESC, x.id DESC LIMIT 1) o ON true
      WHERE a.general_device_id IS NULL AND a.link_conflict_device_id IS NOT NULL
        AND a.status IN ('active', 'quarantined') AND a.retired_at IS NULL
        AND ($1::int IS NULL OR a.customer_id = $1) AND ${scope.sql("a.customer_id")} AND ${scope.sql("gd.customer_id")}
      ORDER BY a.link_conflict_at DESC NULLS LAST, a.id LIMIT ${LIST_MAX}`,
    [customerId]);
  return rows;
}

const pick = (r, keys) => Object.fromEntries(keys.map((k) => [k, r[k] ?? null]));
const iso = (v) => (v ? new Date(v).toISOString() : null);

// Alles für die Ansicht RMM › Abgleich in einem Aufruf. maySeeIdentity: Seriennummern der Agenten
// nur mit rmm.agent.link (Befund 5, wie die Agentenliste) — die Vorschlagswörter bleiben.
async function loadReconcile(db, { customerId = null, maySeeIdentity = false, scope } = {}) {
  needScope(scope, "loadReconcile");
  const [agents, conflicts] = await Promise.all([loadUnlinkedAgents(db, { customerId, scope }), loadConflicts(db, { customerId, scope })]);
  const customerIds = customerId ? [customerId] : null;
  const devices = await loadDevices(db, { customerIds, scope });
  const takenBy = new Map();
  for (const d of devices) if (d.agent_id) takenBy.set(d.id, { id: d.agent_id, hostname: d.agent_hostname, status: d.agent_status });
  const byCustomer = new Map();
  for (const d of devices) {
    if (!byCustomer.has(d.customer_id)) byCustomer.set(d.customer_id, []);
    byCustomer.get(d.customer_id).push(d);
  }
  const strip = (o, field) => { if (!maySeeIdentity) delete o[field]; return o; };

  const unlinked = agents.map((a) => strip({
    ...pick(a, ["id", "customer_id", "customer_name", "hostname", "status", "os", "serial", "ip_address", "mac_address",
      "device_type", "agent_version", "location_id", "location_name"]),
    enrolled_at: iso(a.enrolled_at),
    last_contact: iso(a.last_contact),
    newType: typeFromAgent(a),
    suggestions: suggestionsFor(a, byCustomer.get(a.customer_id) || [], { takenBy }),
  }, "serial"));

  const orphaned = [];
  const exempt = [];
  for (const d of devices) {
    if (d.agent_id || !isAgentCapable(d.geraetetyp, d.os)) continue;
    const row = {
      ...pick(d, ["id", "customer_id", "customer_name", "name", "geraetetyp", "os", "serial", "ip_adresse", "location_id", "location_name", "rmm_exempt_reason"]),
      key: `g${d.id}`,
      kind: kindWord(d.geraetetyp, d.os),
      last_seen_at: iso(d.last_seen_at),
      rmm_exempt_at: iso(d.rmm_exempt_at),
    };
    (d.rmm_exempt ? exempt : orphaned).push(row);
  }

  const conflictRows = conflicts.map((r) => ({
    agent: strip({
      ...pick(r, ["id", "customer_id", "customer_name", "hostname", "status", "os", "serial", "ip_address", "mac_address", "agent_version", "location_name"]),
      enrolled_at: iso(r.enrolled_at), last_contact: iso(r.last_contact),
    }, "serial"),
    device: {
      id: r.conflict_device_id, key: `g${r.conflict_device_id}`, name: r.device_name, geraetetyp: r.device_type_doc,
      os: r.device_os, serial: r.device_serial, ip_adresse: r.device_ip, mac_adresse: r.device_mac,
      location_name: r.device_location, last_seen_at: iso(r.device_last_seen),
    },
    current: r.other_id ? strip({
      id: r.other_id, hostname: r.other_hostname, status: r.other_status, os: r.other_os, serial: r.other_serial,
      ip_address: r.other_ip, mac_address: r.other_mac, agent_version: r.other_version,
      enrolled_at: iso(r.other_enrolled_at), last_contact: iso(r.other_last_contact),
    }, "serial") : null,
    since: iso(r.link_conflict_at),
  }));

  // Freie Doku-Geräte je Kunde (ohne aktiven Agenten) für „anderes Gerät wählen" — nur für die Kunden,
  // die in einer der beiden Agentenlisten vorkommen.
  const needed = new Set([...unlinked.map((a) => a.customer_id), ...conflictRows.map((c) => c.agent.customer_id)]);
  const freeDevices = {};
  for (const cid of needed) {
    freeDevices[cid] = (byCustomer.get(cid) || []).filter((d) => !d.agent_id)
      .map((d) => ({ id: d.id, key: `g${d.id}`, name: d.name, type: d.geraetetyp || "", location: d.location_name || "" }));
  }

  return {
    unlinked,
    orphaned,
    exempt,
    conflicts: conflictRows,
    freeDevices,
    counts: { unlinked: unlinked.length, orphaned: orphaned.length, exempt: exempt.length, conflicts: conflictRows.length },
    coverage: customerId ? coverageOf(devices.map((d) => ({ ...d, has_agent: Boolean(d.agent_id) }))) : null,
  };
}

module.exports = {
  AGENT_KINDS, ORPHAN_ATTENTION_MIN, SUGGESTION_MAX,
  isAgentCapable, kindWord, parseDeviceKey, parseId, normMac, macList, suggestionsFor, coverageOf, coverageText,
  typeFromAgent, weekKey, orphanAttention,
  loadCoverageRows, coverageForCustomer, orphanCountsByCustomer, loadDevices, loadUnlinkedAgents, loadConflicts, loadReconcile,
};
