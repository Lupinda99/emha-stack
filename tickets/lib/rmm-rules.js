// RMM-Automationen (Auftrag 2026-09-29): Regeln der Form „Wenn ein Gerät vom Typ Server länger als
// 20 min nicht erreichbar ist und nicht manuell heruntergefahren wurde → Ticket mit Priorität
// kritisch". Die Daten liefert das RMM in doku (GET /api/internal/rmm/devices, doku/lib/
// rmm-status-internal.js); server.js fragt einmal je Minute ab und führt aus, was hier entschieden
// wird. Reine Logik ohne Datenbank und Express — jede Bedingung lässt sich ohne Dienst prüfen.
//
// Eine RMM-Regel ist eine Zeile in `automations` (wie „anlage"/„inaktiv") mit einem der Auslöser
// unten. Je Regel und Gerät gibt es höchstens EIN offenes Ticket (automation_rmm_state, Migration
// 34): solange die Bedingung anhält, entsteht kein zweites; ist sie vorbei, wird das Ticket auf
// Wunsch automatisch gelöst und die Regel kann beim nächsten Mal wieder greifen.

const TRIGGERS = ["rmm_offline", "rmm_check", "rmm_disk", "rmm_memory", "rmm_alert", "rmm_new_device"];
const TRIGGER_LABELS = {
  rmm_offline: "Gerät nicht erreichbar",
  rmm_check: "Monitor fehlgeschlagen",
  rmm_disk: "Festplatte knapp",
  rmm_memory: "Arbeitsspeicher knapp",
  rmm_alert: "Alarm ab Schwere",
  rmm_new_device: "Neues Gerät registriert",
};
// Gerätetyp-Filter. „server" = RMM-Rolle Server/DC/Terminalserver/Hyper-V oder Gerätetyp enthält
// „Server" (doku rechnet das aus, Feld `server`).
const DEVICE_FILTERS = ["alle", "server", "arbeitsplatz"];
const DEVICE_FILTER_LABELS = { alle: "alle Geräte", server: "Server", arbeitsplatz: "Arbeitsplätze" };
const SEVERITIES = ["info", "warning", "error", "critical"];
const SEVERITY_LABELS = { info: "Info", warning: "Warnung", error: "Fehler", critical: "kritisch" };
const SEVERITY_RANK = { info: 0, warning: 1, error: 2, critical: 3 };
// Ein Herunterfahren über das RMM gilt als „manuell", wenn das Gerät danach nicht mehr gemeldet
// hat (Befehl frühestens so lange vor dem letzten Kontakt).
const SHUTDOWN_SLACK_MS = 5 * 60 * 1000;
// Wie lange ein neu registriertes Gerät als „neu" gilt.
const NEW_DEVICE_WINDOW_MS = 24 * 3600 * 1000;
const MAX_OFFLINE_MINUTES = 7 * 24 * 60;

function isRmmTrigger(trigger) {
  return TRIGGERS.includes(trigger);
}

const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);
const given = (v) => v !== undefined && v !== null && v !== "";
const intIn = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const flag = (v, fallback) => (v === undefined || v === null || v === "" ? fallback : v === true || v === 1 || v === "1" || v === "true");

// Bedingungen der RMM-Regel prüfen und in Normalform bringen. `rawConditions.customerId` (Kunde)
// prüft validate.js wie bei den übrigen Regeln und reicht es durch.
function validateConditions(trigger, raw) {
  const c = {};
  const device = given(raw.device) ? String(raw.device) : "alle";
  if (!DEVICE_FILTERS.includes(device)) return { error: `Gerätetyp muss einer aus ${DEVICE_FILTERS.join(", ")} sein` };
  c.device = device;
  const nameContains = clip(raw.nameContains, 80);
  if (nameContains) c.nameContains = nameContains;
  c.skipMaintenance = flag(raw.skipMaintenance, true);
  if (trigger === "rmm_offline") {
    const minutes = intIn(raw.minutes, 1, MAX_OFFLINE_MINUTES);
    if (minutes == null) return { error: `Minuten offline: ganze Zahl von 1 bis ${MAX_OFFLINE_MINUTES}` };
    c.minutes = minutes;
    c.skipShutdown = flag(raw.skipShutdown, true);
  }
  if (trigger === "rmm_check") {
    const checkType = clip(raw.checkType, 40);
    if (checkType && !/^[a-z0-9_]+$/.test(checkType)) return { error: "Monitor-Typ: nur Kleinbuchstaben, Ziffern und _" };
    if (checkType) c.checkType = checkType;
    const checkName = clip(raw.checkName, 80);
    if (checkName) c.checkName = checkName;
  }
  if (trigger === "rmm_disk") {
    const freePercent = intIn(raw.freePercent, 1, 99);
    if (freePercent == null) return { error: "Festplatte: freier Platz unter … % (1 bis 99) angeben" };
    c.freePercent = freePercent;
    const drive = clip(raw.drive, 8);
    if (drive) c.drive = drive.toUpperCase();
  }
  if (trigger === "rmm_memory") {
    const memPercent = intIn(raw.memPercent, 50, 100);
    if (memPercent == null) return { error: "Arbeitsspeicher: Auslastung ab … % (50 bis 100) angeben" };
    c.memPercent = memPercent;
  }
  if (trigger === "rmm_alert") {
    const minSeverity = given(raw.minSeverity) ? String(raw.minSeverity) : "error";
    if (!SEVERITIES.includes(minSeverity)) return { error: `Schwere muss eine aus ${SEVERITIES.join(", ")} sein` };
    c.minSeverity = minSeverity;
  }
  return { value: c };
}

// Aktionen: Ticket anlegen (Priorität, Gruppe, Zuständig, Kunde für Geräte ohne Zuordnung), keine
// Doppelten (immer), automatisch lösen (Wahl; nicht bei „neues Gerät" — dort gibt es kein „wieder
// in Ordnung"). Priorität/Gruppe/Zuständig/Kunde prüft validate.js gegen die bekannten Werte.
function validateActions(trigger, raw, { priorities }) {
  const a = { createTicket: true };
  const priority = given(raw.priority) ? String(raw.priority) : "normal";
  if (!priorities.includes(priority)) return { error: "Aktion Priorität ist ungültig" };
  a.priority = priority;
  if (given(raw.teamId)) {
    const teamId = intIn(raw.teamId, 1, Number.MAX_SAFE_INTEGER);
    if (teamId == null) return { error: "Aktion Gruppe ist ungültig" };
    a.teamId = teamId;
  }
  const assignee = clip(raw.assignee, 150);
  if (assignee) a.assignee = assignee;
  if (given(raw.customerId)) {
    const customerId = intIn(raw.customerId, 1, Number.MAX_SAFE_INTEGER);
    if (customerId == null) return { error: "Aktion Kunde ist ungültig" };
    a.customerId = customerId;
  }
  const title = clip(raw.title, 160);
  if (title) a.title = title;
  a.autoClose = trigger === "rmm_new_device" ? false : flag(raw.autoClose, true);
  return { value: a };
}

function deviceMatchesFilter(c, d) {
  if (c.device === "server" && !d.server) return false;
  if (c.device === "arbeitsplatz" && d.server) return false;
  if (c.nameContains && !String(d.name || "").toLowerCase().includes(c.nameContains.toLowerCase())) return false;
  return true;
}

function manuallyShutDown(d) {
  if (!d.shutdownAt) return false;
  const shut = Date.parse(d.shutdownAt);
  const seen = d.lastSeenAt ? Date.parse(d.lastSeenAt) : null;
  if (!Number.isFinite(shut)) return false;
  return seen == null || shut >= seen - SHUTDOWN_SLACK_MS;
}

const fmtPct = (n) => `${String(n).replace(".", ",")} %`;
const ageText = (m) => (m < 120 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} Tagen`);

// Ergebnis je Regel und Gerät:
//   { state: "hit", detail }       Bedingung erfüllt → Ticket (falls noch keins offen)
//   { state: "clear" }             Bedingung nicht (mehr) erfüllt → ggf. automatisch lösen
//   { state: "suppressed", why }   Wartung / manuell heruntergefahren: weder anlegen noch lösen
//   { state: "skip" }              Gerät passt nicht zum Filter (Typ, Name, Kunde)
function evaluate(rule, d, { now = Date.now(), customerOk = true } = {}) {
  const c = rule.conditions || {};
  if (!customerOk || !deviceMatchesFilter(c, d)) return { state: "skip" };
  const suppressedByMaintenance = c.skipMaintenance !== false && d.inMaintenance;
  let hit = null;
  switch (rule.trigger) {
    case "rmm_offline": {
      const m = d.offlineMinutes;
      if (m != null && m >= c.minutes) {
        if (c.skipShutdown !== false && manuallyShutDown(d)) return { state: "suppressed", why: "über das RMM heruntergefahren" };
        hit = `seit ${ageText(m)} nicht erreichbar (letzter Kontakt ${d.lastSeenAt || "unbekannt"})`;
      }
      break;
    }
    case "rmm_check": {
      const failed = (d.failedChecks || []).filter((f) => (!c.checkType || f.type === c.checkType) && (!c.checkName || String(f.name || "").toLowerCase().includes(c.checkName.toLowerCase())));
      if (failed.length) hit = `Monitor fehlgeschlagen: ${failed.map((f) => f.name).join(", ")}`;
      break;
    }
    case "rmm_disk": {
      const low = (d.disks || []).filter((x) => (!c.drive || String(x.drive || "").toUpperCase().startsWith(c.drive)) && x.freePercent < c.freePercent);
      if (low.length) hit = `Festplatte knapp: ${low.map((x) => `${x.drive || "?"} ${fmtPct(x.freePercent)} frei (${String(x.freeGb).replace(".", ",")} GB)`).join(", ")}`;
      break;
    }
    case "rmm_memory": {
      if (d.memPercent != null && d.memPercent >= c.memPercent) hit = `Arbeitsspeicher ${fmtPct(d.memPercent)} belegt`;
      break;
    }
    case "rmm_alert": {
      const min = SEVERITY_RANK[c.minSeverity || "error"];
      const alerts = (d.openAlerts || []).filter((a) => (SEVERITY_RANK[a.severity] ?? -1) >= min);
      if (alerts.length) hit = `Alarm: ${alerts.map((a) => `${a.title} (${SEVERITY_LABELS[a.severity] || a.severity})`).join(", ")}`;
      break;
    }
    case "rmm_new_device": {
      const at = d.enrolledAt ? Date.parse(d.enrolledAt) : NaN;
      // Nur Geräte, die NACH dem Anlegen der Regel kamen — sonst meldete eine neue Regel beim ersten
      // Lauf alle Geräte der letzten 24 h auf einmal.
      if (Number.isFinite(at) && at >= Number(rule.createdAt || 0) && now - at <= NEW_DEVICE_WINDOW_MS) hit = `neu registriert am ${d.enrolledAt}`;
      break;
    }
    default:
      return { state: "skip" };
  }
  if (!hit) return { state: "clear" };
  if (suppressedByMaintenance) return { state: "suppressed", why: "Wartungsmodus" };
  return { state: "hit", detail: hit };
}

function ticketTitle(rule, d) {
  const base = rule.actions && rule.actions.title ? rule.actions.title : TRIGGER_LABELS[rule.trigger] || "RMM";
  return `${base}: ${d.name || d.key}`.slice(0, 200);
}

function describe(rule) {
  const c = rule.conditions || {};
  const a = rule.actions || {};
  const when = [TRIGGER_LABELS[rule.trigger] || rule.trigger];
  if (rule.trigger === "rmm_offline") when[0] = `länger als ${c.minutes} min nicht erreichbar`;
  if (rule.trigger === "rmm_disk") when[0] = `Festplatte${c.drive ? ` ${c.drive}` : ""} unter ${c.freePercent} % frei`;
  if (rule.trigger === "rmm_memory") when[0] = `Arbeitsspeicher ab ${c.memPercent} %`;
  if (rule.trigger === "rmm_alert") when[0] = `Alarm ab „${SEVERITY_LABELS[c.minSeverity] || c.minSeverity}“`;
  if (rule.trigger === "rmm_check" && (c.checkType || c.checkName)) when[0] += ` (${[c.checkType, c.checkName].filter(Boolean).join(", ")})`;
  const scope = [DEVICE_FILTER_LABELS[c.device] || "alle Geräte"];
  if (c.nameContains) scope.push(`Name enthält „${c.nameContains}“`);
  if (c.customerId) scope.push("Kunde passt");
  const except = [];
  if (rule.trigger === "rmm_offline" && c.skipShutdown !== false) except.push("nicht nach Herunterfahren über das RMM");
  if (c.skipMaintenance !== false) except.push("nicht im Wartungsmodus");
  const then = [`Ticket „${a.priority || "normal"}“`];
  if (a.teamId) then.push("Gruppe");
  if (a.assignee) then.push(`Zuständig ${a.assignee}`);
  if (a.autoClose) then.push("löst sich automatisch, wenn wieder in Ordnung");
  return `${scope.join(", ")}: ${when.join("")}${except.length ? ` (${except.join(", ")})` : ""} → ${then.join(", ")}`;
}

module.exports = {
  TRIGGERS, TRIGGER_LABELS, DEVICE_FILTERS, DEVICE_FILTER_LABELS, SEVERITIES, SEVERITY_LABELS,
  isRmmTrigger, validateConditions, validateActions, evaluate, manuallyShutDown, ticketTitle, describe,
};
