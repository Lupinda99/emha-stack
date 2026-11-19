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
// bleibt dort liegen und geht nach dem Zurücklegen weiter. Dasselbe gilt für einen offenen
// Vorfall am Gerät (deliveryState, Re-Audit R1 N3): Automatik bleibt liegen, der Vorfall nicht.
//
// Seit Agent 2.7: CANCEL_COMMAND beendet den Prozessbaum eines laufenden Befehls (ALWAYS_DELIVER).
//
// Neustart-Bremse — REBOOT/SHUTDOWN zählen je Kunde UND global, offen oder in den letzten
// POWER_WINDOW_MINUTES angelegt (vorher: nur offene, nur je Kunde — „alle Geräte" × 50 Kunden
// waren 1.000 Neustarts auf einmal).
const BC = require("@emha/stack-core/business-calendar");
const featureFlags = require("../feature-flags");
const policyStore = require("../rmm/policy-store");

// CANCEL_COMMAND (Agent 2.7): einen laufenden Befehl samt Prozessbaum beenden — das eigentliche
// Gegenmittel. Wird nur an Agenten ab 2.7 angelegt (minAgent), älteren fehlt es also nie.
// REMOTE_RESET (Agent 2.7.4): offene Fernsteuerungs-Sitzungen trennen — nimmt nur Zugriff weg und
// ist beim Notaus und in der Quarantäne genau das, was passieren soll (EMERGENCY_TYPES).
const EMERGENCY_TYPES = ["REMOTE_RESET"];
const ALWAYS_DELIVER = ["PROCESS_LIST", "PROCESS_KILL", "CANCEL_COMMAND", ...EMERGENCY_TYPES];
// TERMINAL_OPEN (Review M2): eine interaktive Shell ist ein Skript in Raten.
const SCRIPT_TYPES = ["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD", "TERMINAL_OPEN"];
// Alles, was ohne Menschen entsteht. Gemeinsame Liste für die Notaus-Stufe „Skripte und Automatik"
// (P1-2) und den Vorfall-Modus (P1-1, command-queue.js: Automatik je Gerät angehalten).
// inventory = Softwarebestand (software-inventory.js).
const AUTOMATION_SOURCES = ["job", "check", "automation", "patch", "onboarding", "reboot", "inventory"];
// Vorfall-Befehle (Isolieren, Aufheben, Beweise; source 'incident', nur über incident-routes.js
// mit dem Recht rmm.incident anlegbar) sind die Notfall-Ausnahme wie PROCESS_KILL: der Notaus —
// ganz oder „nur Skripte" — darf das Eindämmen eines Vorfalls nicht blockieren (Review M5).
const INCIDENT_SOURCE = "incident";

const POWER_TYPES = ["REBOOT", "SHUTDOWN"];
// Review M1: PATCH_INSTALL mit Neustart direkt danach („window") oder nach Frist erzwungen zählt
// ebenfalls als Neustart — Bremse und Hürden der Massenaktion gelten genauso.
const POWER_REBOOT_MODES = ["window", "force_after_deadline"];
// Dieselbe Bedingung als SQL (auch das Prädikat des Index idx_commands_power, Migration 042).
const POWER_SQL = `(type IN ('REBOOT', 'SHUTDOWN') OR (type = 'PATCH_INSTALL' AND params->>'reboot' IN ('window', 'force_after_deadline')))`;
const POWER_LOCK = 7761;
const POWER_WINDOW_MINUTES = 30;
const POWER_PER_CUSTOMER = 20;
const POWER_GLOBAL = 100;
// Massenaktion REBOOT/SHUTDOWN: mehr Ziele nur mit dem Recht rmm.mass.unlimited.
const MASS_POWER_MAX = 100;
const MASS_POWER_DELAY_DEFAULT = 5;
const MASS_POWER_DELAY_MAX = 60;
const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);

function isPowerCommand(type, params) {
  return POWER_TYPES.includes(type) || (type === "PATCH_INSTALL" && !!params && POWER_REBOOT_MODES.includes(params.reboot));
}

// Gilt die Bremse für diesen Befehl? Die Wartungsfenster der Patchverwaltung (source 'patch') werden
// mitgezählt, aber nicht angehalten: ein Nachtfenster für 3.000 Geräte schaffte sonst global nur
// 100 Geräte je 30 min. Ihre Staffelung gehört zur Patch-Notbremse (P1-3).
function brakeApplies(type, params, source) {
  return isPowerCommand(type, params) && source !== "patch";
}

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

// Zustell-Stand eines Agenten: Notaus-Stufen (haltState) plus offener Vorfall mit angehaltener
// Automatik am Gerät (Re-Audit R1, N3). Vorher hielt der Vorfall die Automatik nur beim ANLEGEN
// an (command-queue.js): schon eingereihte Job-Schritte, PATCH_INSTALL eines Wartungsfensters und
// Massen-Neustarts mit Vorlauf gingen trotzdem an das isolierte Gerät — ein Neustart vernichtet
// dabei flüchtige Beweise. { all, scripts, incident }.
async function deliveryState(db, agent) {
  const halt = await haltState(db, agent);
  let incident = false;
  if (agent.general_device_id) {
    const { rows } = await db.query(
      `SELECT 1 FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' AND automation_paused LIMIT 1`,
      [agent.general_device_id]);
    incident = rows.length > 0;
  }
  return { ...halt, incident };
}

// Rein: darf dieser Befehl bei diesem Notaus-/Vorfall-Stand zugestellt werden?
function isDeliverable(cmd, state, now = new Date()) {
  if (cmd.not_before && new Date(cmd.not_before) > now) return false;
  if (cmd.source === INCIDENT_SOURCE) return true;
  if (state.all && !ALWAYS_DELIVER.includes(cmd.type)) return false;
  if (state.scripts && (SCRIPT_TYPES.includes(cmd.type) || AUTOMATION_SOURCES.includes(cmd.source))) return false;
  if (state.incident && AUTOMATION_SOURCES.includes(cmd.source)) return false;
  return true;
}

// Dieselbe Regel als SQL-Bedingung für das Zustell-UPDATE. first = Nummer des ersten freien
// Platzhalters. Liefert { sql, params }.
function deliverableSql(state, first) {
  const parts = ["(not_before IS NULL OR not_before <= now())"];
  const params = [];
  if (state.all) {
    params.push(ALWAYS_DELIVER);
    parts.push(`(type = ANY($${first + params.length - 1}::text[]) OR source = '${INCIDENT_SOURCE}')`);
  }
  if (state.scripts) {
    params.push(SCRIPT_TYPES, AUTOMATION_SOURCES);
    parts.push(`(source = '${INCIDENT_SOURCE}' OR NOT (type = ANY($${first + params.length - 2}::text[]) OR source = ANY($${first + params.length - 1}::text[])))`);
  }
  if (state.incident) {
    params.push(AUTOMATION_SOURCES);
    parts.push(`NOT (source = ANY($${first + params.length - 1}::text[]))`);
  }
  return { sql: parts.join(" AND "), params };
}

// Agent in Sicherheits-Quarantäne (nicht: wartet auf Freigabe): zugestellt werden nur die Befehle
// eines Vorfalls (Isolieren, Aufheben, Beweise; Re-Audit R1, N13). Wer einen verdächtigen Agenten
// zuerst in Quarantäne legt, muss ihn sonst erst wieder freilassen, um ihn einzudämmen.
// In Sicherheits-Quarantäne nur Vorfall-Befehle und die Notfall-Typen (Sitzungen trennen). Die
// Typen sind Konstanten dieser Datei, deshalb direkt im SQL.
const EMERGENCY_SQL = EMERGENCY_TYPES.map((t) => `'${t}'`).join(", ");
function quarantineDeliverableSql() {
  return { sql: `(not_before IS NULL OR not_before <= now()) AND (source = '${INCIDENT_SOURCE}' OR type IN (${EMERGENCY_SQL}))`, params: [] };
}

// Darf dieser Agent Vorfall-Befehle bekommen? Aktiv, oder in Quarantäne, ohne auf Freigabe zu
// warten (ein nie freigegebener Agent ist ein unbekanntes Gerät — dort wird nichts ausgeführt).
function incidentReachable(agent) {
  return !!agent && (agent.status === "active" || (agent.status === "quarantined" && !agent.approval_pending_at));
}

// Darf ein Agent gerade Terminal-Sitzungen bzw. Dateiübertragungen bedienen? (Review M2)
// Quarantäne und Notaus „alles" beenden beides; die Stufe „nur Skripte" beendet das Terminal.
// Liefert einen Grund oder null.
async function channelStop(db, agent, { terminal = false } = {}) {
  if (agent.status === "quarantined") return agent.approval_pending_at ? "Agent wartet auf Freigabe" : "Agent in Quarantäne";
  const h = await haltState(db, agent);
  if (h.all) return "Notaus: Befehlsauslieferung angehalten";
  if (terminal && h.scripts) return "Notaus: Skripte angehalten";
  return null;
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
   WHERE ${POWER_SQL} AND status <> 'cancelled'
     AND (status IN ('queued', 'delivered', 'running') OR created_at > now() - ($1 || ' minutes')::interval)
   GROUP BY customer_id`;

// Zählen und Einreihen in EINEM kritischen Abschnitt (Review: Bremse atomar). Ein Advisory-Lock je
// Sitzung auf genau der Verbindung, auf der fn zählt und schreibt; db ist ein Pool oder ein
// schon ausgeliehener Client (patch-engine, reboot-requests).
async function withPowerLock(db, fn) {
  const borrowed = typeof db.release === "function";
  const client = borrowed ? db : await db.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [POWER_LOCK]);
    try {
      return await fn(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [POWER_LOCK]).catch(() => {});
    }
  } finally {
    if (!borrowed) client.release();
  }
}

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

// Massen-Neustart (Tiefen-Audit A8, P1-2, Szenario 18; Review M1: auch PATCH_INSTALL mit Neustart).
// Gemeinsam für die Massenaktion (jobs-routes.js) und „Update auf vielen Geräten installieren"
// (patch-routes.js). Reihenfolge der Hürden:
//   1. Server und Domänencontroller: ohne includeServers ausgelassen; mit nur mit rmm.mass.unlimited.
//   2. Mehr als MASS_POWER_MAX Ziele: nur mit rmm.mass.unlimited (409 sonst).
//   3. Bremse je Kunde/global (offen + letzte 30 min): passt die Aktion nicht hinein → 409;
//      mit rmm.mass.unlimited gilt sie für diesen Lauf nicht.
//   4. Bestätigung mit eingetippter Anzahl (confirmCount === Zahl der Ziele), sonst 409 mit allem,
//      was die Oberfläche für die Rückfrage braucht (Zahl, Server, Geschäftszeit, Bremse).
//   5. Vorlauf delayMinutes (Standard 5, 0–60): bis dahin lässt sich der Lauf abbrechen.
// Liefert { agents, servers, notBefore, override, delayMinutes, skippedServers, serversIncluded }
// oder { reject: { status, body } }.
async function massPowerCheck(db, { agents: all, body: b, unlimited, verb = "startet" }) {
  const servers = all.filter((a) => isServerAgent(a));
  if (b.includeServers === true && servers.length && !unlimited) {
    return { reject: { status: 403, body: { error: "Server und Domänencontroller in einer Massenaktion neu starten darf nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ (rmm.mass.unlimited) hat.", code: "power-servers" } } };
  }
  const agents = b.includeServers === true ? all : all.filter((a) => !isServerAgent(a));
  const skipped = all.filter((a) => !agents.includes(a));
  if (!agents.length) {
    return { reject: { status: 400, body: { error: skipped.length ? `Alle ${skipped.length} Ziele sind Server oder Domänencontroller — dafür „Server einschließen“ wählen.` : "Keine Geräte gewählt.", code: "power-empty", skippedServers: skipped.length } } };
  }
  if (agents.length > MASS_POWER_MAX && !unlimited) {
    return { reject: { status: 409, body: {
      error: `Das trifft ${agents.length} Geräte. Mehr als ${MASS_POWER_MAX} Neustarts auf einmal darf nur, wer das Recht „Massen-Neustarts ohne Obergrenze“ hat — bitte in kleineren Gruppen.`,
      code: "power-limit", total: agents.length, limit: MASS_POWER_MAX,
    } } };
  }
  const plan = planPower(agents, await powerUsage(db));
  if (!plan.ok && !unlimited) {
    const names = plan.customers.length ? (await db.query(`SELECT id, name FROM customers WHERE id = ANY($1::int[])`, [plan.customers.map((c) => c.customerId)])).rows : [];
    const nameOf = new Map(names.map((c) => [c.id, c.name]));
    const parts = plan.customers.slice(0, 5).map((c) => `${nameOf.get(c.customerId) || `Kunde #${c.customerId}`}: ${c.planned} geplant, ${c.free} frei`);
    if (plan.global.planned > plan.global.free) parts.push(`insgesamt ${plan.global.planned} geplant, ${plan.global.free} frei`);
    return { reject: { status: 409, body: {
      error: `Die Neustart-Bremse lässt das nicht zu (höchstens ${POWER_PER_CUSTOMER} je Kunde und ${POWER_GLOBAL} insgesamt in ${POWER_WINDOW_MINUTES} min): ${parts.join("; ")}.`,
      code: "power-brake", plan,
    } } };
  }
  const delay = b.delayMinutes === undefined || b.delayMinutes === "" ? MASS_POWER_DELAY_DEFAULT : Number(b.delayMinutes);
  if (!Number.isInteger(delay) || delay < 0 || delay > MASS_POWER_DELAY_MAX) {
    return { reject: { status: 400, body: { error: `Vorlauf: 0 bis ${MASS_POWER_DELAY_MAX} Minuten.` } } };
  }
  const serversIn = agents.filter((a) => isServerAgent(a));
  if (Number(b.confirmCount) !== agents.length) {
    return { reject: { status: 409, body: {
      error: `Das ${verb} ${agents.length} ${agents.length === 1 ? "Gerät" : "Geräte"} neu. Zur Bestätigung bitte die Anzahl eintippen.`,
      code: "power-confirm", needsConfirm: true, needsCount: true, total: agents.length,
      skippedServers: skipped.length, servers: serversIn.length, serverNames: serversIn.slice(0, 10).map((a) => a.hostname),
      businessHours: businessHours(), delayMinutes: delay, overrideBrake: !plan.ok,
    } } };
  }
  return {
    agents, skipped, override: !plan.ok && unlimited, delayMinutes: delay, skippedServers: skipped.length,
    serversIncluded: serversIn.length,
    notBefore: delay > 0 ? new Date(Date.now() + delay * 60000).toISOString() : null,
  };
}

// Geschäftszeit (Hinweis, keine Sperre). Seit Welle 2 der Vereinfachung (2026-11-18) gelten die
// Geschäftszeiten und Feiertage aus settings › Unternehmen: server.js setzt dafür eine Quelle
// (lib/stack-company.js), die den zuletzt bekannten Kalender liefert. Ohne Stand (settings noch nie
// erreicht) bleibt die frühere Faustregel Mo–Fr 7–18 Uhr deutscher Zeit.
let calendarOf = null;
function setBusinessCalendarSource(fn) {
  calendarOf = typeof fn === "function" ? fn : null;
}
function businessHours(date = new Date()) {
  const cal = calendarOf ? calendarOf() : null;
  if (cal) {
    const now = date.getTime();
    const p = BC.localParts(now);
    return BC.intervalsOfDay(cal, p.y, p.m, p.d).some(([s, e]) => now >= s && now < e);
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  return !["Sat", "Sun"].includes(parts.weekday) && hour >= 7 && hour < 18;
}

module.exports = {
  ALWAYS_DELIVER, SCRIPT_TYPES, AUTOMATION_SOURCES, INCIDENT_SOURCE, POWER_TYPES, POWER_REBOOT_MODES, POWER_SQL,
  isPowerCommand, brakeApplies, channelStop, withPowerLock, massPowerCheck,
  POWER_WINDOW_MINUTES, POWER_PER_CUSTOMER, POWER_GLOBAL, MASS_POWER_MAX, MASS_POWER_DELAY_DEFAULT, MASS_POWER_DELAY_MAX,
  haltState, deliveryState, isDeliverable, deliverableSql, quarantineDeliverableSql, incidentReachable, creationRefusal, EMERGENCY_TYPES,
  powerUsage, powerBrake, planPower, isServerAgent, businessHours, setBusinessCalendarSource,
};
