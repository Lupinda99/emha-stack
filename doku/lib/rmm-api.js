// Öffentliche API, RMM-Teil (Paket api-rmm, 2026-10-02): interne Routen /api/internal/rmm/api/* für
// den Service Desk (tickets/lib/public-api-rmm.js). tickets prüft Schlüssel, Bereich und — als
// schnelle Vorprüfung — das Recht des Besitzers; hier entscheidet doku selbst noch einmal.
//
// Absender: NUR tickets mit Dienst-Token (@emha/stack-core/service-auth, Allowlist ["tickets"]); hier
// nennt der Aufrufer den Nutzer, in dessen Namen Geräte neu gestartet werden. Fehlt das Token → 404.
//
// Wer handelt: der Besitzer des API-Schlüssels (Kopf X-Api-Actor, URI-kodiert), der Schlüsselname
// steht im Verlauf („via api (<Name>)", Kopf X-Api-Key-Name). Rechte des Besitzers wie in der
// Oberfläche, aber ohne Authentik-Gruppen (die sind ohne Anmeldung nicht prüfbar — wie bei den
// Schlüsseln in tickets: höchstens Rollen- bzw. Standardrechte, nie der Admin-Bypass).
//
// KEINE ZWEITE LOGIK: Lesen läuft über dieselben Bausteine wie die Oberfläche (Richtlinie
// policy-store, Gesundheit lib/health-score-store + lib/rmm-health, Sonderalarme lib/alert-kinds).
// Jede HANDLUNG geht über genau die Route der Oberfläche (POST /api/agents/:id/commands,
// …/patches/scan|install, …/wake, …/scripts/run, /api/alerts/:id/ack|resolve, /api/rmm/jobs/:id/run)
// — als Aufruf der eigenen App über 127.0.0.1 mit dem Besitzer als Nutzer (createLoopback). Damit
// gelten Recht, Richtlinie, Feature-Flags, Neustart-Bremse, Bedenkzeit und Verlauf unverändert;
// die Befehle tragen source 'api' (rmm-hold behandelt 'api' wie 'manual', also mit Bedenkzeit).
//
// Für die API zusätzlich (strenger als die Oberfläche, weil kein Mensch zusieht):
//   - Demo-Kunden (lib/demo-customers.js): lesen ja, jede Handlung 403 forbidden.
//   - Notaus (lib/command-guard haltState): abgelehnt (policy_denied) statt still in die
//     Warteschlange — die Oberfläche legt den Befehl an und er wartet; ein Skript erwartet eine Antwort.
//   - Vorfall-Modus am Gerät (Automatik angehalten): abgelehnt (policy_denied).
//   - Joblauf: höchstens MAX_JOB_TARGETS Geräte, rmm.mass.unlimited gilt nicht.
//   - Ausgaben höchstens 16 KB, nie Skriptkörper, nie geheime Parameter, nie BitLocker/LAPS.
//
// Antwortform wie die öffentliche API: { data, nextCursor? } bzw. { error: { code, message, … } }.
// Kunden erscheinen als zentrale Kennung (customer.centralId); tickets setzt seine eigene ID ein.
// Kundenbindung in SQL: nur Kunden, die nicht im Papierkorb, im Kundenstamm und aktiv sind.
//
// Ohne node_modules ladbar (CI-Lauf im nackten node:24-alpine): Express, Pool und Fachmodule kommen
// über deps herein bzw. werden erst beim Aufruf geladen.
"use strict";

const crypto = require("crypto");
const http = require("http");
const { unrestricted } = require("./rmm-scope");

const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_JOB_TARGETS = 50;
const ONLINE_MS = 15 * 60 * 1000; // wie lib/doku-events.js isOnline()
const MAX_PG_INTEGER = 2147483647;
const SEVERITIES = ["critical", "error", "warning", "info"];
const ALERT_STATUS = { open: ["open", "acknowledged", "suppressed"], resolved: ["resolved"] };
const DONE_STATES = ["success", "failed", "warning", "expired", "cancelled"];
const SEEN_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";
// Kundenbindung: lebender Kunde aus dem Kundenstamm (central_id) und dort aktiv.
const CUSTOMER_OK_SQL = (alias) => `${alias}.deleted_at IS NULL AND ${alias}.central_id IS NOT NULL AND ${alias}.active`;

// Aktionen am Gerät → Befehlstyp, Recht und Route der Oberfläche.
//   route "command"  POST /api/agents/:id/commands {type, params}
//   route "wake"     POST /api/agents/:id/wake (über einen Agenten am selben Standort)
//   route "scan"     POST /api/agents/:id/patches/scan
//   route "install"  POST /api/agents/:id/patches/install {updateIds, reboot}
const ACTIONS = Object.freeze({
  reboot: { command: "REBOOT", permission: "rmm.command.reboot", route: "command" },
  shutdown: { command: "SHUTDOWN", permission: "rmm.command.reboot", route: "command" },
  wake: { command: "WAKE_ON_LAN", permission: "rmm.power.wake", route: "wake" },
  patch_scan: { command: "PATCH_SCAN", permission: "rmm.patch.scan", route: "scan" },
  patch_install: { command: "PATCH_INSTALL", permission: "rmm.patch.install", route: "install" },
  inventory: { command: "RUN_INVENTORY", permission: "rmm.command.inventory", route: "command" },
  metrics: { command: "RUN_METRICS", permission: "rmm.command.inventory", route: "command" },
  service_restart: { command: "RESTART_SERVICE", permission: "rmm.command.service", route: "command" },
});
const ACTION_TYPES = Object.keys(ACTIONS);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --- kleine reine Helfer ------------------------------------------------------------------------
function iso(v) {
  if (v === null || v === undefined || v === "") return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function str(v, n) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, n) : null;
}
function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function intId(v) {
  const s = String(v == null ? "" : v);
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= MAX_PG_INTEGER ? n : null;
}
// Ausgabe auf höchstens 16 KB (Bytes, nicht Zeichen) kürzen, ohne ein Zeichen zu zerschneiden.
function cutOutput(text, max = MAX_OUTPUT_BYTES) {
  const s = String(text == null ? "" : text);
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= max) return { output: s, truncated: false };
  let end = max;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { output: buf.subarray(0, end).toString("utf8"), truncated: true };
}

// Gerätebezug der API: „g12" (dokumentiertes Gerät, wie GET /customers/:id/devices `key`), „12"
// (dasselbe) oder „a7" (Agent ohne verknüpftes Gerät). Alles andere: null.
function parseDeviceRef(raw) {
  const s = String(raw == null ? "" : raw).trim();
  let m = /^g?(\d{1,10})$/.exec(s);
  if (m && intId(m[1])) return { kind: "device", id: Number(m[1]) };
  m = /^a(\d{1,10})$/.exec(s);
  if (m && intId(m[1])) return { kind: "agent", id: Number(m[1]) };
  return null;
}
const deviceKeyOf = (deviceId, agentId) => (deviceId ? `g${deviceId}` : agentId ? `a${agentId}` : null);

function encodeCursor(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}
function decodeCursor(raw) {
  if (raw == null || raw === "") return { value: null };
  const s = String(raw);
  if (s.length > 200) return { error: true };
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? { value: v } : { error: true };
  } catch {
    return { error: true };
  }
}
function parseLimit(raw, def = 50, max = 100) {
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}
function parseIsoTime(raw) {
  if (raw == null || raw === "") return { value: null };
  const s = String(raw);
  if (s.length > 40 || !/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return { error: true };
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? { value: new Date(t).toISOString() } : { error: true };
}

// --- Prüfung der Eingaben (ablehnend, vor jeder Handlung) --------------------------------------
function plainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// POST /devices/:id/actions — { type, params? }. Liefert { value: {type, params} } oder { error }.
function validateAction(body) {
  if (!plainObject(body)) return { error: "JSON-Objekt im Rumpf erwartet." };
  for (const k of Object.keys(body)) if (!["type", "params"].includes(k)) return { error: `Unbekanntes Feld „${k.slice(0, 40)}“.` };
  const type = String(body.type || "");
  if (!ACTION_TYPES.includes(type)) return { error: `type: ${ACTION_TYPES.join(", ")}.` };
  const p = body.params === undefined || body.params === null ? {} : body.params;
  if (!plainObject(p)) return { error: "params: Objekt erwartet." };
  const allowed = { service_restart: ["service"], patch_install: ["updateIds", "reboot"] }[type] || [];
  for (const k of Object.keys(p)) if (!allowed.includes(k)) return { error: `params.${k.slice(0, 40)}: für „${type}“ nicht vorgesehen.` };
  if (type === "service_restart") {
    const service = typeof p.service === "string" ? p.service.trim() : "";
    if (!service || service.length > 256 || /[\u0000-\u001f]/.test(service)) return { error: "params.service: Dienstname (1–256 Zeichen) erforderlich." };
    return { value: { type, params: { service } } };
  }
  if (type === "patch_install") {
    if (!Array.isArray(p.updateIds) || p.updateIds.length === 0 || p.updateIds.length > 200) return { error: "params.updateIds: Liste mit 1–200 Update-Kennungen (GUID)." };
    const ids = [];
    for (const raw of p.updateIds) {
      const s = String(raw == null ? "" : raw).toLowerCase();
      if (!GUID.test(s)) return { error: "params.updateIds: jede Kennung als GUID (wie in GET /devices/:id/inventory → patches)." };
      if (!ids.includes(s)) ids.push(s);
    }
    const reboot = p.reboot === undefined ? "policy" : String(p.reboot);
    if (!["policy", "now"].includes(reboot)) return { error: "params.reboot: policy (Vorgabe, nach Richtlinie) oder now (direkt danach neu starten)." };
    return { value: { type, params: { updateIds: ids, reboot } } };
  }
  return { value: { type, params: {} } };
}

// POST /devices/:id/scripts/:scriptId/run — { params?, timeoutSeconds? }.
// timeoutSeconds: das Zeitlimit gehört zur Skriptversion (Bibliothek) und lässt sich in der
// Oberfläche nicht je Lauf ändern — die API nimmt deshalb nur genau dieses Limit an (oder keins).
function validateScriptRun(body, version) {
  const b = body === undefined || body === null ? {} : body;
  if (!plainObject(b)) return { error: "JSON-Objekt im Rumpf erwartet." };
  for (const k of Object.keys(b)) if (!["params", "timeoutSeconds"].includes(k)) return { error: `Unbekanntes Feld „${k.slice(0, 40)}“.` };
  const params = b.params === undefined || b.params === null ? {} : b.params;
  if (!plainObject(params)) return { error: "params: Objekt mit den Skriptparametern erwartet." };
  if (Object.keys(params).length > 50) return { error: "params: höchstens 50 Werte." };
  if (b.timeoutSeconds !== undefined && b.timeoutSeconds !== null) {
    const t = Number(b.timeoutSeconds);
    if (!Number.isInteger(t) || !version || t !== Number(version.timeout_seconds)) {
      return { error: `timeoutSeconds: das Zeitlimit legt die Skriptversion fest (${version ? version.timeout_seconds : "?"} s); weglassen oder genau diesen Wert angeben.` };
    }
  }
  return { value: { args: params } };
}

// POST /jobs/:id/run — { deviceIds? } oder { groupId? } (nie beides).
function validateJobRun(body) {
  const b = body === undefined || body === null ? {} : body;
  if (!plainObject(b)) return { error: "JSON-Objekt im Rumpf erwartet." };
  for (const k of Object.keys(b)) if (!["deviceIds", "groupId"].includes(k)) return { error: `Unbekanntes Feld „${k.slice(0, 40)}“.` };
  if (b.deviceIds !== undefined && b.groupId !== undefined) return { error: "deviceIds oder groupId — nicht beides." };
  if (b.deviceIds !== undefined) {
    if (!Array.isArray(b.deviceIds) || b.deviceIds.length === 0 || b.deviceIds.length > MAX_JOB_TARGETS) {
      return { error: `deviceIds: Liste mit 1–${MAX_JOB_TARGETS} Geräten (g<id> oder a<id>).` };
    }
    const refs = [];
    for (const raw of b.deviceIds) {
      const r = parseDeviceRef(raw);
      if (!r) return { error: "deviceIds: jedes Gerät als g<id> oder a<id>." };
      refs.push(r);
    }
    return { value: { refs } };
  }
  if (b.groupId !== undefined) {
    const g = intId(b.groupId);
    if (!g) return { error: "groupId: positive ganze Zahl." };
    return { value: { groupId: g } };
  }
  return { value: {} };
}

// --- Antworten der Oberflächen-Routen → einheitliche Fehler ------------------------------------
function mapUiError(r) {
  const d = r && r.data && typeof r.data === "object" ? r.data : {};
  const msg = (typeof d.error === "string" && d.error) || "Unbekannter Fehler.";
  if (r.status === 400) return { status: 400, code: "validation_error", message: msg };
  if (r.status === 403) {
    if (d.permission) return { status: 403, code: "forbidden", message: `Dem Besitzer des Schlüssels fehlt das Recht „${d.permissionLabel || d.permission}“.`, extra: { permission: d.permission } };
    // 403 ohne fehlendes Recht = Richtlinie oder Feature-Flag (gelbe Hinweisleiste der Oberfläche).
    return { status: 403, code: "policy_denied", message: msg, extra: d.policy ? { policy: d.policy } : {} };
  }
  if (r.status === 404) return { status: 404, code: "not_found", message: "Nicht gefunden." };
  if (r.status === 409 && d.code === "special-alert") return { status: 409, code: "not_resolvable", message: msg };
  if (r.status === 409) return { status: 409, code: "conflict", message: msg };
  if (r.status === 429) return { status: 429, code: "rate_limited", message: msg };
  if (r.status === 503) return { status: 503, code: "permissions_unavailable", message: msg };
  return { status: 500, code: "internal_error", message: "Interner Fehler." };
}

// Antwort einer Handlung: gestartet oder in der Bedenkzeit (202, releaseAt).
function heldOrQueued(r, idField = "id") {
  const d = r.data || {};
  const id = d[idField] || null;
  if (r.status === 202 || d.held === true) {
    return {
      status: 202,
      body: { data: { [idField === "runId" ? "runId" : "commandId"]: id, status: "held", releaseAt: iso(d.holdUntil || d.hold_until), holdId: d.holdId || null,
        message: str(d.message, 300) || "Bedenkzeit: die Aktion läuft nach Ablauf, falls niemand abbricht." } },
    };
  }
  return null;
}

// --- Formen der Antwort (Positivliste) ---------------------------------------------------------
function customerRef(row) {
  return row && row.central_id ? { centralId: String(row.central_id), name: str(row.customer_name, 200) } : null;
}

function ampelAv(av) {
  if (!av) return { state: "unbekannt", word: "nicht überwacht" };
  if ((av.threatsOpen || 0) > 0) return { state: "kritisch", word: "Bedrohung offen" };
  if (["none", "off", "rtp_off"].includes(av.status)) return { state: "kritisch", word: "kein wirksamer Schutz" };
  if (av.status === "outdated" || av.status === "unknown") return { state: "warnung", word: av.status === "outdated" ? "Signaturen veraltet" : "Zustand unbekannt" };
  return { state: "ok", word: "in Ordnung" };
}
function ampelBackup(b) {
  if (!b || !b.jobs) return { state: "unbekannt", word: "nicht überwacht" };
  if (b.failed > 0) return { state: "kritisch", word: "letzte Sicherung fehlgeschlagen" };
  if (b.staleDays !== null && b.staleDays !== undefined && b.staleDays > 3) return { state: "warnung", word: "länger als 3 Tage ohne Erfolg" };
  return { state: "ok", word: "in Ordnung" };
}

function disksOf(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.filter((d) => d && typeof d === "object").slice(0, 26).map((d) => {
    const free = num(d.freeGb);
    const total = num(d.totalGb);
    return { drive: str(d.drive, 10), freeGb: free, totalGb: total, freePercent: free !== null && total ? Math.round((free / total) * 100) : null };
  });
}

// Inventar eines Geräts. x = { device, agent, metrics, upload, patches, software, health, inputs, now }.
function inventoryDto(x) {
  const d = x.device || null;
  const a = x.agent || null;
  const m = x.metrics || null;
  const server = x.upload && plainObject(x.upload.server) ? x.upload.server : {};
  const now = x.now || Date.now();
  const seen = a ? iso(a.seen || a.last_seen_at) : null;
  const ips = [...new Set([a && a.ip_address, d && d.ip_adresse].flatMap((v) => String(v || "").split(/[\s,;]+/)).map((v) => v.trim()).filter(Boolean))].slice(0, 20);
  const macs = [...new Set([a && a.mac_address, d && d.mac_adresse].flatMap((v) => String(v || "").split(/[\s,;]+/)).map((v) => v.trim().toUpperCase()).filter(Boolean))].slice(0, 20);
  const p = x.patches || {};
  const sw = x.software || {};
  const health = x.health || null;
  return {
    key: deviceKeyOf(d && d.id, a && a.id),
    customer: customerRef(x.customer),
    identity: {
      name: str(d ? d.name : a && a.hostname, 200),
      hostname: str(a && a.hostname, 200),
      kind: str(d && d.geraetetyp, 120),
      location: str(d && d.location_name, 200),
      role: str(x.role, 60),
    },
    os: { name: str((a && a.os) || (d && d.os), 200), build: str(server.osBuild || server.build || server.osVersion, 60) },
    hardware: {
      manufacturer: str(server.manufacturer, 120),
      model: str(server.model, 120),
      serial: str((d && d.serial) || (a && a.serial), 120),
      warrantyUntil: str(d && d.warranty_until, 20),
    },
    network: { ips, macs },
    agent: a ? {
      id: a.id,
      version: str(a.agent_version, 40),
      status: str(a.status, 20),
      serviceMode: a.service_mode === true,
      lastSeenAt: seen,
      online: seen ? now - new Date(seen).getTime() < ONLINE_MS : false,
    } : null,
    metrics: m ? {
      collectedAt: iso(m.collected_at),
      cpuPercent: m.cpu_percent === null || m.cpu_percent === undefined ? null : Math.round(Number(m.cpu_percent)),
      memPercent: m.mem_percent === null || m.mem_percent === undefined ? null : Math.round(Number(m.mem_percent)),
      memTotalGb: num(m.mem_total_gb),
      disks: disksOf(m.disks),
      uptimeSeconds: num(m.uptime_seconds),
      loggedOnUser: str(m.logged_on_user, 120),
      pendingReboot: m.pending_reboot === null || m.pending_reboot === undefined ? null : m.pending_reboot === true,
      defenderOk: m.defender_ok === null || m.defender_ok === undefined ? null : m.defender_ok === true,
      firewallOk: m.firewall_ok === null || m.firewall_ok === undefined ? null : m.firewall_ok === true,
    } : null,
    patches: { pending: Number(p.pending) || 0, failed: Number(p.failed) || 0, lastScanAt: iso(p.lastScanAt), lastInstallAt: iso(p.lastInstallAt) },
    softwareUpdates: { available: Number(sw.available) || 0, scannedAt: iso(sw.scannedAt) },
    antivirus: ampelAv(x.inputs ? x.inputs.av : null),
    backup: ampelBackup(x.inputs ? x.inputs.backup : null),
    health: health && health.score !== undefined && health.score !== null ? { score: health.score, level: health.level, word: health.word } : null,
  };
}

function softwareDto(row, { available = null, cves = 0 } = {}) {
  return {
    name: str(row.name, 300),
    version: str(row.version, 100),
    publisher: str(row.publisher, 200),
    installDate: str(row.install_date, 20),
    architecture: str(row.arch, 20),
    availableVersion: str(available, 100),
    cveCount: Number(cves) || 0,
  };
}

function alertDto(row, { special = () => false } = {}) {
  return {
    id: row.id,
    title: str(row.title, 300),
    detail: str(row.detail, 1000),
    severity: str(row.severity, 20),
    status: str(row.status, 20),
    kind: str(row.kind, 30),
    resolvable: !special(row.kind),
    device: { key: deviceKeyOf(row.general_device_id, row.general_device_id ? null : row.agent_id), name: str(row.device_name, 200) },
    customer: customerRef(row),
    openedAt: iso(row.opened_at),
    acknowledgedAt: iso(row.acknowledged_at),
    acknowledgedBy: str(row.acknowledged_by, 150),
    resolvedAt: iso(row.resolved_at),
    resolvedBy: str(row.resolved_by, 150),
  };
}

function scriptDto(row) {
  const params = Array.isArray(row.parameters) ? row.parameters : [];
  return {
    id: row.id,
    name: str(row.name, 120),
    description: str(row.description, 500),
    language: str(row.language, 20),
    category: str(row.category, 80),
    customer: row.customer_id ? customerRef(row) : null,
    version: row.version === null || row.version === undefined ? null : Number(row.version),
    versionId: row.version_id || null,
    timeoutSeconds: row.timeout_seconds === null || row.timeout_seconds === undefined ? null : Number(row.timeout_seconds),
    publishedAt: iso(row.published_at),
    // Parameter mit Typ; Vorgaben für geheime Parameter gibt es nicht (scripts.js).
    parameters: params.filter(plainObject).slice(0, 50).map((p) => ({
      name: str(p.name, 60), label: str(p.label, 80), type: str(p.type, 20), required: p.required === true,
      ...(Array.isArray(p.choices) ? { choices: p.choices.slice(0, 50).map((c) => String(c).slice(0, 100)) } : {}),
      ...(p.default !== undefined && p.type !== "secret" ? { default: p.default } : {}),
    })),
  };
}

// Befehl: Zustand, Exit-Code, gekürzte Ausgabe — nie params (PowerShell-Text, Skript-Argumente)
// und nie secret_params. mayOutput: Recht des Befehlstyps (wie GET /api/commands/:id).
function commandDto(row, { mayOutput = false, label = null } = {}) {
  const cut = mayOutput ? cutOutput(row.output) : { output: null, truncated: false };
  return {
    id: row.id,
    type: str(row.type, 40),
    label: str(label, 80),
    source: str(row.source, 20),
    status: str(row.status, 20),
    done: DONE_STATES.includes(row.status),
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    output: cut.output,
    outputTruncated: cut.truncated,
    outputHidden: !mayOutput && !!row.output,
    device: { key: deviceKeyOf(row.general_device_id, row.general_device_id ? null : row.agent_id), name: str(row.device_name || row.hostname, 200) },
    customer: customerRef(row),
    createdBy: str(row.created_by, 150),
    createdAt: iso(row.created_at),
    releaseAt: row.status === "held" ? iso(row.hold_until) : null,
    deliveredAt: iso(row.delivered_at),
    finishedAt: iso(row.finished_at),
    expiresAt: iso(row.expires_at),
  };
}

function stepsDto(steps, labelOf) {
  return (Array.isArray(steps) ? steps : []).slice(0, 50).map((s) => ({
    type: str(s && s.type, 40),
    label: str(labelOf(s && s.type), 80),
    ...(s && s.script ? { script: { name: str(s.script.name, 120), version: num(s.script.version) } } : {}),
  }));
}
function countsDto(c) {
  const src = plainObject(c) ? c : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) if (/^[a-z_]{1,20}$/.test(k)) out[k] = Number(v) || 0;
  return out;
}
function jobDto(row, { labelOf, scheduleText = null } = {}) {
  return {
    id: row.id,
    name: str(row.name, 200),
    description: str(row.description, 1000),
    customer: row.customer_id ? customerRef(row) : null,
    steps: stepsDto(row.steps, labelOf),
    schedule: str(scheduleText, 200),
    enabled: row.enabled === true,
    pausedReason: str(row.paused_reason, 300),
    nextRunAt: iso(row.next_run_at),
    lastRunAt: iso(row.last_run_at),
    lastRun: row.last_run_id ? { id: row.last_run_id, finishedAt: iso(row.last_run_finished), counts: countsDto(row.last_run_counts) } : null,
  };
}
function runDto(row) {
  return {
    id: row.id,
    jobId: row.job_id || null,
    name: str(row.job_name, 200),
    trigger: str(row.trigger, 30),
    startedBy: str(row.started_by, 150),
    startedAt: iso(row.started_at),
    expiresAt: iso(row.expires_at),
    finishedAt: iso(row.finished_at),
    cancelledAt: iso(row.cancelled_at),
    counts: countsDto(row.counts),
  };
}
function runTargetDto(t) {
  return {
    device: { key: deviceKeyOf(t.general_device_id, t.general_device_id ? null : t.agent_id), name: str(t.hostname, 200) },
    status: str(t.status, 20),
    detail: str(t.detail, 300),
    step: t.step_index === null || t.step_index === undefined ? null : Number(t.step_index),
    command: t.command_id ? { id: t.command_id, type: str(t.command_type, 40), status: str(t.command_status, 20), exitCode: t.exit_code === null || t.exit_code === undefined ? null : Number(t.exit_code), finishedAt: iso(t.command_finished_at) } : null,
  };
}

// Richtlinie: Wert und Herkunft je Einstellung (nur Schlüssel aus dem Katalog policies.SETTINGS).
function policyDto(eff, settings) {
  const values = eff && eff.values ? eff.values : {};
  const sources = eff && eff.sources ? eff.sources : {};
  const out = {};
  for (const key of Object.keys(settings || {})) {
    if (!(key in values)) continue;
    const s = sources[key];
    out[key] = {
      value: values[key],
      label: str(settings[key].label, 120),
      source: s ? { scope: str(s.scope, 20) || (s.default ? "default" : null), label: str(s.label, 200) } : { scope: "default", label: "Vorgabe" },
    };
  }
  return { role: str(eff && eff.role, 60), settings: out };
}

function customerRmmDto(summary, health, customer) {
  const s = summary || {};
  const counts = s.counts || {};
  const al = s.alerts || {};
  const avState = (counts["av-bedrohung"] || 0) + (counts["av-fehlt"] || 0) > 0 ? "kritisch" : (counts["av-veraltet"] || 0) > 0 ? "warnung" : "ok";
  const bkState = (counts.backup || 0) > 0 ? "kritisch" : (counts["backup-warnung"] || 0) > 0 ? "warnung" : "ok";
  const word = { ok: "in Ordnung", warnung: "Warnung", kritisch: "kritisch" };
  return {
    customer: customerRef(customer),
    devices: { documented: Number(s.devices) || 0, withAgent: Number(s.agentDevices) || 0, online: Number(counts.online) || 0, offline: Number(s.buckets && s.buckets.offline) || 0 },
    alertsOpen: { critical: Number(al.critical) || 0, warning: Number(al.warning) || 0, info: Number(al.info) || 0, total: Number(al.total) || 0 },
    updatesPending: { devices: Number(counts.updates) || 0, updates: Number(s.units && s.units.updates) || 0, pendingReboot: Number(counts.neustart) || 0 },
    softwareUpdates: { devices: Number(counts["sw-updates"]) || 0 },
    antivirus: { state: avState, word: word[avState], missing: Number(counts["av-fehlt"]) || 0, threats: Number(counts["av-bedrohung"]) || 0, outdated: Number(counts["av-veraltet"]) || 0 },
    backup: { state: bkState, word: word[bkState], failing: Number(counts.backup) || 0, warnings: Number(counts["backup-warnung"]) || 0 },
    health: health && health.available ? { score: health.score, level: health.level, word: health.word, day: str(health.day, 10) } : null,
  };
}

// --- Aufruf der eigenen App als Besitzer (127.0.0.1) -------------------------------------------
// Wie tickets/lib/public-api.js createDispatcher: dieselbe Express-App auf einem zweiten,
// nur lokal lauschenden Port. Die App-Sperre bekommt INTERNAL_SECRET (wie von Caddy), die
// CSRF-Prüfung Sec-Fetch-Site: same-origin, der Nutzer kommt als X-Authentik-Username OHNE
// Gruppen. X-Via-Api trägt eine prozessweite Zufallsmarke — nur dieser Aufruf kennt sie, ein
// Browser kann damit nichts als „via api" ausgeben.
// Mailadresse des Schlüssel-Besitzers für den Verlauf (Review rl-w1, Befund 9): die Oberfläche schreibt
// X-Authentik-Email, sonst den Benutzernamen (currentUser) — über die API kam nur der Benutzername an,
// dieselbe Person stand also mal als Mail, mal als Name im Verlauf. Quelle ist das Verzeichnis aus
// settings (lib/settings-users.js, GET /api/internal/users; die Kante doku → settings gibt es schon),
// 5 min zwischengespeichert, nach einem Fehlschlag 30 s. Unbekannt oder settings weg → "" (dann wie
// bisher der Benutzername). Nur Anzeige: Rechte rechnet doku weiter über den Benutzernamen.
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/;
// Authentik-Uid (Hex/Kennung) — nur druckbar, ohne Trenner; alles andere wird nicht weitergereicht.
const UID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
function createOwnerEmail({ fetchUsers, ttlMs = 5 * 60 * 1000, failTtlMs = 30 * 1000, now = () => Date.now() } = {}) {
  let cache = null;
  let pending = null;
  function load() {
    if (cache && now() - cache.at < cache.ttl) return Promise.resolve(cache.map);
    if (!pending) {
      pending = (async () => {
        let users = null;
        try { users = await fetchUsers(); } catch { users = null; }
        const map = new Map();
        for (const u of Array.isArray(users) ? users : []) {
          const email = String((u && u.email) || "").trim();
          if (u && u.username && EMAIL_RE.test(email)) map.set(String(u.username).toLowerCase(), email);
        }
        // Fehlschlag: den letzten bekannten Stand behalten, aber bald wieder fragen.
        cache = Array.isArray(users) ? { at: now(), ttl: ttlMs, map } : { at: now(), ttl: failTtlMs, map: cache ? cache.map : map };
        return cache.map;
      })().finally(() => { pending = null; });
    }
    return pending;
  }
  return async function ownerEmail(username) {
    const u = String(username || "").trim().toLowerCase();
    if (!u || typeof fetchUsers !== "function") return "";
    try { return (await load()).get(u) || ""; } catch { return ""; }
  };
}

function createLoopback(app, { secret, nonce }) {
  let ready = null;
  function server() {
    if (!ready) {
      ready = new Promise((resolve, reject) => {
        const s = http.createServer(app);
        s.on("error", reject);
        s.listen(0, "127.0.0.1", () => {
          s.unref();
          resolve(s);
        });
      });
    }
    return ready;
  }
  // Authentik-Köpfe kommen in der App als Latin-1 an und werden nach UTF-8 umgedeutet (headerUtf8).
  const enc = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
  async function call({ method, path, body, actor, keyName, requestId, email = "", uid = "" }) {
    const s = await server();
    const mail = String(email || "").trim();
    // Authentik-Uid des Besitzers (Kundenkreis, Review N2), nur wenn tickets sie mitschickt.
    const uidValue = String(uid || "").trim();
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
    // App-Sperre mit dem eigenen INTERNAL_SECRET (dauerhaft, wie Caddy) — nach serviceHeaders gesetzt,
    // die X-Internal-Auth bewusst entfernt.
    const headers = require("@emha/stack-core/service-auth").serviceHeaders("doku", {
      iss: "doku",
      headers: {
        "X-Authentik-Username": enc(actor),
        "X-Authentik-Name": enc(actor),
        ...(EMAIL_RE.test(mail) ? { "X-Authentik-Email": enc(mail) } : {}),
        ...(UID_RE.test(uidValue) ? { "X-Authentik-Uid": uidValue } : {}),
        "X-Authentik-Groups": "",
        "Sec-Fetch-Site": "same-origin",
        "X-Via-Api": `${nonce}.${encodeURIComponent(String(keyName || "").slice(0, 80))}`,
        Accept: "application/json",
      },
    });
    Object.assign(headers, require("@emha/stack-core/http").appLockHeaders(secret));
    if (requestId) headers["X-Request-Id"] = String(requestId).slice(0, 64);
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(payload.length);
    }
    return new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: s.address().port, method, path, headers, timeout: 30000 }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          let data = null;
          try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { data = null; }
          resolve({ status: res.statusCode, data });
        });
      });
      r.on("timeout", () => r.destroy(new Error("Zeitüberschreitung")));
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }
  function close() {
    if (ready) ready.then((s) => s.close(), () => {});
  }
  return { call, close };
}

// Middleware NACH requestContext: echte X-Via-Api-Marke → req.viaApi und „via api (<Name>)" im
// Kontext (logAudit hängt es an jeden Verlaufseintrag dieser Anfrage). Falsche Marke: ignoriert.
function viaApiMiddleware(nonce) {
  const want = Buffer.from(String(nonce || ""), "utf8");
  return function viaApi(req, res, next) {
    const raw = String((req.get && req.get("x-via-api")) || "");
    const dot = raw.indexOf(".");
    if (want.length >= 16 && dot > 0) {
      const got = Buffer.from(raw.slice(0, dot), "utf8");
      if (got.length === want.length && crypto.timingSafeEqual(got, want)) {
        let name = "";
        try { name = decodeURIComponent(raw.slice(dot + 1)); } catch { name = ""; }
        name = name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80) || "ohne Namen";
        req.viaApi = { keyName: name };
        if (req.ctx) req.ctx.via = `via api (${name})`;
      }
    }
    next();
  };
}
// Herkunft eines Befehls für command-queue.enqueue: 'api' nur mit echter Marke.
function commandSource(req) {
  return req && req.viaApi ? "api" : "manual";
}

// --- Router --------------------------------------------------------------------------------------
function fail(res, status, code, message, extra = {}) {
  return res.status(status).json({ error: { code, message, ...extra } });
}

// deps:
//   getPool()                         pg-Pool
//   dispatch({method,path,body,actor,keyName,requestId}) → {status, data}   (createLoopback().call)
//   ownerPermissions(username) → Set   Rechte des Besitzers wie getPermissions() ohne Gruppen
//   ownerScope(username, uid?) → Scope Kundenkreis des Besitzers (stack-scope forUser), optional —
//                                      fehlt er, liest die API ungefiltert (nur Tests/alte Verdrahtung)
//   ownerEmail(username) → string      Mailadresse für den Verlauf (createOwnerEmail), optional
//   authenticate(req) → {ok}          Dienst-Token, nur tickets (Vorgabe: lib/service-auth)
//   demoAmong(db, ids) → Set           lib/demo-customers.among
//   haltState(db, agent) → {all, scripts}
//   incidentPaused(db, deviceId)      lib/incidents.automationPausedFor
//   flagEnabled(db, flag, ctx)        feature-flags.isEnabled
//   flagOffText(flag)                 feature-flags.offSentence
//   effectivePolicy(db, agent)        policy-store.effectiveForAgent
//   policyAllows(values, cap, level)  policies.allows
//   policySettings                    policies.SETTINGS
//   refusal(db, agent, type, opts)    command-queue.refusal
//   commandDef(type)                  command-state.commandDef
//   isSpecialAlert(kind)              lib/alert-kinds.isSpecial
//   healthOf(db, agentRow) → {inputs, health}       (lib/health-score-store + lib/health-score)
//   customerSummary(db, customerId) → summaryFor()  (lib/rmm-health)
//   customerHealth(db, customerId)                  (lib/health-score-store.customerHealth)
//   resolveJobTargets(db, job, {groupId}) → agents  (job-engine.resolveTargets)
//   scheduleText(schedule)                           (job-schedule.describe)
//   now()
function rmmApiRouter(deps) {
  const d = { now: () => Date.now(), ...deps };
  const pool = () => d.getPool();
  const authenticate = d.authenticate || ((req) => {
    const sa = require("@emha/stack-core/service-auth");
    // Nur Token von tickets (siehe Kopf).
    const r = sa.authenticateService(req, { app: "doku", allow: ["tickets"] });
    return { ok: r.ok && req.serviceAuthVia === "token" && req.serviceCaller === "tickets" };
  });
  const labelOf = (type) => {
    const def = d.commandDef ? d.commandDef(type) : null;
    return def ? def.label : type;
  };

  // ---- gemeinsame Abfragen ----
  async function loadDevice(ref) {
    const db = pool();
    let row;
    if (ref.kind === "device") {
      row = (await db.query(
        `SELECT gd.id AS device_id, ag.id AS agent_id, c.id AS customer_id, c.central_id, c.name AS customer_name
           FROM general_devices gd
           JOIN customers c ON c.id = gd.customer_id AND ${CUSTOMER_OK_SQL("c")}
           LEFT JOIN LATERAL (SELECT id FROM rmm_agents WHERE general_device_id = gd.id AND customer_id = gd.customer_id AND status <> 'revoked'
                               ORDER BY last_seen_at DESC NULLS LAST LIMIT 1) ag ON true
          WHERE gd.id = $1`, [ref.id])).rows[0];
    } else {
      row = (await db.query(
        `SELECT a.general_device_id AS device_id, a.id AS agent_id, c.id AS customer_id, c.central_id, c.name AS customer_name
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND ${CUSTOMER_OK_SQL("c")}
          WHERE a.id = $1 AND a.status <> 'revoked'`, [ref.id])).rows[0];
    }
    if (!row) return null;
    const agent = row.agent_id ? (await db.query(`SELECT a.*, ${SEEN_SQL} AS seen FROM rmm_agents a WHERE a.id = $1`, [row.agent_id])).rows[0] || null : null;
    return { deviceId: row.device_id || null, agent, customer: { id: row.customer_id, central_id: row.central_id, customer_name: row.customer_name } };
  }
  async function isDemo(customerId) {
    if (!d.demoAmong) return false;
    return (await d.demoAmong(pool(), [customerId])).has(Number(customerId));
  }
  function permit(req, res, perm) {
    if (req.apiPerms.has(perm)) return true;
    fail(res, 403, "forbidden", `Dem Besitzer des Schlüssels fehlt das Recht „${perm}“.`, { permission: perm });
    return false;
  }
  // Mit der Mailadresse des Besitzers (createOwnerEmail), damit der Verlauf ihn so nennt wie die Oberfläche.
  const dispatch = async (req, args) => d.dispatch({
    ...args, actor: req.apiActor, keyName: req.apiKeyName, requestId: req.get ? req.get("x-request-id") : "",
    ...(req.apiActorUid ? { uid: req.apiActorUid } : {}),
    ...(d.ownerEmail ? { email: await d.ownerEmail(req.apiActor) } : {}),
  });

  // Kundenkreis des Besitzers (Spec 4.5, P6): req.apiScope aus d.ownerScope. Ein Kunde außerhalb ist
  // „nicht gefunden" — dieselbe Antwort wie eine unbekannte ID. Ohne ownerScope (alte Verdrahtung,
  // Tests): ungefiltert wie bisher. Zeilen ohne Kunden (global) prüft der Aufrufer selbst.
  const visible = (req, customerId) => !req.apiScope || req.apiScope.has(customerId);
  const scopeSql = (req, column) => (req.apiScope ? req.apiScope.sql(column) : "TRUE");
  const scopeSqlOrGlobal = (req, column) => (req.apiScope ? req.apiScope.sqlOrGlobal(column) : "TRUE");
  const loadVisibleDevice = async (req, ref) => {
    const found = await loadDevice(ref);
    return found && visible(req, found.customer.id) ? found : null;
  };

  // Wächter der API vor jeder Handlung an einem Agenten (Reihenfolge = Wichtigkeit der Meldung).
  // Liefert null oder { status, code, message }.
  async function actionGuard(agent, def, { params = {}, refusalCheck = true } = {}) {
    const db = pool();
    if (await isDemo(agent.customer_id)) return { status: 403, code: "forbidden", message: "Demo-Kunde: Aktionen über die API sind gesperrt (lesen geht)." };
    const halt = await d.haltState(db, agent);
    if (halt.all) return { status: 403, code: "policy_denied", message: "Notaus: Befehle an dieses Gerät sind angehalten." };
    if (halt.scripts && def && ["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD"].includes(def.type)) return { status: 403, code: "policy_denied", message: "Notaus: Skripte sind angehalten (Stufe „Skripte und Automatik“)." };
    if (agent.general_device_id && d.incidentPaused && (await d.incidentPaused(db, agent.general_device_id))) {
      return { status: 403, code: "policy_denied", message: "Gerät im Vorfall-Modus: Aktionen über die API sind angehalten." };
    }
    if (!def) return null;
    const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
    if (def.flag && !(await d.flagEnabled(db, def.flag, ctx))) return { status: 403, code: "policy_denied", message: d.flagOffText(def.flag), flag: def.flag };
    if (def.capability) {
      const eff = await d.effectivePolicy(db, agent);
      if (!d.policyAllows(eff.values, def.capability, def.capabilityLevel)) {
        const by = (eff.sources && eff.sources[def.capability] && eff.sources[def.capability].label) || "Vorgabe";
        return { status: 403, code: "policy_denied", message: `Die Richtlinie dieses Geräts erlaubt das nicht (${def.capability}, gesetzt durch: ${by}).`, policy: def.capability };
      }
    }
    if (refusalCheck && d.refusal) {
      const why = await d.refusal(db, agent, def.type, { source: "api", params });
      if (why) return { status: 409, code: "conflict", message: why };
    }
    return null;
  }
  function sendGuard(res, g) {
    const extra = {};
    if (g.policy) extra.policy = g.policy;
    if (g.flag) extra.flag = g.flag;
    return fail(res, g.status, g.code, g.message, extra);
  }
  function sendUi(res, r) {
    const e = mapUiError(r);
    return fail(res, e.status, e.code, e.message, e.extra || {});
  }

  // ---- Handler ----
  async function inventory(req, res, ref) {
    if (!permit(req, res, "rmm.view")) return;
    const found = await loadVisibleDevice(req, ref);
    if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    const db = pool();
    const a = found.agent;
    const device = found.deviceId ? (await db.query(
      `SELECT gd.id, gd.name, gd.geraetetyp, gd.os, gd.serial, gd.ip_adresse, gd.mac_adresse, gd.warranty_until, COALESCE(l.name, '') AS location_name
         FROM general_devices gd LEFT JOIN locations l ON l.id = gd.location_id WHERE gd.id = $1`, [found.deviceId])).rows[0] || null : null;
    const metrics = found.deviceId ? (await db.query(
      `SELECT collected_at, cpu_percent, mem_percent, mem_total_gb, disks, uptime_seconds, logged_on_user, pending_reboot, defender_ok, firewall_ok
         FROM rmm_device_metrics WHERE general_device_id = $1 ORDER BY collected_at DESC LIMIT 1`, [found.deviceId])).rows[0] || null : null;
    let upload = null;
    let patches = {};
    let software = {};
    let role = null;
    let hv = { inputs: null, health: null };
    if (a) {
      upload = (await db.query(
        `SELECT payload->'server' AS server FROM rmm_inventory_uploads WHERE agent_id = $1 ORDER BY received_at DESC LIMIT 1`, [a.id])).rows[0] || null;
      const pc = (await db.query(
        `SELECT count(*) FILTER (WHERE status IN ('detected', 'installing', 'reboot_required', 'failed'))::int AS pending,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
           FROM rmm_device_patches WHERE agent_id = $1`, [a.id])).rows[0] || {};
      patches = { pending: pc.pending, failed: pc.failed, lastScanAt: a.last_patch_scan_at, lastInstallAt: a.last_patch_install_at };
      const su = (await db.query(`SELECT count(*)::int AS n FROM rmm_device_software_upgrades WHERE agent_id = $1`, [a.id])).rows[0] || {};
      software = { available: su.n, scannedAt: a.upgrades_scanned_at };
      role = d.roleOf ? d.roleOf(a) : a.role || null;
      if (d.healthOf) hv = (await d.healthOf(db, a, { now: d.now() })) || hv;
    }
    res.json({ data: inventoryDto({ device, agent: a, metrics, upload, patches, software, customer: found.customer, role, inputs: hv.inputs, health: hv.health, now: d.now() }) });
  }

  async function softwareList(req, res, ref) {
    if (!permit(req, res, "rmm.view") || !permit(req, res, "rmm.software.read")) return;
    const found = await loadVisibleDevice(req, ref);
    if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    if (!found.agent) return res.json({ data: [], scannedAt: null, nextCursor: null });
    const db = pool();
    const rows = (await db.query(
      `SELECT s.name, s.version, s.publisher, s.install_date, s.arch,
              (SELECT u.available FROM rmm_device_software_upgrades u WHERE u.agent_id = s.agent_id AND lower(u.name) = lower(s.name) LIMIT 1) AS available,
              (SELECT count(*)::int FROM rmm_software_cves v WHERE v.name_key = s.name_key AND v.version = s.version) AS cves
         FROM rmm_device_software s WHERE s.agent_id = $1 ORDER BY lower(s.name), s.version LIMIT 5000`, [found.agent.id])).rows;
    res.json({ data: rows.map((r) => softwareDto(r, { available: r.available, cves: r.cves })), scannedAt: iso(found.agent.software_scanned_at), nextCursor: null });
  }

  const ALERT_FROM = `FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id AND ${CUSTOMER_OK_SQL("c")}`;
  const ALERT_COLS = `al.id, al.title, al.detail, al.severity, al.status, al.kind, al.general_device_id, al.device_name, al.opened_at,
                      al.acknowledged_at, al.acknowledged_by, al.resolved_at, al.resolved_by, c.central_id, c.name AS customer_name`;

  async function alertsList(req, res) {
    if (!permit(req, res, "rmm.view")) return;
    const q = req.query || {};
    const limit = parseLimit(q.limit);
    if (limit === null) return fail(res, 400, "validation_error", "limit: ganze Zahl von 1 bis 100.");
    const status = q.status === undefined || q.status === "" ? "open" : String(q.status);
    if (!ALERT_STATUS[status]) return fail(res, 400, "validation_error", "status: open oder resolved.");
    const where = [`al.status = ANY($1::text[])`, scopeSql(req, "al.customer_id")];
    const params = [ALERT_STATUS[status]];
    const add = (v) => { params.push(v); return `$${params.length}`; };
    if (q.severity !== undefined && q.severity !== "") {
      const sev = String(q.severity).split(",").map((s) => s.trim()).filter(Boolean);
      if (!sev.length || sev.some((s) => !SEVERITIES.includes(s))) return fail(res, 400, "validation_error", `severity: ${SEVERITIES.join(", ")} (mehrere mit Komma).`);
      where.push(`al.severity = ANY(${add(sev)}::text[])`);
    }
    if (q.customer !== undefined && q.customer !== "") {
      const central = String(q.customer);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(central)) return fail(res, 400, "validation_error", "customer: Kennung des Kunden.");
      where.push(`c.central_id = ${add(central)}`);
    }
    const since = parseIsoTime(q.since);
    if (since.error) return fail(res, 400, "validation_error", "since: Zeitpunkt nach ISO 8601, z. B. 2026-10-01T08:00:00Z.");
    if (since.value) where.push(`al.opened_at >= ${add(since.value)}::timestamptz`);
    const cur = decodeCursor(q.cursor);
    if (cur.error || (cur.value && (!intId(cur.value.i) || !iso(cur.value.t) || cur.value.s !== status))) return fail(res, 400, "invalid_cursor", "cursor: ungültig oder gehört zu einem anderen Filter.");
    if (cur.value) where.push(`(al.opened_at, al.id) < (${add(iso(cur.value.t))}::timestamptz, ${add(cur.value.i)}::int)`);
    const rows = (await pool().query(
      `SELECT ${ALERT_COLS} ${ALERT_FROM} WHERE ${where.join(" AND ")} ORDER BY al.opened_at DESC, al.id DESC LIMIT ${add(limit + 1)}`, params)).rows;
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      data: page.map((r) => alertDto(r, { special: d.isSpecialAlert })),
      nextCursor: more && last ? encodeCursor({ s: status, t: iso(last.opened_at), i: last.id }) : null,
    });
  }

  async function loadAlert(id) {
    return (await pool().query(`SELECT ${ALERT_COLS}, al.customer_id ${ALERT_FROM} WHERE al.id = $1`, [id])).rows[0] || null;
  }
  async function alertOne(req, res, id) {
    if (!permit(req, res, "rmm.view")) return;
    const a = await loadAlert(id);
    if (!a || !visible(req, a.customer_id)) return fail(res, 404, "not_found", "Alarm nicht gefunden.");
    res.json({ data: alertDto(a, { special: d.isSpecialAlert }) });
  }
  async function alertTransition(req, res, id, action) {
    if (!permit(req, res, "rmm.alerts.ack")) return;
    const a = await loadAlert(id);
    if (!a || !visible(req, a.customer_id)) return fail(res, 404, "not_found", "Alarm nicht gefunden.");
    if (await isDemo(a.customer_id)) return fail(res, 403, "forbidden", "Demo-Kunde: Aktionen über die API sind gesperrt (lesen geht).");
    if (action === "resolve" && d.isSpecialAlert && d.isSpecialAlert(a.kind)) {
      return fail(res, 409, "not_resolvable", d.resolveRefusal ? d.resolveRefusal(a) : "Dieser Alarm wird nicht von Hand aufgelöst.");
    }
    const b = plainObject(req.body) ? req.body : {};
    const note = b.note === undefined ? undefined : typeof b.note === "string" ? b.note.slice(0, 1000) : null;
    if (note === null) return fail(res, 400, "validation_error", "note: Text erwartet.");
    const r = await dispatch(req, { method: "POST", path: `/api/alerts/${a.id}/${action}`, body: note ? { note } : {} });
    if (r.status !== 200) return sendUi(res, r);
    const fresh = await loadAlert(a.id);
    res.json({ data: alertDto(fresh || a, { special: d.isSpecialAlert }) });
  }

  async function scriptsList(req, res) {
    if (!permit(req, res, "rmm.view")) return;
    const rows = (await pool().query(
      `SELECT s.id, s.name, s.description, s.language, s.category, s.customer_id, c.central_id, c.name AS customer_name,
              v.id AS version_id, v.version, v.parameters, v.timeout_seconds, v.published_at
         FROM rmm_scripts s
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN LATERAL (SELECT * FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) v ON true
        WHERE s.archived_at IS NULL AND (s.customer_id IS NULL OR (${CUSTOMER_OK_SQL("c")})) AND ${scopeSqlOrGlobal(req, "s.customer_id")}
        ORDER BY s.category, lower(s.name)`)).rows;
    res.json({ data: rows.map(scriptDto), nextCursor: null });
  }

  async function scriptRun(req, res, ref, scriptId) {
    if (!permit(req, res, "rmm.script.run")) return;
    const found = await loadVisibleDevice(req, ref);
    if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    if (!found.agent) return fail(res, 409, "conflict", "Für dieses Gerät gibt es keinen Agenten.");
    const db = pool();
    const v = (await db.query(
      `SELECT v.id, v.version, v.timeout_seconds, s.customer_id, s.archived_at FROM rmm_scripts s
         JOIN LATERAL (SELECT * FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) v ON true
        WHERE s.id = $1`, [scriptId])).rows[0];
    // Kundeneigenes Skript eines anderen Kunden: wie „gibt es nicht".
    if (!v || v.archived_at || (v.customer_id && v.customer_id !== found.agent.customer_id)) return fail(res, 404, "not_found", "Skript nicht gefunden.");
    const input = validateScriptRun(req.body, v);
    if (input.error) return fail(res, 400, "validation_error", input.error);
    const def = d.commandDef ? { ...d.commandDef("RUN_SCRIPT"), type: "RUN_SCRIPT" } : { type: "RUN_SCRIPT" };
    const g = await actionGuard(found.agent, def, { params: { versionId: v.id } });
    if (g) return sendGuard(res, g);
    const r = await dispatch(req, { method: "POST", path: `/api/agents/${found.agent.id}/scripts/run`, body: { versionId: v.id, args: input.value.args } });
    const held = heldOrQueued(r);
    if (held) return res.status(held.status).json(held.body);
    if (r.status !== 200 || !r.data || !r.data.id) return sendUi(res, r);
    res.status(201).json({ data: { commandId: r.data.id, status: r.data.status || "queued" } });
  }

  async function action(req, res, ref) {
    const input = validateAction(req.body);
    if (input.error) return fail(res, 400, "validation_error", input.error);
    const spec = ACTIONS[input.value.type];
    if (!permit(req, res, spec.permission)) return;
    const found = await loadVisibleDevice(req, ref);
    if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    if (!found.agent) return fail(res, 409, "conflict", "Für dieses Gerät gibt es keinen Agenten.");
    const agent = found.agent;
    const p = input.value.params;
    // Wecken geht über einen anderen Agenten am Standort — dessen Zustand prüft die Route selbst.
    const def = spec.route === "wake" ? null : (d.commandDef ? { ...d.commandDef(spec.command), type: spec.command } : { type: spec.command });
    const cmdParams = spec.command === "PATCH_INSTALL" ? { updateIds: p.updateIds, reboot: p.reboot === "now" ? "window" : "notify" } : p;
    const g = await actionGuard(agent, def, { params: cmdParams });
    if (g) return sendGuard(res, g);
    let r;
    if (spec.route === "command") {
      r = await dispatch(req, { method: "POST", path: `/api/agents/${agent.id}/commands`, body: { type: spec.command, params: p } });
    } else if (spec.route === "wake") {
      r = await dispatch(req, { method: "POST", path: `/api/agents/${agent.id}/wake`, body: {} });
    } else if (spec.route === "scan") {
      r = await dispatch(req, { method: "POST", path: `/api/agents/${agent.id}/patches/scan`, body: {} });
    } else {
      r = await dispatch(req, { method: "POST", path: `/api/agents/${agent.id}/patches/install`, body: { updateIds: p.updateIds, reboot: p.reboot === "now" ? "now" : "policy" } });
    }
    const held = heldOrQueued(r);
    if (held) return res.status(held.status).json(held.body);
    if (r.status !== 200 || !r.data || !r.data.id) return sendUi(res, r);
    res.status(201).json({ data: { commandId: r.data.id, status: "queued", expiresAt: iso(r.data.expiresAt), ...(r.data.relay ? { relay: { name: str(r.data.relay.hostname, 200) } } : {}) } });
  }

  async function commandOne(req, res, id) {
    if (!permit(req, res, "rmm.view")) return;
    const c = (await pool().query(
      `SELECT cmd.id, cmd.type, cmd.source, cmd.status, cmd.exit_code, cmd.output, cmd.created_by, cmd.created_at, cmd.delivered_at,
              cmd.finished_at, cmd.expires_at, cmd.agent_id, cmd.customer_id, a.general_device_id, a.hostname, gd.name AS device_name,
              c.central_id, c.name AS customer_name, h.hold_until
         FROM rmm_commands cmd
         JOIN rmm_agents a ON a.id = cmd.agent_id
         JOIN customers c ON c.id = cmd.customer_id AND ${CUSTOMER_OK_SQL("c")}
         LEFT JOIN general_devices gd ON gd.id = a.general_device_id
         LEFT JOIN rmm_holds h ON h.command_id = cmd.id AND h.status = 'waiting'
        WHERE cmd.id = $1`, [id])).rows[0];
    if (!c || !visible(req, c.customer_id)) return fail(res, 404, "not_found", "Befehl nicht gefunden.");
    const def = d.commandDef ? d.commandDef(c.type) : null;
    // Ausgabe nur, wer den Befehl hätte anlegen dürfen (wie GET /api/commands/:id).
    const mayOutput = !!def && req.apiPerms.has(def.permission);
    res.json({ data: commandDto(c, { mayOutput, label: def ? def.label : null }) });
  }

  const JOB_SELECT = `SELECT j.id, j.customer_id, j.name, j.description, j.steps, j.target, j.schedule, j.enabled, j.paused_reason,
              j.next_run_at, j.last_run_at, j.hold_id, c.central_id, c.name AS customer_name,
              r.id AS last_run_id, r.finished_at AS last_run_finished,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS last_run_counts
         FROM rmm_jobs j
         LEFT JOIN customers c ON c.id = j.customer_id
         LEFT JOIN LATERAL (SELECT * FROM rmm_job_runs WHERE job_id = j.id ORDER BY started_at DESC LIMIT 1) r ON true
        WHERE (j.customer_id IS NULL OR (${CUSTOMER_OK_SQL("c")}))`;
  // Review W4 doku Nr. 3: der letzte Lauf eines GLOBALEN Jobs zählt Ziele aller Kunden, und runOne
  // lehnt ihn für Beschränkte ab — für sie also kein lastRun (wie targetCountScope in jobs-routes.js).
  // Probebetrieb: bleibt, meldet aber (unrestricted).
  const jobOut = (req) => (row) => {
    const dto = jobDto(row, { labelOf, scheduleText: d.scheduleText ? d.scheduleText(row.schedule) : null });
    if (row.customer_id == null && req.apiScope && !unrestricted(req.apiScope, "api-letzter-lauf")) dto.lastRun = null;
    return dto;
  };

  async function jobsList(req, res) {
    if (!permit(req, res, "rmm.view")) return;
    // Wie die Jobliste der Oberfläche (jobs-routes.js): eigene Kunden und globale Jobs lesen.
    const rows = (await pool().query(`${JOB_SELECT} AND ${scopeSqlOrGlobal(req, "j.customer_id")} ORDER BY lower(j.name), j.id`)).rows;
    res.json({ data: rows.map(jobOut(req)), nextCursor: null });
  }
  async function loadJob(id, req) {
    const where = req ? ` AND ${scopeSqlOrGlobal(req, "j.customer_id")}` : "";
    return (await pool().query(`${JOB_SELECT} AND j.id = $1${where}`, [id])).rows[0] || null;
  }
  async function jobOne(req, res, id) {
    if (!permit(req, res, "rmm.view")) return;
    const job = await loadJob(id, req);
    if (!job) return fail(res, 404, "not_found", "Job nicht gefunden.");
    const runs = (await pool().query(
      `SELECT r.id, r.job_id, r.job_name, r.trigger, r.started_by, r.started_at, r.expires_at, r.finished_at, r.cancelled_at,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS counts
         FROM rmm_job_runs r WHERE r.job_id = $1 AND ${scopeSql(req, "r.customer_id")} ORDER BY r.started_at DESC LIMIT 20`, [job.id])).rows;
    res.json({ data: { ...jobOut(req)(job), runs: runs.map(runDto) } });
  }
  async function runOne(req, res, runId) {
    if (!permit(req, res, "rmm.view")) return;
    const db = pool();
    const run = (await db.query(
      `SELECT r.*, (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = r.id GROUP BY status) x) AS counts
         FROM rmm_job_runs r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.id = $1 AND (r.customer_id IS NULL OR (${CUSTOMER_OK_SQL("c")})) AND ${scopeSql(req, "r.customer_id")}`, [runId])).rows[0];
    if (!run) return fail(res, 404, "not_found", "Lauf nicht gefunden.");
    // Ziele nur bei gebundenen Kunden (ein globaler Lauf trifft mehrere).
    const targets = (await db.query(
      `SELECT t.agent_id, t.hostname, t.status, t.detail, t.step_index, t.command_id, cmd.type AS command_type, cmd.status AS command_status,
              cmd.exit_code, cmd.finished_at AS command_finished_at, a.general_device_id
         FROM rmm_job_run_targets t
         JOIN rmm_agents a ON a.id = t.agent_id
         JOIN customers c ON c.id = a.customer_id AND ${CUSTOMER_OK_SQL("c")}
         LEFT JOIN rmm_commands cmd ON cmd.id = t.command_id
        WHERE t.run_id = $1 AND ${scopeSql(req, "a.customer_id")} ORDER BY t.status, lower(t.hostname) LIMIT 2000`, [run.id])).rows;
    res.json({ data: { ...runDto(run), targets: targets.map(runTargetDto) } });
  }

  async function jobRun(req, res, id) {
    if (!permit(req, res, "rmm.jobs.edit")) return;
    const input = validateJobRun(req.body);
    if (input.error) return fail(res, 400, "validation_error", input.error);
    const job = await loadJob(id, req);
    if (!job) return fail(res, 404, "not_found", "Job nicht gefunden.");
    const db = pool();
    // Recht jedes Schritts wie in der Oberfläche — vorab, damit die Antwort das Recht nennt.
    for (const s of Array.isArray(job.steps) ? job.steps : []) {
      const def = d.commandDef ? d.commandDef(s.type) : null;
      if (def && !permit(req, res, def.permission)) return;
    }
    if (job.customer_id && (await isDemo(job.customer_id))) return fail(res, 403, "forbidden", "Demo-Kunde: Aktionen über die API sind gesperrt (lesen geht).");
    let agents = await d.resolveJobTargets(db, job, {});
    // Globaler Job eines beschränkten Besitzers: nur Ziele im Kundenkreis (die Route der Oberfläche
    // lehnt fremde Ziele ohnehin ganz ab).
    if (req.apiScope) agents = req.apiScope.filterRows(agents, "customer_id");
    if (input.value.groupId) {
      const inGroup = new Set((await d.resolveJobTargets(db, job, { groupId: input.value.groupId })).map((a) => a.id));
      agents = agents.filter((a) => inGroup.has(a.id));
    }
    if (input.value.refs) {
      const want = input.value.refs;
      agents = agents.filter((a) => want.some((r) => (r.kind === "agent" ? r.id === a.id : r.id === a.general_device_id)));
      if (agents.length < want.length) return fail(res, 400, "validation_error", "deviceIds: mindestens ein Gerät gehört nicht zu den Zielen dieses Jobs.");
    }
    // Nur Kunden aus dem Kundenstamm, keine Demo-Kunden (ein globaler Job lässt sie aus).
    const customerIds = [...new Set(agents.map((a) => a.customer_id))];
    const okCustomers = customerIds.length ? new Set((await db.query(
      `SELECT id FROM customers c WHERE id = ANY($1::int[]) AND ${CUSTOMER_OK_SQL("c")}`, [customerIds])).rows.map((r) => r.id)) : new Set();
    const demo = d.demoAmong && customerIds.length ? await d.demoAmong(db, customerIds) : new Set();
    const before = agents.length;
    agents = agents.filter((a) => okCustomers.has(a.customer_id) && !demo.has(a.customer_id));
    if (!agents.length) {
      return before ? fail(res, 403, "forbidden", "Alle Ziele gehören zu Demo-Kunden oder Kunden außerhalb des Kundenstamms.") : fail(res, 409, "conflict", "Dieser Job trifft gerade kein Gerät.");
    }
    if (agents.length > MAX_JOB_TARGETS) {
      return fail(res, 409, "conflict", `Über die API höchstens ${MAX_JOB_TARGETS} Geräte je Joblauf (dieser träfe ${agents.length}). Mit deviceIds oder groupId eingrenzen.`, { limit: MAX_JOB_TARGETS, targets: agents.length });
    }
    for (const a of agents) {
      const halt = await d.haltState(db, a);
      if (halt.all || halt.scripts) return fail(res, 403, "policy_denied", `Notaus: ${a.hostname || "ein Ziel"} ist angehalten — der Joblauf startet nicht.`);
    }
    const r = await dispatch(req, { method: "POST", path: `/api/rmm/jobs/${job.id}/run`, body: { agentIds: agents.map((a) => a.id) } });
    const held = heldOrQueued(r, "runId");
    if (held) return res.status(held.status).json(held.body);
    if (r.status !== 200 || !r.data || !r.data.runId) return sendUi(res, r);
    res.status(201).json({ data: { runId: r.data.runId, status: "started", targets: Number(r.data.targets) || agents.length } });
  }

  async function devicePolicy(req, res, ref) {
    if (!permit(req, res, "rmm.view")) return;
    const found = await loadVisibleDevice(req, ref);
    if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    let agent = found.agent;
    if (!agent) {
      // Gerät ohne Agent: was gälte, wenn hier einer installiert wird (wie die Oberfläche).
      const g = (await pool().query(`SELECT id, customer_id, location_id, os, geraetetyp FROM general_devices WHERE id = $1`, [found.deviceId])).rows[0];
      agent = { customer_id: g.customer_id, location_id: g.location_id, general_device_id: g.id, os: g.os, device_type: g.geraetetyp };
    }
    const eff = await d.effectivePolicy(pool(), agent);
    res.json({ data: { device: { key: deviceKeyOf(found.deviceId, found.agent && found.agent.id) }, ...policyDto(eff, d.policySettings) } });
  }

  // Kundenbindung VOR einer Handlung (Review rl-w1, Befund 3): tickets fragt hier, bevor es ack/resolve,
  // eine Geräteaktion, einen Skript- oder Joblauf weitergibt, und handelt nur, wenn der Kunde dort
  // sichtbar ist. Antwort: nur der Kunde des Ziels (zentrale Kennung + Name), keine Inhalte; ein
  // globaler Job nennt keinen (customer null). Kein eigenes Recht — tickets hat Bereich und Recht der
  // Handlung vorher geprüft, und die Antwort verlässt tickets nie. Kundenbindung in SQL wie überall.
  async function scope(req, res, kind, raw) {
    if (kind === "devices") {
      let decoded = raw;
      try { decoded = decodeURIComponent(raw); } catch { decoded = ""; }
      const ref = parseDeviceRef(decoded);
      const found = ref ? await loadVisibleDevice(req, ref) : null;
      if (!found) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
      return res.json({ data: { customer: customerRef(found.customer) } });
    }
    const id = intId(raw);
    if (kind === "alerts") {
      const a = id ? await loadAlert(id) : null;
      if (!a || !visible(req, a.customer_id)) return fail(res, 404, "not_found", "Alarm nicht gefunden.");
      return res.json({ data: { customer: customerRef(a) } });
    }
    const job = id ? await loadJob(id, req) : null;
    if (!job) return fail(res, 404, "not_found", "Job nicht gefunden.");
    return res.json({ data: { customer: job.customer_id ? customerRef(job) : null } });
  }

  async function customerRmm(req, res, central) {
    if (!permit(req, res, "rmm.view")) return;
    const c = (await pool().query(
      `SELECT id, central_id, name AS customer_name FROM customers c WHERE central_id = $1 AND ${CUSTOMER_OK_SQL("c")}`, [central])).rows[0];
    if (!c || !visible(req, c.id)) return fail(res, 404, "not_found", "Kunde nicht gefunden.");
    const [summary, health] = await Promise.all([d.customerSummary(pool(), c.id), d.customerHealth ? d.customerHealth(pool(), c.id) : null]);
    res.json({ data: customerRmmDto(summary, health, c) });
  }

  // ---- Verteiler ----
  const ROUTES = [
    ["GET", /^\/devices\/([^/]+)\/inventory$/, (req, res, m) => withRef(req, res, m[1], inventory)],
    ["GET", /^\/devices\/([^/]+)\/software$/, (req, res, m) => withRef(req, res, m[1], softwareList)],
    ["GET", /^\/devices\/([^/]+)\/policy$/, (req, res, m) => withRef(req, res, m[1], devicePolicy)],
    ["POST", /^\/devices\/([^/]+)\/actions$/, (req, res, m) => withRef(req, res, m[1], action)],
    ["POST", /^\/devices\/([^/]+)\/scripts\/([^/]+)\/run$/, (req, res, m) => {
      const sid = intId(m[2]);
      if (!sid) return fail(res, 404, "not_found", "Skript nicht gefunden.");
      return withRef(req, res, m[1], (rq, rs, ref) => scriptRun(rq, rs, ref, sid));
    }],
    ["GET", /^\/alerts$/, (req, res) => alertsList(req, res)],
    ["GET", /^\/alerts\/([^/]+)$/, (req, res, m) => withInt(res, m[1], "Alarm", (id) => alertOne(req, res, id))],
    ["POST", /^\/alerts\/([^/]+)\/(ack|resolve)$/, (req, res, m) => withInt(res, m[1], "Alarm", (id) => alertTransition(req, res, id, m[2]))],
    ["GET", /^\/scripts$/, (req, res) => scriptsList(req, res)],
    ["GET", /^\/commands\/([^/]+)$/, (req, res, m) => (UUID.test(m[1]) ? commandOne(req, res, m[1].toLowerCase()) : fail(res, 404, "not_found", "Befehl nicht gefunden."))],
    ["GET", /^\/jobs$/, (req, res) => jobsList(req, res)],
    ["GET", /^\/jobs\/runs\/([^/]+)$/, (req, res, m) => withInt(res, m[1], "Lauf", (id) => runOne(req, res, id))],
    ["GET", /^\/jobs\/([^/]+)$/, (req, res, m) => withInt(res, m[1], "Job", (id) => jobOne(req, res, id))],
    ["POST", /^\/jobs\/([^/]+)\/run$/, (req, res, m) => withInt(res, m[1], "Job", (id) => jobRun(req, res, id))],
    ["GET", /^\/customers\/([A-Za-z0-9_-]{1,64})\/rmm$/, (req, res, m) => customerRmm(req, res, m[1])],
    ["GET", /^\/scope\/(devices|alerts|jobs)\/([^/]+)$/, (req, res, m) => scope(req, res, m[1], m[2])],
  ];
  function withRef(req, res, raw, fn) {
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { decoded = ""; }
    const ref = parseDeviceRef(decoded);
    if (!ref) return fail(res, 404, "not_found", "Gerät nicht gefunden.");
    return fn(req, res, ref);
  }
  function withInt(res, raw, what, fn) {
    const id = intId(raw);
    if (!id) return fail(res, 404, "not_found", `${what} nicht gefunden.`);
    return fn(id);
  }

  return async function rmmApi(req, res, next) {
    try {
      if (!authenticate(req).ok) return res.status(404).end();
      let actor = "";
      let keyName = "";
      try {
        actor = decodeURIComponent(String((req.get && req.get("x-api-actor")) || ""));
        keyName = decodeURIComponent(String((req.get && req.get("x-api-key-name")) || ""));
      } catch {
        actor = "";
      }
      actor = actor.trim();
      if (!actor || actor.length > 150 || /[\u0000-\u001f|]/.test(actor)) return fail(res, 400, "validation_error", "X-Api-Actor fehlt oder ist ungültig.");
      req.apiActor = actor;
      req.apiKeyName = keyName.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80);
      const path = String(req.path || "/").replace(/\/+$/, "") || "/";
      const route = ROUTES.find(([method, re]) => method === req.method && re.test(path));
      if (!route) return fail(res, 404, "not_found", "Unbekannter Endpunkt.");
      req.apiPerms = await d.ownerPermissions(actor);
      if (!(req.apiPerms instanceof Set)) req.apiPerms = new Set(req.apiPerms || []);
      // Kundenkreis des Besitzers (P6). Uid nur, wenn tickets sie schickt (X-Api-Actor-Uid).
      // Uid des Besitzers: X-Api-Actor-Uid, sonst X-Console-Uid (Vertrag tickets, kk2-tickets).
      const uid = String((req.get && (req.get("x-api-actor-uid") || req.get("x-console-uid"))) || "").trim();
      req.apiActorUid = UID_RE.test(uid) ? uid : "";
      if (d.ownerScope) req.apiScope = await d.ownerScope(actor, req.apiActorUid || undefined);
      return await route[2](req, res, route[1].exec(path));
    } catch (err) {
      console.error(JSON.stringify({ at: "rmm-api", error: (err && err.message) || String(err) }));
      if (res.headersSent) return next(err);
      return fail(res, 500, "internal_error", "Interner Fehler.");
    }
  };
}

module.exports = {
  MAX_OUTPUT_BYTES, MAX_JOB_TARGETS, ACTIONS, ACTION_TYPES,
  parseDeviceRef, deviceKeyOf, cutOutput, encodeCursor, decodeCursor, parseIsoTime,
  validateAction, validateScriptRun, validateJobRun, mapUiError, heldOrQueued,
  inventoryDto, softwareDto, alertDto, scriptDto, commandDto, jobDto, runDto, runTargetDto, policyDto, customerRmmDto,
  ampelAv, ampelBackup,
  createLoopback, createOwnerEmail, viaApiMiddleware, commandSource, rmmApiRouter,
};
