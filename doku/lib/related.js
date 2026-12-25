// „Verknüpft" (Paket objektref, 2026-10-01): was doku zu einer Objektreferenz weiß, für
// GET /api/internal/related (Fan-out des Kundenstamms, customers/lib/console/related.js).
//
//   Kunde (emha:customers:customer:<central_id>) → Gerätezahl, offene Alarme (rmm.view), Standorte,
//                                                  Zugangsdaten NUR ALS ZAHL (doku.secrets)
//   Gerät (emha:doku:device:g<id>)               → Agent-Status als Wort (rmm.view), offene Alarme
//                                                  (rmm.view), Zugangsdaten NUR ALS ZAHL (doku.secrets):
//                                                  eigenes Kennwort + aktuelle BitLocker-/LAPS-Schlüssel
//   Schrankgerät r<id>, Ticket, alles andere      → nichts
//
// GEHEIMNISSE: die Zugangsdaten-Abfragen zählen nur (count(*)), sie lesen keine Spalte mit Inhalt,
// Namen, Anwendung oder Benutzer — „welche Systeme betreibt dieser Kunde" ist selbst schon eine
// Auskunft (Sicherheitsbericht 3.3). Rechte des Aufrufers: `permissionsOf(req)` (server.js) liefert
// die Rechtemenge oder null (kein Aufrufer, kein tool-doku) — dann antwortet die Route leer.
//
// Kein express (wie central-customers.js): eine gewöhnliche Middleware, ladbar ohne node_modules.
"use strict";

const { parseRelatedQuery, plural } = require("@emha/stack-core/object-ref");
const { secretMatches } = require("../central-customers");

const MAX_ITEMS = 5;
const ONLINE_MS = 60 * 60 * 1000; // dieselbe Schwelle wie die Offline-Kachel der Kundenakte (1 h)
const ALERT_TONES = { critical: "danger", warning: "warn" };
const ALERT_WORDS = { open: "offen", acknowledged: "quittiert" };
// Letzter Kontakt wie in central-customers.js (OFFLINE_CONTACT_SQL): Dienstmodus meldet sich per
// Heartbeat, sonst zählt der letzte Datenupload.
const CONTACT_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";

function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function deepFor(domain, centralId) {
  return (hash, device) => `https://doku.${domain}/?customer=${encodeURIComponent(centralId)}${device ? `&device=${encodeURIComponent(device)}` : ""}#${hash}`;
}

function alertsGroup(rows, url) {
  if (!rows.length) return null;
  const total = Number(rows[0].total) || rows.length;
  return {
    key: "alerts", title: "Offene Alarme", count: total,
    summary: plural(total, "offener Alarm", "offene Alarme"),
    items: rows.slice(0, MAX_ITEMS).map((a) => ({
      title: a.device_name ? `${a.device_name}: ${a.title}` : a.title,
      url,
      state: ALERT_WORDS[a.status] || a.status,
      tone: ALERT_TONES[a.severity] || "info",
      when: iso(a.opened_at),
    })),
    moreUrl: url,
  };
}

function credentialsGroup(n, url) {
  if (!(n > 0)) return null;
  return { key: "credentials", title: "Zugänge", count: n, summary: "Zugänge vorhanden", detail: `${n} vorhanden`, items: [], moreUrl: url };
}

function agentWord(agent, now) {
  if (agent.status === "quarantined") return { state: "Quarantäne", tone: "warn" };
  if (!agent.last_contact) return { state: "noch nie gemeldet", tone: "warn" };
  return now - new Date(agent.last_contact).getTime() <= ONLINE_MS ? { state: "online", tone: "ok" } : { state: "offline", tone: "danger" };
}

const ALERT_SQL = (where) =>
  `SELECT id, title, device_name, severity, status, opened_at, count(*) OVER () AS total
     FROM rmm_alerts WHERE ${where} AND status IN ('open', 'acknowledged')
    ORDER BY opened_at DESC LIMIT ${MAX_ITEMS}`;

async function forCustomer(pool, centralId, { domain, perms, scope }) {
  const { rows: found } = await pool.query(
    "SELECT id, central_id FROM customers WHERE central_id = $1 AND deleted_at IS NULL AND active IS NOT FALSE",
    [centralId]
  );
  if (!found.length) return [];
  const id = found[0].id;
  // Kundenkreis des Aufrufers (P6): fremder Kunde wie unbekannter.
  if (scope && !scope.has(id)) return [];
  const deep = deepFor(domain, centralId);
  const [devices, locations, alerts, creds] = await Promise.all([
    // Dieselbe Zählweise wie die Kachel „Geräte" (central-customers.js buildSummary): ein
    // verknüpftes Schrankgerät zählt nur einmal.
    pool.query(
      `SELECT (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) +
              (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id
                WHERE r.customer_id = $1 AND NOT d.planned
                  AND NOT EXISTS (SELECT 1 FROM general_devices gd2 WHERE gd2.customer_id = $1 AND gd2.linked_device_id = d.id::text)) AS n_devices`,
      [id]
    ),
    pool.query(`SELECT id, name, count(*) OVER () AS total FROM locations WHERE customer_id = $1 ORDER BY name LIMIT ${MAX_ITEMS}`, [id]),
    perms.has("rmm.view") ? pool.query(ALERT_SQL("customer_id = $1"), [id]) : null,
    perms.has("doku.secrets") ? pool.query("SELECT count(*)::int AS n FROM access_credentials WHERE customer_id = $1", [id]) : null,
  ]);
  const groups = [];
  const n = devices.rows[0] ? Number(devices.rows[0].n_devices) || 0 : 0;
  if (n) groups.push({ key: "devices", title: "Geräte", count: n, summary: plural(n, "Gerät", "Geräte"), items: [], moreUrl: deep("/geraete") });
  const a = alerts && alertsGroup(alerts.rows, deep("/alarme"));
  if (a) groups.push(a);
  if (locations.rows.length) {
    const total = Number(locations.rows[0].total) || locations.rows.length;
    groups.push({
      key: "locations", title: "Standorte", count: total, summary: plural(total, "Standort", "Standorte"),
      items: locations.rows.map((l) => ({ ref: `emha:doku:location:${l.id}`, title: l.name, url: deep("/kunde") })),
      moreUrl: deep("/kunde"),
    });
  }
  const c = creds && credentialsGroup(Number(creds.rows[0] && creds.rows[0].n) || 0, deep("/zugangsdaten"));
  if (c) groups.push(c);
  return groups;
}

async function forDevice(pool, key, customer, { domain, perms, now, scope }) {
  if (!key.startsWith("g")) return []; // Schrankgeräte haben weder Agent noch Alarme noch Passwort
  if (!perms.has("rmm.view") && !perms.has("doku.secrets")) return [];
  const deviceId = Number(key.slice(1));
  const { rows: found } = await pool.query(
    `SELECT gd.id, gd.name, (gd.passwort <> '') AS has_pw, gd.customer_id, c.central_id
       FROM general_devices gd JOIN customers c ON c.id = gd.customer_id
      WHERE gd.id = $1 AND c.deleted_at IS NULL AND c.active IS NOT FALSE`,
    [deviceId]
  );
  const device = found[0];
  if (!device || !device.central_id || (customer && customer !== device.central_id)) return [];
  if (scope && !scope.has(device.customer_id)) return [];
  const deep = deepFor(domain, device.central_id);
  const page = deep("/geraet", key);
  const rmm = perms.has("rmm.view");
  const [agents, alerts, secrets] = await Promise.all([
    rmm ? pool.query(`SELECT a.id, a.hostname, a.status, ${CONTACT_SQL} AS last_contact FROM rmm_agents a WHERE a.general_device_id = $1 AND a.status <> 'revoked' ORDER BY last_contact DESC NULLS LAST LIMIT 3`, [deviceId]) : null,
    rmm ? pool.query(ALERT_SQL("general_device_id = $1"), [deviceId]) : null,
    perms.has("doku.secrets")
      ? pool.query("SELECT count(*)::int AS n FROM rmm_device_secrets s JOIN rmm_agents a ON a.id = s.agent_id WHERE a.general_device_id = $1 AND s.state = 'current'", [deviceId])
      : null,
  ]);
  const groups = [];
  if (agents && agents.rows.length) {
    const items = agents.rows.map((ag) => ({ title: ag.hostname || `Agent ${ag.id}`, url: page, ...agentWord(ag, now), when: iso(ag.last_contact) }));
    const first = items[0].state;
    const summary = first === "Quarantäne" ? "Agent in Quarantäne" : `Agent ${first}`;
    groups.push({ key: "agent", title: "Agent", count: items.length, summary, items, moreUrl: page });
  }
  const a = alerts && alertsGroup(alerts.rows, deep("/alarme"));
  if (a) groups.push(a);
  if (secrets) {
    const n = (device.has_pw ? 1 : 0) + (Number(secrets.rows[0] && secrets.rows[0].n) || 0);
    const c = credentialsGroup(n, page);
    if (c) groups.push(c);
  }
  return groups;
}

// scope: Kundenkreis des Aufrufers (stack-scope) oder null (ungefiltert).
async function buildRelated(pool, query, { domain = "localhost", perms = new Set(), now = Date.now(), scope = null } = {}) {
  const ref = query.ref;
  if (ref.app === "customers" && ref.type === "customer") return forCustomer(pool, ref.id, { domain, perms, scope });
  if (ref.app === "doku" && ref.type === "device") return forDevice(pool, ref.id, query.customer, { domain, perms, now, scope });
  return [];
}

// Eingehängt unter /api/internal/related VOR der App-eigenen Sperre (wie die übrigen Console-
// Endpunkte, server.js), geprüft wird ein Dienst-Token von customers — sonst 404.
// scopeOf(req) → Promise<Scope|null> (P6): Kundenkreis des genannten Aufrufers; ein Kunde/Gerät
// außerhalb antwortet wie ein unbekanntes (leere Gruppen).
function relatedRouter({ getPool, domain, permissionsOf, scopeOf = null }) {
  return function relatedMiddleware(req, res, next) {
    if (req.method !== "GET" || (req.path !== "/" && req.path !== "")) return next();
    if (!secretMatches(req, ["customers"])) return res.status(404).end();
    const query = parseRelatedQuery(req.query);
    if (!query.ok) return res.status(400).json({ error: query.error });
    Promise.resolve(permissionsOf(req))
      .then(async (perms) => (perms ? buildRelated(getPool(), query, { domain, perms, scope: scopeOf ? await scopeOf(req) : null }) : []))
      .then((groups) => res.json({ groups }))
      .catch(next);
  };
}

module.exports = { buildRelated, relatedRouter, agentWord, ONLINE_MS };
