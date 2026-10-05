// Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5 automation, Migration 075) — der reine Teil:
// Auslöser-Katalog, Felder, Bedingungs-Auswertung, Prüfung einer Regel, Wörter für die Oberfläche
// und die drei Vorlagen. Keine Datenbank, keine Seiteneffekte; die Engine (lib/automation-engine.js)
// und die Routen (automation-routes.js) bauen darauf auf.
//
// Auslöser sind ausschließlich Ereignisse, die doku schon meldet (lib/doku-events.js). Die Namen aus
// Paket P2 timeline (software.installed/removed, device.rebooted, hardware.changed) stehen fest im
// Katalog, auch solange P2 sie noch nicht erzeugt — eine Regel darauf läuft dann eben nie.
// „help.requested" gibt es (noch) nicht als Ereignis; die Hilfe-Anfrage aus dem Tray ist ein Alarm
// der Art 'help' und damit über alarm.raised mit Bedingung „Alarm-Art = help" erreichbar.
//
// Bedingungen: alle müssen passen (UND). Ein Feld, das der Auslöser nicht kennt, oder ein
// unbekannter Operator passt NIE (wie device-groups.js) — eine kaputte Regel soll schweigen, nicht
// auf alles feuern.
"use strict";

// --- Auslöser ----------------------------------------------------------------------------------
// fields: Ereignisfelder dieses Auslösers (zusätzlich gelten immer die Gerätefelder DEVICE_FIELDS).
// device: das Ereignis betrifft (in der Regel) ein Gerät — gerätebezogene Aktionen sind erlaubt.
const TRIGGERS = [
  { event: "alarm.raised", label: "Alarm ausgelöst", device: true, fields: ["alarm.check_type", "alarm.severity", "alarm.title", "alarm.kind", "check.service"] },
  { event: "alarm.resolved", label: "Alarm aufgelöst", device: true, fields: ["alarm.check_type", "alarm.title", "alarm.kind", "check.service"] },
  { event: "device.offline", label: "Gerät offline", device: true, fields: [] },
  { event: "device.online", label: "Gerät wieder online", device: true, fields: [] },
  { event: "patch.failed", label: "Update-Installation fehlgeschlagen", device: true, fields: ["patch.count", "patch.kbs"] },
  { event: "av.threat", label: "Virenschutz: Bedrohung erkannt", device: true, fields: ["av.count", "av.names"] },
  { event: "backup.failed", label: "Datensicherung fehlgeschlagen", device: true, fields: ["alarm.title"] },
  { event: "device.health_dropped", label: "Gesundheitsscore unter 60", device: true, fields: ["health.score", "health.previous", "health.reason"] },
  { event: "software.installed", label: "Software installiert", device: true, fields: ["software.name", "software.version", "software.publisher"] },
  { event: "software.removed", label: "Software entfernt", device: true, fields: ["software.name", "software.version", "software.publisher"] },
  { event: "device.rebooted", label: "Gerät neu gestartet", device: true, fields: [] },
  { event: "hardware.changed", label: "Hardware geändert", device: true, fields: ["hardware.summary"] },
];
const TRIGGER_BY_EVENT = new Map(TRIGGERS.map((t) => [t.event, t]));
const EVENT_TYPES = TRIGGERS.map((t) => t.event);

// --- Felder ------------------------------------------------------------------------------------
// kind: string | number | list (Liste von Texten; equals/contains passen, wenn EIN Eintrag passt)
//       | group (Gerätegruppe, Wert = Gruppen-ID) | ref (ID oder Name: Standort, Kunde).
// get(ctx): Wert aus dem Kontext der Engine (siehe contextShape unten). undefined = unbekannt.
const pick = (o, ...keys) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
};
const asList = (v) => (Array.isArray(v) ? v.map((x) => String(x)) : v === undefined || v === null || v === "" ? [] : [String(v)]);

const EVENT_FIELDS = {
  "alarm.check_type": { label: "Check-Art", kind: "string", get: (c) => pick(c.alert, "checkType") },
  "alarm.severity":   { label: "Schwere des Alarms", kind: "string", get: (c) => pick(c.alert, "severity") ?? pick(c.event.data, "severity") },
  "alarm.title":      { label: "Alarm-Titel", kind: "string", get: (c) => pick(c.alert, "title") ?? pick(c.event.data, "alarm") },
  "alarm.kind":       { label: "Alarm-Art (help, incident, backup, av …)", kind: "string", get: (c) => pick(c.alert, "kind") ?? pick(c.event.data, "kind") },
  "check.service":    { label: "Dienst des Checks", kind: "string", get: (c) => pick(c.alert, "service") },
  "patch.count":      { label: "Anzahl fehlgeschlagener Updates", kind: "number", get: (c) => pick(c.event.data, "count") },
  "patch.kbs":        { label: "KB-Nummern", kind: "list", get: (c) => asList(pick(c.event.data, "kbs")) },
  "av.count":         { label: "Anzahl Bedrohungen", kind: "number", get: (c) => pick(c.event.data, "count") },
  "av.names":         { label: "Name der Bedrohung", kind: "list", get: (c) => asList(pick(c.event.data, "names")) },
  "health.score":     { label: "Gesundheitsscore", kind: "number", get: (c) => pick(c.event.data, "score") },
  "health.previous":  { label: "Vorheriger Score", kind: "number", get: (c) => pick(c.event.data, "previous") },
  "health.reason":    { label: "Hauptgrund", kind: "string", get: (c) => pick(c.event.data, "reason") },
  // P2 timeline (doku-events.fromDeviceEvents): software.* = { device, name, version, publisher },
  // hardware.changed = { device, field, from, to } — der Text wird daraus gebildet („memory: 8 GB → 16 GB“).
  "software.name":    { label: "Programmname", kind: "string", get: (c) => pick(c.event.data, "name", "software", "package", "title") },
  "software.version": { label: "Version", kind: "string", get: (c) => pick(c.event.data, "version", "toVersion") },
  "software.publisher": { label: "Hersteller", kind: "string", get: (c) => pick(c.event.data, "publisher", "vendor") },
  "hardware.summary": { label: "Änderung (Text)", kind: "string", get: (c) => {
    const d = (c.event && c.event.data) || {};
    const v = pick(d, "summary", "change", "detail");
    if (v !== undefined) return v;
    return d.field ? `${d.field}: ${d.from ?? ""} → ${d.to ?? ""}` : undefined;
  } },
};

const DEVICE_FIELDS = {
  "device.name":     { label: "Gerätename", kind: "string", get: (c) => pick(c.device, "name") },
  "device.role":     { label: "Geräterolle", kind: "string", get: (c) => pick(c.device, "role") },
  "device.os":       { label: "Betriebssystem", kind: "string", get: (c) => pick(c.device, "os") },
  "device.tag":      { label: "Tag", kind: "list", get: (c) => (c.device ? asList(c.device.tags) : undefined) },
  "device.group":    { label: "Gerätegruppe", kind: "group", get: (c) => (c.device && c.groupIds ? c.groupIds : undefined) },
  "device.location": { label: "Standort", kind: "ref", get: (c) => (c.device ? [c.device.locationId, c.device.locationName] : undefined) },
  "customer":        { label: "Kunde", kind: "ref", get: (c) => (c.customer ? [c.customer.id, c.customer.name] : undefined) },
};
const FIELDS = { ...EVENT_FIELDS, ...DEVICE_FIELDS };

const OPERATORS = ["equals", "not_equals", "contains", "greater_than", "less_than", "in"];
const OPERATOR_LABELS = {
  equals: "ist", not_equals: "ist nicht", contains: "enthält", greater_than: "größer als", less_than: "kleiner als", in: "ist eins von",
};
const OPS_FOR_KIND = {
  string: ["equals", "not_equals", "contains", "in"],
  number: ["equals", "not_equals", "greater_than", "less_than", "in"],
  list: ["equals", "not_equals", "contains", "in"],
  group: ["equals", "not_equals", "in"],
  ref: ["equals", "not_equals", "contains", "in"],
};

const MAX_CONDITIONS = 12;
const MAX_ACTIONS = 10;

function fieldsFor(event) {
  const t = TRIGGER_BY_EVENT.get(event);
  if (!t) return [];
  return [...t.fields, ...Object.keys(DEVICE_FIELDS)];
}

// Braucht die Auswertung die Gerätegruppen (teure Abfrage)? Dann lädt die Engine sie vorher.
function needsGroups(conditions) {
  return Array.isArray(conditions) && conditions.some((c) => c && c.field === "device.group");
}

const norm = (v) => String(v ?? "").trim().toLowerCase();
const valuesOf = (value) => (Array.isArray(value) ? value : String(value ?? "").split(/[,;]/)).map((v) => String(v).trim()).filter((v) => v !== "");

// Ein Vergleich für einen einzelnen Ist-Wert (Text oder Zahl).
function cmpOne(kind, op, actual, expected) {
  if (actual === undefined || actual === null) return false;
  switch (op) {
    case "equals":
      if (kind === "number") return Number.isFinite(Number(actual)) && Number(actual) === Number(expected);
      return norm(actual) === norm(expected);
    case "contains":
      return norm(expected) !== "" && norm(actual).includes(norm(expected));
    case "greater_than":
      return actual !== "" && Number.isFinite(Number(actual)) && Number.isFinite(Number(expected)) && Number(actual) > Number(expected);
    case "less_than":
      return actual !== "" && Number.isFinite(Number(actual)) && Number.isFinite(Number(expected)) && Number(actual) < Number(expected);
    case "in":
      return valuesOf(expected).some((v) => cmpOne(kind, "equals", actual, v));
    default:
      return false;
  }
}

// Eine Bedingung gegen den Kontext. Rein.
function testCondition(cond, ctx) {
  const def = cond && FIELDS[cond.field];
  if (!def || !OPERATORS.includes(cond.op) || !OPS_FOR_KIND[def.kind].includes(cond.op)) return false;
  const actual = def.get(ctx || { event: { data: {} } });
  if (cond.op === "not_equals") {
    if (actual === undefined) return false;
    return !testCondition({ ...cond, op: "equals" }, ctx);
  }
  if (actual === undefined) return false;
  if (def.kind === "group") {
    const ids = actual instanceof Set ? actual : new Set(asList(actual).map(Number));
    if (cond.op === "equals") return ids.has(Number(cond.value));
    if (cond.op === "in") return valuesOf(cond.value).some((v) => ids.has(Number(v)));
    return false;
  }
  if (def.kind === "list" || def.kind === "ref") {
    const items = (Array.isArray(actual) ? actual : [actual]).filter((x) => x !== undefined && x !== null && x !== "");
    return items.some((item) => cmpOne("string", cond.op, item, cond.value));
  }
  return cmpOne(def.kind, cond.op, actual, cond.value);
}

// Passt die Regel auf den Kontext? Feld, das der Auslöser nicht kennt → nie.
function matches(rule, ctx) {
  const event = rule && rule.trigger && rule.trigger.event;
  if (!TRIGGER_BY_EVENT.has(event) || !ctx || !ctx.event || ctx.event.type !== event) return false;
  const allowed = new Set(fieldsFor(event));
  const conds = Array.isArray(rule.conditions) ? rule.conditions : [];
  for (const c of conds) {
    if (!c || !allowed.has(c.field)) return false;
    if (!testCondition(c, ctx)) return false;
  }
  return true;
}

// Erste Bedingung, die nicht passt (für den Trockenlauf: „warum nicht?"), oder null.
function firstMiss(rule, ctx) {
  const allowed = new Set(fieldsFor(rule && rule.trigger && rule.trigger.event));
  for (const c of Array.isArray(rule.conditions) ? rule.conditions : []) {
    if (!c || !allowed.has(c.field) || !testCondition(c, ctx)) return c || {};
  }
  return null;
}

// --- Aktionen ----------------------------------------------------------------------------------
// device:     Geräte-Aktion — braucht ein Gerät oder einen Agenten aus dem Ereignis (Validierung
//             ablehnend, Laufzeit „kein Gerät"). Geräte-Aktionen hält der Notaus an und sie lösen beim
//             Anlegen/Ändern/Einschalten die Bedenkzeit aus (rp-automatik, siehe hasDeviceAction).
// dokuDevice: braucht ein Gerät in der Doku (Tags, Wartung hängen am Geräteeintrag); ein Agent ohne
//             verknüpftes Gerät reicht nicht. Befehle (Skript, Dienst, Job, Wecken) gehen über den Agenten.
// external:   verlässt das System (Demo-Kunden: übersprungen)
// command:    Befehlstyp(en) für Recht und Notaus; perm: Recht, das der Anlegende zusätzlich braucht
const ACTION_KINDS = {
  run_script:      { label: "Skript ausführen", device: true, external: true, command: "RUN_SCRIPT" },
  restart_service: { label: "Dienst starten", device: true, external: true, command: "SERVICE_START" },
  run_job:         { label: "Job starten", device: true, external: true, perm: "rmm.jobs.edit" },
  create_ticket:   { label: "Ticket anlegen", device: false, external: true, perm: "rmm.alerts.ack" },
  notify:          { label: "Benachrichtigen", device: false, external: true, perm: "rmm.notifications.edit" },
  webhook:         { label: "Webhook aufrufen", device: false, external: true, perm: "rmm.notifications.edit" },
  add_tag:         { label: "Tag setzen", device: true, dokuDevice: true, external: false, perm: "doku.write" },
  remove_tag:      { label: "Tag entfernen", device: true, dokuDevice: true, external: false, perm: "doku.write" },
  set_maintenance: { label: "Wartung einschalten", device: true, dokuDevice: true, external: false, perm: "rmm.alerts.ack" },
  wake:            { label: "Gerät aufwecken", device: true, external: true, command: "WAKE_ON_LAN" },
};

// Hat die Regel eine Geräte-Aktion? Dann hält sie der Notaus (beide Stufen) ganz an, und Anlegen,
// Ändern und Einschalten gehen durch die Bedenkzeit. Reine Ticket-/Benachrichtigungsregeln (Ticket,
// Benachrichtigen, Webhook) laufen auch im Notaus weiter (Entscheidung Hauptsitzung 2026-10-05).
function hasDeviceAction(actions) {
  return (Array.isArray(actions) ? actions : []).some((a) => a && ACTION_KINDS[a.kind] && ACTION_KINDS[a.kind].device);
}

// Neustart-Schleife (Review rl-w1, Befund 7): ein Auslöser, den ein Neustart selbst erzeugt
// (Neustart erkannt; offline/online gehen mit jedem Neustart einher), und eine Aktion, die neu starten
// KANN. Ein Skript lässt sich nicht sicher darauf prüfen (Restart-Computer, shutdown /r, ein Patch-
// oder Installationsaufruf im Skript …), deshalb Sperrfrist statt Rätselraten: solche Regeln brauchen
// einen Abstand je Gerät von mindestens LOOP_COOLDOWN_MINUTES (Validierung beim Speichern), und die
// Engine wendet ihn auch auf ältere Regeln an. Ein Job mit Neustart-Schritt ist sicher erkennbar und
// wird von den Routen ganz abgelehnt (automation-routes.js).
const LOOP_TRIGGERS = ["device.rebooted", "device.online", "device.offline"];
const REBOOT_CAPABLE = ["run_script", "run_job"];
const LOOP_COOLDOWN_MINUTES = 24 * 60;
function loopRisk(rule) {
  const event = rule && (rule.trigger ? rule.trigger.event : rule.event);
  return LOOP_TRIGGERS.includes(event) && (Array.isArray(rule.actions) ? rule.actions : []).some((a) => a && REBOOT_CAPABLE.includes(a.kind));
}
const ONLY_IF = ["always", "previous_failed", "previous_success"];
const ONLY_IF_LABELS = { always: "immer", previous_failed: "nur wenn die vorige Aktion fehlschlug", previous_success: "nur wenn die vorige Aktion gelang" };
const NOTIFY_CHANNELS = ["email", "teams", "ntfy", "webhook"];
const TICKET_SEVERITIES = ["info", "warning", "error", "critical"];
const SERVICE_RE = /^[A-Za-z0-9 _.\-$]{1,256}$/;
const TAG_MAX = 60;
const MAINT_MIN = 5;
const MAINT_MAX = 7 * 24 * 60;

// Befehlstyp einer Aktion (für Recht und Befehl) oder null.
function commandTypeOf(action) {
  if (!action) return null;
  if (action.kind === "restart_service") return action.params && action.params.mode === "restart" ? "RESTART_SERVICE" : "SERVICE_START";
  return (ACTION_KINDS[action.kind] && ACTION_KINDS[action.kind].command) || null;
}

const STEP_KEY = /^[a-z0-9]{6,16}$/;
const intOrNull = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 && String(v).trim() !== "" ? Number(v) : null);

// Prüft die URL eines Webhooks oder Kanals (rein; die Auflösung gegen DNS macht der Versand).
function checkHttpsUrl(raw, { isBlockedHostname = null, isBlockedIp = null } = {}) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return "Adresse ungültig."; }
  if (u.protocol !== "https:") return "Nur https-Adressen.";
  if (u.username || u.password) return "Keine Zugangsdaten in der Adresse.";
  if (String(raw).length > 1000) return "Adresse zu lang.";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname && isBlockedHostname(host)) return "Interne Adressen sind nicht erlaubt.";
  if (isBlockedIp && require("net").isIP(host) && isBlockedIp(host)) return "Private, lokale und interne Adressen sind nicht erlaubt.";
  return null;
}

// Eine Aktion prüfen (rein). raw: {key?, kind, params, onlyIf, secrets?}. existingSecret: was zum
// Schlüssel schon gespeichert ist (Adresse eines Webhooks), damit „leer lassen = behalten" geht.
// Liefert { action, secret } (secret: nur bei notify/webhook, sonst null) oder { error }.
// Skript-Aktionen prüft die Route zusätzlich gegen die Datenbank (Version, Parameter) — hier nur die Form.
function validateAction(raw, i, { trigger, existingSecret = null, ssrf = {} } = {}) {
  const n = `Aktion ${i + 1}`;
  const a = raw && typeof raw === "object" ? raw : {};
  const def = ACTION_KINDS[a.kind];
  if (!def) return { error: `${n}: unbekannte Art.` };
  if (def.device && trigger && !trigger.device) return { error: `${n}: ${def.label} braucht ein Gerät — der Auslöser liefert keins.` };
  const onlyIf = a.onlyIf === undefined || a.onlyIf === "" ? "always" : a.onlyIf;
  if (!ONLY_IF.includes(onlyIf)) return { error: `${n}: ungültige Bedingung „nur wenn …".` };
  if (i === 0 && onlyIf !== "always") return { error: `${n}: die erste Aktion hat keine vorige.` };
  const p = a.params && typeof a.params === "object" && !Array.isArray(a.params) ? a.params : {};
  const s = a.secrets && typeof a.secrets === "object" && !Array.isArray(a.secrets) ? a.secrets : {};
  const key = typeof a.key === "string" && STEP_KEY.test(a.key) ? a.key : null;
  let params = {};
  let secret = null;
  switch (a.kind) {
    case "run_script": {
      const v = intOrNull(p.scriptVersionId ?? p.versionId);
      if (!v) return { error: `${n}: Skript aus der Bibliothek wählen.` };
      params = { scriptVersionId: v, args: p.args && typeof p.args === "object" && !Array.isArray(p.args) ? p.args : {} };
      break;
    }
    case "restart_service": {
      const service = String(p.service || "").trim();
      if (service && !SERVICE_RE.test(service)) return { error: `${n}: ungültiger Dienstname.` };
      if (!service && !(trigger && (trigger.event === "alarm.raised" || trigger.event === "alarm.resolved"))) {
        return { error: `${n}: Dienstname fehlt (leer geht nur bei einem Alarm eines Dienst-Checks).` };
      }
      const mode = p.mode === "restart" ? "restart" : "start";
      params = { service, mode };
      break;
    }
    case "run_job": {
      const jobId = intOrNull(p.jobId);
      if (!jobId) return { error: `${n}: Job wählen.` };
      params = { jobId };
      break;
    }
    case "create_ticket": {
      const title = String(p.title || "").trim().slice(0, 160);
      const severity = p.severity === undefined || p.severity === "" ? "warning" : String(p.severity);
      if (!TICKET_SEVERITIES.includes(severity)) return { error: `${n}: ungültige Schwere.` };
      params = { title, severity };
      break;
    }
    case "notify": {
      const ruleId = intOrNull(p.ruleId);
      if (ruleId) { params = { ruleId }; break; }
      const channel = String(p.channel || "");
      if (!NOTIFY_CHANNELS.includes(channel)) return { error: `${n}: Benachrichtigungsregel oder Kanal wählen.` };
      if (channel === "email") {
        const tokens = String(p.recipients || "").split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
        if (!tokens.length) return { error: `${n}: Empfänger fehlen (Adressen oder Gruppen).` };
        if (tokens.length > 20) return { error: `${n}: höchstens 20 Empfänger.` };
        for (const t of tokens) {
          if (t.includes("@") ? !/^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[A-Za-z]{2,}$/.test(t) : !/^[A-Za-z0-9_.-]{1,80}$/.test(t)) return { error: `${n}: ungültiger Empfänger ${t.slice(0, 60)}.` };
        }
        params = { channel, recipients: tokens.join(", ") };
        break;
      }
      const url = String(s.url || "").trim();
      const token = String(s.token || "").trim();
      if (!url && existingSecret && existingSecret.url) {
        secret = { ...existingSecret, ...(token ? { token } : {}) };
      } else {
        const bad = checkHttpsUrl(url, ssrf);
        if (bad) return { error: `${n}: ${bad}` };
        if (channel === "ntfy" && new URL(url).pathname.split("/").filter(Boolean).length !== 1) return { error: `${n}: ntfy-Adresse mit genau einem Thema.` };
        secret = { url, ...(token ? { token } : existingSecret && existingSecret.token ? { token: existingSecret.token } : {}) };
      }
      if (secret.token && (secret.token.length > 500 || /[\r\n]/.test(secret.token))) return { error: `${n}: Token ungültig.` };
      params = { channel, host: hostOf(secret.url) };
      break;
    }
    case "webhook": {
      const url = String(s.url || "").trim();
      const token = String(s.token || "").trim();
      if (!url && existingSecret && existingSecret.url) {
        secret = { ...existingSecret, ...(token ? { token } : {}) };
      } else {
        const bad = checkHttpsUrl(url, ssrf);
        if (bad) return { error: `${n}: ${bad}` };
        secret = { url, ...(token ? { token } : existingSecret && existingSecret.token ? { token: existingSecret.token } : {}) };
      }
      if (secret.token && (secret.token.length > 500 || /[\r\n]/.test(secret.token))) return { error: `${n}: Token ungültig.` };
      params = { host: hostOf(secret.url) };
      break;
    }
    case "add_tag": case "remove_tag": {
      const tag = String(p.tag || "").trim();
      if (!tag || tag.length > TAG_MAX || /[\r\n,]/.test(tag)) return { error: `${n}: Tag fehlt oder ist ungültig (höchstens ${TAG_MAX} Zeichen, kein Komma).` };
      params = { tag };
      break;
    }
    case "set_maintenance": {
      const minutes = Number(p.minutes);
      if (!Number.isInteger(minutes) || minutes < MAINT_MIN || minutes > MAINT_MAX) return { error: `${n}: Wartung ${MAINT_MIN} Minuten bis 7 Tage.` };
      params = { minutes, reason: String(p.reason || "").trim().slice(0, 300) };
      break;
    }
    case "wake":
      params = {};
      break;
    default:
      return { error: `${n}: unbekannte Art.` };
  }
  return { action: { key, kind: a.kind, params, onlyIf }, secret };
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

// Eine ganze Regel prüfen (rein, ablehnend). body wie von der Oberfläche; existingSecrets: {key: {url, token}}
// der gespeicherten Regel. Liefert { value } oder { error }. Schlüssel neuer Aktionen vergibt die Route
// (newKey) — hier bleiben nur gültige, eindeutige, bereits bekannte Schlüssel erhalten.
function validateRule(body, { existingSecrets = {}, knownKeys = new Set(), newKey = null, ssrf = {} } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const name = String(b.name || "").trim().slice(0, 120);
  if (!name) return { error: "Name fehlt." };
  const event = b.trigger && typeof b.trigger === "object" ? b.trigger.event : b.event;
  const trigger = TRIGGER_BY_EVENT.get(event);
  if (!trigger) return { error: "Auslöser wählen." };
  let customerId = null;
  if (b.customerId !== undefined && b.customerId !== null && b.customerId !== "") {
    customerId = intOrNull(b.customerId);
    if (!customerId) return { error: "Kunde ungültig." };
  }
  const rawConds = b.conditions === undefined ? [] : b.conditions;
  if (!Array.isArray(rawConds)) return { error: "Bedingungen müssen eine Liste sein." };
  if (rawConds.length > MAX_CONDITIONS) return { error: `Höchstens ${MAX_CONDITIONS} Bedingungen.` };
  const allowed = new Set(fieldsFor(event));
  const conditions = [];
  for (let i = 0; i < rawConds.length; i++) {
    const c = rawConds[i] || {};
    const def = FIELDS[c.field];
    if (!def || !allowed.has(c.field)) return { error: `Bedingung ${i + 1}: Feld passt nicht zum Auslöser.` };
    if (!OPS_FOR_KIND[def.kind].includes(c.op)) return { error: `Bedingung ${i + 1}: Operator passt nicht zum Feld.` };
    let value = c.value;
    if (Array.isArray(value)) value = value.map((v) => String(v).trim()).filter(Boolean).join(", ");
    value = String(value ?? "").trim();
    if (!value) return { error: `Bedingung ${i + 1}: Wert fehlt.` };
    if (value.length > 200) return { error: `Bedingung ${i + 1}: Wert zu lang.` };
    if ((c.op === "greater_than" || c.op === "less_than") && !Number.isFinite(Number(value))) return { error: `Bedingung ${i + 1}: Zahl erwartet.` };
    if (def.kind === "group" && !valuesOf(value).every((v) => intOrNull(v))) return { error: `Bedingung ${i + 1}: Gerätegruppe wählen.` };
    conditions.push({ field: c.field, op: c.op, value });
  }
  const rawActions = b.actions;
  if (!Array.isArray(rawActions) || rawActions.length === 0) return { error: "Mindestens eine Aktion." };
  if (rawActions.length > MAX_ACTIONS) return { error: `Höchstens ${MAX_ACTIONS} Aktionen.` };
  const actions = [];
  const secrets = {};
  const used = new Set();
  for (let i = 0; i < rawActions.length; i++) {
    const raw = rawActions[i] || {};
    const keepKey = typeof raw.key === "string" && STEP_KEY.test(raw.key) && knownKeys.has(raw.key) && !used.has(raw.key) ? raw.key : null;
    const out = validateAction(raw, i, { trigger, existingSecret: keepKey ? existingSecrets[keepKey] || null : null, ssrf });
    if (out.error) return { error: out.error };
    const key = keepKey || (newKey ? newKey() : `k${i}${Date.now().toString(36)}`.slice(0, 16));
    used.add(key);
    out.action.key = key;
    actions.push(out.action);
    if (out.secret) secrets[key] = out.secret;
  }
  const cooldown = b.cooldownMinutes === undefined || b.cooldownMinutes === "" ? 60 : Number(b.cooldownMinutes);
  if (!Number.isInteger(cooldown) || cooldown < 5 || cooldown > 10080) return { error: "Abstand je Gerät: 5 Minuten bis 7 Tage." };
  const maxPerHour = b.maxPerHour === undefined || b.maxPerHour === "" ? 20 : Number(b.maxPerHour);
  if (!Number.isInteger(maxPerHour) || maxPerHour < 1 || maxPerHour > 100) return { error: "Höchstens je Stunde: 1 bis 100 Läufe." };
  if (loopRisk({ trigger: { event }, actions }) && cooldown < LOOP_COOLDOWN_MINUTES) {
    return { error: `Schleifenschutz: „${trigger.label}“ mit Skript oder Job — ein Skript oder Job kann das Gerät selbst neu starten und die Regel so immer wieder auslösen. Abstand je Gerät mindestens ${LOOP_COOLDOWN_MINUTES} Minuten (24 Stunden).` };
  }
  return {
    value: {
      name, description: String(b.description || "").trim().slice(0, 1000), customerId, enabled: b.enabled !== false,
      trigger: { event }, conditions, actions, secrets,
      cooldownMinutes: cooldown, maxPerHour, stopOnError: b.stopOnError === true, runInMaintenance: b.runInMaintenance === true,
    },
  };
}

// --- Wörter ------------------------------------------------------------------------------------
function triggerLabel(event) {
  const t = TRIGGER_BY_EVENT.get(event);
  return t ? t.label : String(event || "");
}
function actionLabel(a) {
  const def = a && ACTION_KINDS[a.kind];
  if (!def) return "unbekannte Aktion";
  if (a.kind === "restart_service") return `${a.params && a.params.mode === "restart" ? "Dienst neu starten" : "Dienst starten"}${a.params && a.params.service ? ` (${a.params.service})` : ""}`;
  if (a.kind === "add_tag" || a.kind === "remove_tag") return `${def.label}: ${a.params && a.params.tag ? a.params.tag : ""}`;
  if (a.kind === "set_maintenance") return `${def.label} (${a.params ? a.params.minutes : "?"} min)`;
  return def.label;
}
function describeActions(actions) {
  return (Array.isArray(actions) ? actions : []).map((a) => {
    const when = a.onlyIf === "previous_failed" ? " (bei Fehler)" : a.onlyIf === "previous_success" ? " (bei Erfolg)" : "";
    return `${actionLabel(a)}${when}`;
  }).join(" → ");
}
function describeCondition(c) {
  const def = c && FIELDS[c.field];
  return `${def ? def.label : c && c.field} ${OPERATOR_LABELS[c && c.op] || c && c.op} ${c && c.value}`;
}

// --- Vorlagen ----------------------------------------------------------------------------------
// requires.library: Bibliothekseintrag (data/script-library/index.json), der als Skript übernommen
// sein muss; die Route setzt scriptVersionId ein oder meldet „erst übernehmen".
const TEMPLATES = [
  {
    id: "service-restart",
    title: "Dienst gestoppt → Dienst starten, nach 2. Fehlschlag Ticket",
    rule: {
      name: "Dienst gestoppt: starten, sonst Ticket",
      trigger: { event: "alarm.raised" },
      conditions: [{ field: "alarm.check_type", op: "equals", value: "service_running" }],
      actions: [
        { kind: "restart_service", params: { service: "", mode: "start" }, onlyIf: "always" },
        { kind: "restart_service", params: { service: "", mode: "start" }, onlyIf: "previous_failed" },
        { kind: "create_ticket", params: { title: "", severity: "warning" }, onlyIf: "previous_failed" },
      ],
      cooldownMinutes: 60, maxPerHour: 20, stopOnError: false,
    },
  },
  {
    id: "disk-cleanup",
    title: "Platte unter 10 % → Temp aufräumen (Bibliotheksskript) + Ticket",
    requires: { library: "temp-cleanup", label: "Datenträgerbereinigung (Temp, Windows-Update-Cache)" },
    rule: {
      name: "Platte knapp: Temp aufräumen und Ticket",
      trigger: { event: "alarm.raised" },
      conditions: [{ field: "alarm.check_type", op: "equals", value: "disk_free_percent" }],
      actions: [
        { kind: "run_script", params: { scriptVersionId: null, args: { Apply: true } }, onlyIf: "always" },
        { kind: "create_ticket", params: { title: "Plattenplatz knapp — Temp wurde aufgeräumt", severity: "warning" }, onlyIf: "always" },
      ],
      cooldownMinutes: 720, maxPerHour: 20, stopOnError: false,
    },
  },
  {
    id: "software-watch",
    title: "Software XY installiert → Ticket + Teams",
    rule: {
      name: "Software XY installiert",
      trigger: { event: "software.installed" },
      conditions: [{ field: "software.name", op: "contains", value: "XY" }],
      actions: [
        { kind: "create_ticket", params: { title: "Software XY wurde installiert", severity: "info" }, onlyIf: "always" },
        { kind: "notify", params: { channel: "teams" }, onlyIf: "always" },
      ],
      cooldownMinutes: 1440, maxPerHour: 20, stopOnError: false,
    },
  },
];

// Für die Oberfläche: Katalog ohne Funktionen.
function publicMeta() {
  return {
    triggers: TRIGGERS.map((t) => ({ event: t.event, label: t.label, device: t.device, fields: fieldsFor(t.event) })),
    fields: Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, { label: f.label, kind: f.kind, ops: OPS_FOR_KIND[f.kind] }])),
    operators: OPERATOR_LABELS,
    actions: Object.fromEntries(Object.entries(ACTION_KINDS).map(([k, a]) => [k, { label: a.label, device: a.device }])),
    onlyIf: ONLY_IF_LABELS,
    channels: NOTIFY_CHANNELS,
    severities: TICKET_SEVERITIES,
    limits: { maxConditions: MAX_CONDITIONS, maxActions: MAX_ACTIONS, cooldownMin: 5, cooldownMax: 10080, maxPerHourMax: 100, maintMin: MAINT_MIN, maintMax: MAINT_MAX },
    loop: { triggers: LOOP_TRIGGERS, actions: REBOOT_CAPABLE, cooldownMin: LOOP_COOLDOWN_MINUTES },
  };
}

module.exports = {
  TRIGGERS, EVENT_TYPES, FIELDS, EVENT_FIELDS, DEVICE_FIELDS, OPERATORS, OPERATOR_LABELS, OPS_FOR_KIND, ACTION_KINDS, ONLY_IF, ONLY_IF_LABELS,
  TEMPLATES, MAX_CONDITIONS, MAX_ACTIONS, STEP_KEY, LOOP_TRIGGERS, REBOOT_CAPABLE, LOOP_COOLDOWN_MINUTES,
  fieldsFor, needsGroups, testCondition, matches, firstMiss, validateAction, validateRule, checkHttpsUrl, commandTypeOf, hasDeviceAction, loopRisk,
  triggerLabel, actionLabel, describeActions, describeCondition, publicMeta, hostOf,
};
