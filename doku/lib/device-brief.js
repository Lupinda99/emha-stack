// Gerätekarte für die Ticketakte (Paket rmm-im-ticket, D4): GET /api/internal/devices/:key/brief.
//
// tickets zeigt in der rechten Spalte der Ticketakte den Zustand des Geräts und lässt aus dem
// Ticket heraus in doku handeln (Fernzugriff, Neustart, Skript). Diese Route liefert dafür die
// Kurzfassung eines Geräts — gelesen wird nur, geschaltet wird in doku mit eigener Sitzung.
//
// Absender nur tickets (Dienst-Token, Allowlist). Der Nutzer
// des Tickets kommt als ?user= mit, seine Gruppen als X-Console-Groups; die Rechtemenge rechnet
// server.js (briefPermissionSet) wie beim Verknüpft-Chip. Was darin steht, bestimmt die Antwort:
//   - kein Aufrufer / kein tool-doku  → `{}` (ohne eine einzige Abfrage)
//   - Gerät, Typ, Kunde, Standort     → jeder doku-Nutzer
//   - Agent, Alarme, Aktivitäten, Neustart, Knöpfe, Gesundheitsscore (D1) → nur mit rmm.view
//   - Zugangsdaten nur als ZAHL       → nur mit doku.secrets (wie lib/related.js)
// Nie ein Geheimnis: die Zugangsdaten-Abfrage zählt nur (count(*)), das Gerätekennwort wird nur auf
// Vorhandensein verglichen, Agent-Kennungen (Hash, GUID, Seriennummer, MAC) stehen in keiner Abfrage.
//
// Kein express (wie lib/related.js): eine gewöhnliche Middleware, ladbar ohne node_modules.
"use strict";

const { secretMatches } = require("../central-customers");
// Dienstpfad (Gerätekarte für tickets): Kundenkreis des genannten Benutzers (?user=, P6). Liegt der Kunde
// des Geräts außerhalb, ist die Antwort `{}` wie bei einem unbekannten Gerät. Ohne Kreis (Tests, alte
// Verdrahtung) SYSTEM.
const { SYSTEM } = require("@emha/stack-core/stack-scope");

const KEY_RE = /^[gr][1-9]\d{0,9}$/;
const ACTIVITY_LIMIT = 5;
const ALERT_LIMIT = 5;
const SEVERITY_WORDS = { critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Info" };
const ALERT_STATE_WORDS = { open: "offen", acknowledged: "quittiert" };

// Nur feste Textbausteine; aus der Anfrage kommt allein die Zahl als Platzhalter $1.
const GENERAL_SQL = `
  SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind, NULLIF(btrim(gd.os), '') AS os,
         NULLIF(btrim(gd.ip_adresse), '') AS ip, COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
         (gd.passwort <> '') AS has_pw,
         c.id AS customer_id, c.name AS customer_name, c.central_id
    FROM general_devices gd
    JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL AND c.active IS NOT FALSE
    LEFT JOIN locations l ON l.id = gd.location_id
   WHERE gd.id = $1`;

const RACK_SQL = `
  SELECT d.id, d.name, COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind, COALESCE(l.name, '') AS location, r.name AS rack_name,
         c.id AS customer_id, c.name AS customer_name, c.central_id
    FROM devices d JOIN racks r ON r.id = d.rack_id
    JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL AND c.active IS NOT FALSE
    LEFT JOIN locations l ON l.id = r.location_id
   WHERE d.id = $1`;

// Letzter Kontakt wie in lib/rmm-fleet.js: im Dienstmodus zählt der Heartbeat, sonst der letzte Upload.
const AGENT_SQL = `
  SELECT a.id, a.hostname, a.status, NULLIF(btrim(a.os), '') AS os, NULLIF(btrim(a.ip_address), '') AS ip_address,
         a.agent_version, a.heartbeat_state, a.approval_pending_at,
         COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) AS seen
    FROM rmm_agents a
   WHERE a.general_device_id = $1 AND a.status NOT IN ('revoked', 'disabled') AND a.retired_at IS NULL
   ORDER BY seen DESC NULLS LAST, a.id DESC LIMIT 1`;

const METRICS_SQL = `
  SELECT pending_reboot FROM rmm_device_metrics WHERE general_device_id = $1 ORDER BY collected_at DESC LIMIT 1`;

const ALERTS_SQL = `
  SELECT id, title, severity, status, opened_at, count(*) OVER ()::int AS total
    FROM rmm_alerts WHERE general_device_id = $1 AND status IN ('open', 'acknowledged')
   ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, opened_at DESC
   LIMIT ${ALERT_LIMIT}`;

// BitLocker-/LAPS-Schlüssel des Geräts: nur die Zahl der aktuellen, keine Spalte mit Inhalt.
const SECRET_COUNT_SQL = `
  SELECT count(*)::int AS n FROM rmm_device_secrets s
    JOIN rmm_agents a ON a.id = s.agent_id
   WHERE a.general_device_id = $1 AND s.state = 'current'`;

const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// Zustand des Agenten als Wort; `online` ist nur im ersten Fall wahr. Schwellen wie das Geräte-
// Lagebild (rmm-fleet.classify): bis 10 Minuten online, bis 30 verzögert, danach offline.
function agentWord(agent, now = Date.now()) {
  if (agent.status === "quarantined") return { state: "quarantined", word: "Quarantäne", online: false };
  if (agent.approval_pending_at) return { state: "pending", word: "wartet auf Freigabe", online: false };
  if (!agent.seen) return { state: "never", word: "noch nie gemeldet", online: false };
  const c = require("./rmm-fleet").classify({ seen: agent.seen }, now);
  if (c.online) return { state: "online", word: "online", online: true };
  if (c.state === "offline") return { state: "offline", word: "offline", online: false };
  return { state: "delayed", word: "verzögert", online: false };
}

// Befehle, Updates und Fernsitzungen des einen Geräts (nicht Alarme — die stehen eigens da —, nicht
// den Doku-Verlauf), jeweils die fünf neuesten; der Aufrufer mischt und kürzt. Der Datenzugriff ist
// der der RMM-Aktivitätsliste (lib/rmm-overview-data.js), nicht eine zweite Fassung davon.
async function activityFor(pool, { customerId, deviceId, kk = SYSTEM }, { overview } = {}) {
  const o = overview || require("./rmm-overview-data");
  const { scope, notFound } = await o.resolveScope(pool, { customerId, device: { kind: "g", id: deviceId } }, kk || SYSTEM);
  if (notFound || !scope) return [];
  const lists = await Promise.all(["commands", "updates", "remote"].map((kind) =>
    o.loadActivity(pool, scope, { customerId, device: { kind: "g", id: deviceId }, limit: ACTIVITY_LIMIT, kind, days: null, before: null }, { canChanges: false })
  ));
  return lists.flatMap((l) => (l && Array.isArray(l.rows) ? l.rows : []));
}

// Gesundheitsscore (Paket D1) des Agenten, live gerechnet wie auf der Geräteseite
// (lib/health-score-store.js computeLive). null: kein Wert (Agent wartet, gesperrt, widerrufen).
async function healthFor(pool, { agentId, now = Date.now() }) {
  const [live] = await require("./health-score-store").computeLive(pool, { agentIds: [agentId], now });
  return live && Number.isInteger(live.score) ? live : null;
}

const when = (row) => Date.parse(row.at) || 0;

// key: g<id> | r<id>. perms: Set der Rechte des Aufrufers oder null (→ `{}`).
// scope: Kundenkreis des Benutzers (stack-scope) oder null (ungefiltert).
async function buildBrief(pool, key, { perms, customer = null, now = Date.now(), activityOf = activityFor, healthOf = healthFor, scope = null } = {}) {
  if (!(perms instanceof Set) || !KEY_RE.test(String(key || ""))) return {};
  const general = key[0] === "g";
  const id = Number(key.slice(1));
  const found = (await pool.query(general ? GENERAL_SQL : RACK_SQL, [id])).rows[0];
  if (!found) return {};
  if (customer && found.central_id !== customer) return {};
  if (scope && !scope.has(found.customer_id)) return {};

  const rmm = general && perms.has("rmm.view");
  const secrets = general && perms.has("doku.secrets");
  const [agentRes, metricsRes, alertsRes, secretsRes, activity] = await Promise.all([
    rmm ? pool.query(AGENT_SQL, [id]) : null,
    rmm ? pool.query(METRICS_SQL, [id]) : null,
    rmm ? pool.query(ALERTS_SQL, [id]) : null,
    secrets ? pool.query(SECRET_COUNT_SQL, [id]) : null,
    rmm ? Promise.resolve().then(() => activityOf(pool, { customerId: found.customer_id, deviceId: id, kk: scope || SYSTEM })).catch(() => []) : null,
  ]);

  const agent = agentRes && agentRes.rows[0] ? agentRes.rows[0] : null;
  const out = {
    key,
    name: found.name,
    kind: found.kind || "",
    os: (agent && agent.os) || (general ? found.os : "") || "",
    ip: (agent && agent.ip_address) || (general ? found.ip : "") || "",
    customer: { centralId: found.central_id || null, name: found.customer_name },
    location: found.location || (general ? "" : found.rack_name || ""),
    agent: null,
    can: { remote: false, reboot: false, script: false },
  };

  if (rmm) {
    if (agent) {
      const w = agentWord(agent, now);
      out.agent = { word: w.word, state: w.state, online: w.online, hostname: agent.hostname || "", version: agent.agent_version || "", lastContactAt: iso(agent.seen) };
      const metric = metricsRes && metricsRes.rows[0];
      out.pendingReboot = (metric && metric.pending_reboot === true) || agent.heartbeat_state === "pending_reboot";
      out.can = { remote: perms.has("rmm.remote.desktop"), reboot: perms.has("rmm.command.reboot"), script: perms.has("rmm.script.run") };
      // Zahl und Wort der Stufe; scheitert die Rechnung, fehlt nur diese Zeile der Karte.
      const health = await Promise.resolve().then(() => healthOf(pool, { agentId: agent.id, now })).catch(() => null);
      if (health && Number.isInteger(health.score)) out.health = { score: health.score, label: health.word || "", level: health.level || null };
    } else {
      out.pendingReboot = null;
    }
    const alerts = alertsRes ? alertsRes.rows : [];
    out.alerts = {
      total: alerts.length ? Number(alerts[0].total) || alerts.length : 0,
      items: alerts.slice(0, ALERT_LIMIT).map((a) => ({
        id: a.id, severity: a.severity, severityWord: SEVERITY_WORDS[a.severity] || "Info", title: String(a.title || "").slice(0, 200),
        since: iso(a.opened_at), state: ALERT_STATE_WORDS[a.status] || a.status,
      })),
    };
    out.activity = (Array.isArray(activity) ? activity : [])
      .filter((r) => r && r.at && r.title)
      .sort((a, b) => when(b) - when(a))
      .slice(0, ACTIVITY_LIMIT)
      .map((r) => ({ at: r.at, title: String(r.title).slice(0, 200) }));
  }
  if (secrets) {
    const n = (found.has_pw ? 1 : 0) + (secretsRes && secretsRes.rows[0] ? Number(secretsRes.rows[0].n) || 0 : 0);
    if (n > 0) out.credentials = { count: n };
  }
  return out;
}

// Eingehängt unter /api/internal/devices VOR der App-eigenen Sperre (server.js), wie die übrigen
// Dienst-Endpunkte: Dienst-Token von tickets, sonst 404.
// permissionsOf(req) → Promise<Set|null>; ?customer= (zentrale Kundenkennung) bindet das Gerät an den
// Kunden des Tickets, passt es nicht, ist die Antwort `{}`.
// scopeOf(req) → Promise<Scope|null> (P6): Kundenkreis des Benutzers aus ?user=.
function briefRouter({ getPool, permissionsOf, activityOf, healthOf, scopeOf = null }) {
  return function briefMiddleware(req, res, next) {
    if (req.method !== "GET") return next();
    const m = /^\/([^/]+)\/brief\/?$/.exec(req.path || "");
    if (!m) return next();
    if (!secretMatches(req, ["tickets"])) return res.status(404).end();
    if (!KEY_RE.test(m[1])) return res.status(400).json({ error: "Ungültiger Geräteschlüssel." });
    const customer = req.query && req.query.customer ? String(req.query.customer).trim().slice(0, 64) : null;
    Promise.resolve(permissionsOf(req))
      .then(async (perms) => buildBrief(getPool(), m[1], {
        perms, customer, activityOf: activityOf || undefined, healthOf: healthOf || undefined,
        // Ohne Rechtemenge (kein Aufrufer) gibt es ohnehin `{}` — dann auch keinen Abruf des Kreises.
        scope: perms && scopeOf ? await scopeOf(req) : null,
      }))
      .then((brief) => {
        res.set("Cache-Control", "no-store");
        res.json(brief);
      })
      .catch(next);
  };
}

module.exports = { buildBrief, briefRouter, activityFor, healthFor, agentWord, KEY_RE };
