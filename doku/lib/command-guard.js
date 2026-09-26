// Notaus in Stufen und Neustart-Bremse (Tiefen-Audit A8, P1-2; Szenarien 15 und 18).
//
// Notaus — zwei Schalter, beide Feature Flags mit Veto (feature-flags.js, killSwitch), je global,
// Kunde, Standort oder Gerät:
//   agent_commands      AUS = „alles anhalten". Zugestellt wird trotzdem, was ein laufendes
//                       Amok-Skript beenden hilft: PROCESS_LIST (die PID finden) und PROCESS_KILL.
//                       Vorher blockierte der Notaus genau dieses Gegenmittel.
//   automation_commands AUS = „nur Skripte und Automatik anhalten": keine Skripte (Bibliothek,
//                       PowerShell, cmd) und nichts, was Jobs, Checks, Automatik, Patchverwaltung,
//                       Onboarding oder die Neustart-Steuerung angelegt haben. Werkzeuge bleiben.
//                       Neue Automatik-Befehle werden gar nicht erst angelegt (Zeitpläne laufen
//                       sonst weiter und erzeugen Befehle, die dann verfallen).
// Ausgewertet im AUSLIEFERPFAD (agent-api.js): was vor dem Umlegen in der Warteschlange stand,
// bleibt dort liegen und geht nach dem Zurücklegen weiter.
//
// Offen (Agent 2.7): ein CANCEL_COMMAND, das den Prozessbaum eines laufenden Befehls beendet. Bis
// dahin ist PROCESS_KILL auf die PID des Skripts der Weg.
//
// Neustart-Bremse — REBOOT/SHUTDOWN zählen je Kunde UND global, offen oder in den letzten
// POWER_WINDOW_MINUTES angelegt (vorher: nur offene, nur je Kunde — „alle Geräte" × 50 Kunden
// waren 1.000 Neustarts auf einmal).
const featureFlags = require("../feature-flags");
const policyStore = require("../policy-store");

const ALWAYS_DELIVER = ["PROCESS_LIST", "PROCESS_KILL"];
const SCRIPT_TYPES = ["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD"];
const AUTOMATION_SOURCES = ["job", "check", "automation", "patch", "onboarding", "reboot"];

const POWER_TYPES = ["REBOOT", "SHUTDOWN"];
const POWER_WINDOW_MINUTES = 30;
const POWER_PER_CUSTOMER = 20;
const POWER_GLOBAL = 100;
// Massenaktion REBOOT/SHUTDOWN: mehr Ziele nur mit dem Recht rmm.mass.unlimited.
const MASS_POWER_MAX = 100;
const MASS_POWER_DELAY_DEFAULT = 5;
const MASS_POWER_DELAY_MAX = 60;
const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);

function ctxOf(agent) {
  return { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
}

// { all, scripts } — true heißt „angehalten". Eine Abfrage für beide Schalter: der Heartbeat
// kommt bei 3.000 Agenten 3.000-mal pro Minute.
const HALT_FLAGS = ["agent_commands", "automation_commands"];
async function haltState(db, agent) {
  const ctx = ctxOf(agent);
  const { rows } = await db.query(
    `SELECT flag, scope, scope_id, enabled FROM rmm_feature_flags WHERE flag = ANY($1::text[])`, [HALT_FLAGS]);
  const on = (flag) => {
    const def = featureFlags.FLAGS[flag];
    return featureFlags.resolve(rows.filter((r) => r.flag === flag), ctx,
      { fallback: def.defaultEnabled === true, veto: def.killSwitch === true });
  };
  return { all: !on("agent_commands"), scripts: !on("automation_commands") };
}

// Rein: darf dieser Befehl bei diesem Notaus-Stand zugestellt werden?
function isDeliverable(cmd, state, now = new Date()) {
  if (cmd.not_before && new Date(cmd.not_before) > now) return false;
  if (state.all && !ALWAYS_DELIVER.includes(cmd.type)) return false;
  if (state.scripts && (SCRIPT_TYPES.includes(cmd.type) || AUTOMATION_SOURCES.includes(cmd.source))) return false;
  return true;
}

// Dieselbe Regel als SQL-Bedingung für das Zustell-UPDATE. first = Nummer des ersten freien
// Platzhalters. Liefert { sql, params }.
function deliverableSql(state, first) {
  const parts = ["(not_before IS NULL OR not_before <= now())"];
  const params = [];
  if (state.all) {
    params.push(ALWAYS_DELIVER);
    parts.push(`type = ANY($${first + params.length - 1}::text[])`);
  }
  if (state.scripts) {
    params.push(SCRIPT_TYPES, AUTOMATION_SOURCES);
    parts.push(`NOT (type = ANY($${first + params.length - 2}::text[]) OR source = ANY($${first + params.length - 1}::text[]))`);
  }
  return { sql: parts.join(" AND "), params };
}

// Beim Anlegen: Automatik bei Stufe „Skripte" gar nicht erst einreihen. Liefert Grund oder null.
function creationRefusal(state, { source }) {
  if (state.scripts && AUTOMATION_SOURCES.includes(source)) {
    return "Automatik ist angehalten (Notaus-Stufe „Skripte und Automatik“).";
  }
  return null;
}

// --- Neustart-Bremse ---------------------------------------------------------------------------

const POWER_USAGE_SQL = `
  SELECT customer_id, count(*)::int AS n FROM rmm_commands
   WHERE type IN ('REBOOT', 'SHUTDOWN') AND status <> 'cancelled'
     AND (status IN ('queued', 'delivered', 'running') OR created_at > now() - ($1 || ' minutes')::interval)
   GROUP BY customer_id`;

// { global, byCustomer: Map<customerId, n> }
async function powerUsage(db) {
  const { rows } = await db.query(POWER_USAGE_SQL, [String(POWER_WINDOW_MINUTES)]);
  const byCustomer = new Map(rows.map((r) => [r.customer_id, r.n]));
  return { global: rows.reduce((s, r) => s + r.n, 0), byCustomer };
}

// Ein einzelner Neustart: Grund oder null.
async function powerBrake(db, customerId) {
  const u = await powerUsage(db);
  if ((u.byCustomer.get(customerId) || 0) >= POWER_PER_CUSTOMER) {
    return `Zu viele Neustarts für diesen Kunden (höchstens ${POWER_PER_CUSTOMER} in ${POWER_WINDOW_MINUTES} min, Massenschaden-Bremse).`;
  }
  if (u.global >= POWER_GLOBAL) {
    return `Zu viele Neustarts insgesamt (höchstens ${POWER_GLOBAL} in ${POWER_WINDOW_MINUTES} min über alle Kunden, Massenschaden-Bremse).`;
  }
  return null;
}

// Rein: passt eine Massenaktion in die Bremse? agents: Zielzeilen, usage: powerUsage().
// Liefert { ok, customers: [{customerId, planned, used, free}], global: {planned, used, free} }.
function planPower(agents, usage) {
  const planned = new Map();
  for (const a of agents) planned.set(a.customer_id, (planned.get(a.customer_id) || 0) + 1);
  const customers = [...planned].map(([customerId, n]) => {
    const used = usage.byCustomer.get(customerId) || 0;
    return { customerId, planned: n, used, free: Math.max(0, POWER_PER_CUSTOMER - used) };
  }).filter((c) => c.planned > c.free);
  const global = { planned: agents.length, used: usage.global, free: Math.max(0, POWER_GLOBAL - usage.global) };
  return { ok: customers.length === 0 && global.planned <= global.free, customers, global };
}

function isServerAgent(agent) {
  return SERVER_ROLES.has(policyStore.roleOf(agent));
}

// Geschäftszeit (Hinweis, keine Sperre): Mo–Fr 7–18 Uhr deutscher Zeit.
function businessHours(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  return !["Sat", "Sun"].includes(parts.weekday) && hour >= 7 && hour < 18;
}

module.exports = {
  ALWAYS_DELIVER, SCRIPT_TYPES, AUTOMATION_SOURCES, POWER_TYPES,
  POWER_WINDOW_MINUTES, POWER_PER_CUSTOMER, POWER_GLOBAL, MASS_POWER_MAX, MASS_POWER_DELAY_DEFAULT, MASS_POWER_DELAY_MAX,
  haltState, isDeliverable, deliverableSql, creationRefusal,
  powerUsage, powerBrake, planPower, isServerAgent, businessHours,
};
