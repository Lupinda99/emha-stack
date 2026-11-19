// Öffentliche API, RMM-Teil (Paket api-rmm): interne Routen /api/internal/rmm/api/* ohne Datenbank und
// ohne node_modules (CI im nackten node:24-alpine). Geprüft: nur tickets mit Dienst-Token, Besitzer
// als Akteur, Recht je Route, Kundenbindung (404), Wächter vor jeder Handlung (Demo, Notaus,
// Vorfall, Flag, Richtlinie → policy_denied, refusal → conflict), Bedenkzeit → 202 held mit
// releaseAt, Handlung über die Route der Oberfläche, Sonderalarme → not_resolvable, Cursor, 16 KB,
// keine Skriptkörper/Parameter/Geheimnisse, Joblauf ≤ 50 Geräte, Marke „via api" und source 'api'.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const KEYS = { doku: pair(), tickets: pair(), status: pair() };
process.env.SERVICE_KEY_DOKU = KEYS.doku.priv;
process.env.SERVICE_PUBKEYS = Object.entries(KEYS).map(([a, k]) => `${a}:${k.pub}`).join(",");

const sa = require("@emha/stack-core/service-auth");
const api = require("./rmm-api");
const rmmHold = require("./rmm-hold");

const token = (iss) => sa.signServiceToken({ iss, aud: "doku", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } });
const quiet = async (fn) => { const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };

function mkReq({ method = "GET", path = "/", headers = {}, query = {}, body } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, originalUrl: path, ip: "10.0.0.5", query, body, get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()] };
}
function mkRes() {
  const r = { statusCode: 200, body: undefined, headersSent: false };
  r.status = (c) => { r.statusCode = c; return r; };
  r.end = () => { r.headersSent = true; return r; };
  r.json = (b) => { r.body = b; r.headersSent = true; return r; };
  return r;
}

const CUST = { id: 3, central_id: "c-musterbau", customer_name: "Musterbau GmbH" };
const AGENT = { id: 7, customer_id: 3, location_id: 1, general_device_id: 12, hostname: "PC-07", status: "active", service_mode: true, agent_version: "2.9.0", os: "Windows 11 Pro", ip_address: "192.0.2.7", mac_address: "00-11-22-33-44-55", seen: new Date(Date.now() - 60000).toISOString() };

// Attrappe des Pools: Antwort je SQL-Muster.
function fakePool(handlers = []) {
  const seen = [];
  return {
    seen,
    query: async (sql, params) => {
      seen.push({ sql, params });
      for (const [re, fn] of handlers) if (re.test(sql)) return { rows: typeof fn === "function" ? fn(params, sql) : fn };
      return { rows: [] };
    },
  };
}
// Gerät 12 / Agent 7 beim Kunden 3 gefunden.
const DEVICE_FOUND = [
  [/FROM general_devices gd\s+JOIN customers c/, (p) => (p[0] === 12 ? [{ device_id: 12, agent_id: 7, ...CUST }] : [])],
  [/FROM rmm_agents a JOIN customers c/, (p) => (p[0] === 7 ? [{ device_id: 12, agent_id: 7, ...CUST }] : [])],
  [/FROM rmm_agents a WHERE a.id = \$1/, () => [AGENT]],
];

const ALL_PERMS = new Set(["rmm.view", "rmm.software.read", "rmm.alerts.ack", "rmm.command.reboot", "rmm.command.inventory", "rmm.command.service", "rmm.power.wake",
  "rmm.patch.scan", "rmm.patch.install", "rmm.script.run", "rmm.jobs.edit"]);
const DEFS = {
  REBOOT: { label: "Neustart", permission: "rmm.command.reboot", flag: "reboot_command" },
  RUN_INVENTORY: { label: "Inventar jetzt", permission: "rmm.command.inventory" },
  RUN_SCRIPT: { label: "Skript ausführen", permission: "rmm.script.run", capability: "scriptsEnabled" },
  PATCH_INSTALL: { label: "Updates installieren", permission: "rmm.patch.install", capability: "patchMode", capabilityLevel: "install", flag: "patch_rollout" },
  PATCH_SCAN: { label: "Nach Updates suchen", permission: "rmm.patch.scan", capability: "patchMode" },
  RESTART_SERVICE: { label: "Dienst neu starten", permission: "rmm.command.service", flag: "service_restart_command" },
  RUN_POWERSHELL: { label: "PowerShell-Befehl", permission: "rmm.terminal.powershell" },
};

function router(over = {}) {
  const calls = { dispatch: [] };
  const deps = {
    getPool: () => over.pool || fakePool(DEVICE_FOUND),
    dispatch: async (args) => {
      calls.dispatch.push(args);
      if (over.dispatchResult) return over.dispatchResult(args);
      if (/\/jobs\/\d+\/run$/.test(args.path)) return { status: 200, data: { runId: 30, targets: args.body.agentIds.length } };
      return { status: 200, data: { id: "0b0c3e1a-1111-4222-8333-444455556666", expiresAt: "2026-10-02T10:00:00Z" } };
    },
    ownerPermissions: async () => over.perms || ALL_PERMS,
    demoAmong: async (db, ids) => new Set((over.demo || []).filter((id) => ids.includes(id))),
    haltState: async () => over.halt || { all: false, scripts: false },
    incidentPaused: async () => over.incident || null,
    flagEnabled: async () => over.flag !== false,
    flagOffText: (flag) => `„${flag}“ ist für dieses Gerät nicht freigeschaltet.`,
    effectivePolicy: async () => over.policy || { values: { scriptsEnabled: true, patchMode: "approve" }, sources: { scriptsEnabled: { scope: "customer", label: "Richtlinie Kunde Musterbau" } }, role: "windows-workstation" },
    policyAllows: (values, cap) => values[cap] !== false && values[cap] !== "off",
    policySettings: { scriptsEnabled: { label: "Skripte erlaubt" }, patchMode: { label: "Updates" } },
    refusal: async () => over.refusal || null,
    commandDef: (type) => DEFS[type] || null,
    isSpecialAlert: (kind) => ["incident", "patch-gate", "site"].includes(kind),
    resolveRefusal: () => "Vorfall: dieser Alarm wird nicht von Hand aufgelöst.",
    resolveJobTargets: over.resolveJobTargets || (async () => []),
    scheduleText: () => "nur von Hand",
    customerSummary: async () => over.summary || {},
    customerHealth: async () => null,
    healthOf: async () => ({ inputs: { av: { status: "ok", threatsOpen: 0 }, backup: { jobs: 2, failed: 1, staleDays: 0 } }, health: { score: 70, level: "beobachten", word: "beobachten" } }),
    now: () => Date.now(),
    ...(over.ownerEmail ? { ownerEmail: over.ownerEmail } : {}),
  };
  return { mw: api.rmmApiRouter(deps), calls };
}
const TICKETS = (extra = {}) => ({ "X-Service-Token": token("tickets"), "X-Api-Actor": "b.keller", "X-Api-Key-Name": encodeURIComponent("Skript Überwachung"), ...extra });
async function call(mw, opts) {
  const res = mkRes();
  await quiet(() => mw(mkReq(opts), res, (err) => { throw err || new Error("next ohne Fehler"); }));
  return res;
}

// --- Absender -------------------------------------------------------------------------------------
test("Nur tickets mit Dienst-Token: fremder Absender, altes Geheimnis oder nichts → 404, Pool unberührt", async () => {
  const pool = { query: async () => { throw new Error("darf nicht abgefragt werden"); } };
  const { mw } = router({ pool });
  for (const headers of [{}, { "X-Service-Token": token("status"), "X-Api-Actor": "x" }, { "X-Internal-Auth": "geheim", "X-Stack-Caller": "tickets", "X-Api-Actor": "x" }]) {
    const r = await call(mw, { path: "/alerts", headers });
    assert.equal(r.statusCode, 404);
    assert.equal(r.body, undefined);
  }
});

test("Akteur fehlt oder ist ungültig → 400; unbekannter Endpunkt → 404 not_found", async () => {
  const { mw } = router();
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS({ "X-Api-Actor": "" }) })).statusCode, 400);
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS({ "X-Api-Actor": "a|admins" }) })).statusCode, 400);
  const r = await call(mw, { path: "/geheim", headers: TICKETS() });
  assert.equal(r.statusCode, 404);
  assert.equal(r.body.error.code, "not_found");
});

// --- Rechte und Kundenbindung --------------------------------------------------------------------
test("Recht des Besitzers fehlt → 403 forbidden mit permission", async () => {
  const { mw, calls } = router({ perms: new Set(["rmm.view"]) });
  const r = await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "reboot" } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.error.code, "forbidden");
  assert.equal(r.body.error.permission, "rmm.command.reboot");
  assert.equal(calls.dispatch.length, 0);
  const s = await call(mw, { path: "/devices/g12/software", headers: TICKETS() });
  assert.equal(s.body.error.permission, "rmm.software.read");
});

test("Kunde fremd (Papierkorb, nicht im Kundenstamm, inaktiv) oder Gerät unbekannt → 404; SQL bindet den Kunden", async () => {
  const pool = fakePool([]);
  const { mw, calls } = router({ pool });
  for (const path of ["/devices/g99/inventory", "/devices/a99/policy", "/devices/kaputt/inventory"]) {
    const r = await call(mw, { path, headers: TICKETS() });
    assert.equal(r.statusCode, 404, path);
    assert.equal(r.body.error.code, "not_found");
  }
  const post = await call(mw, { method: "POST", path: "/devices/g99/actions", headers: TICKETS(), body: { type: "reboot" } });
  assert.equal(post.statusCode, 404);
  assert.equal(calls.dispatch.length, 0);
  const sql = pool.seen.map((q) => q.sql).join("\n");
  assert.match(sql, /deleted_at IS NULL AND c\.central_id IS NOT NULL AND c\.active/);
});

// --- Handlungen: Wächter -------------------------------------------------------------------------
test("Aktion läuft über die Route der Oberfläche als Besitzer mit Schlüsselnamen → 201 commandId", async () => {
  const { mw, calls } = router();
  const r = await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "reboot" } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.commandId, "0b0c3e1a-1111-4222-8333-444455556666");
  assert.equal(r.body.data.status, "queued");
  assert.equal(r.body.data.expiresAt, "2026-10-02T10:00:00.000Z");
  const d = calls.dispatch[0];
  assert.equal(d.method, "POST");
  assert.equal(d.path, "/api/agents/7/commands");
  assert.deepEqual(d.body, { type: "REBOOT", params: {} });
  assert.equal(d.actor, "b.keller");
  assert.equal(d.keyName, "Skript Überwachung");
});

test("Aktionen: wake, patch_scan, patch_install, service_restart gehen an ihre eigenen Routen", async () => {
  const { mw, calls } = router();
  await call(mw, { method: "POST", path: "/devices/a7/actions", headers: TICKETS(), body: { type: "wake" } });
  await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "patch_scan" } });
  await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "patch_install", params: { updateIds: ["AAAAAAAA-1111-4222-8333-444455556666"], reboot: "now" } } });
  await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "service_restart", params: { service: "Spooler" } } });
  assert.deepEqual(calls.dispatch.map((c) => c.path), ["/api/agents/7/wake", "/api/agents/7/patches/scan", "/api/agents/7/patches/install", "/api/agents/7/commands"]);
  assert.deepEqual(calls.dispatch[2].body, { updateIds: ["aaaaaaaa-1111-4222-8333-444455556666"], reboot: "now" });
  assert.deepEqual(calls.dispatch[3].body, { type: "RESTART_SERVICE", params: { service: "Spooler" } });
});

test("Demo-Kunde: Lesen ja, Aktion 403 forbidden (vor jedem anderen Wächter, nichts angelegt)", async () => {
  const { mw, calls } = router({ demo: [3] });
  const r = await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "inventory" } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.error.code, "forbidden");
  assert.match(r.body.error.message, /Demo-Kunde/);
  assert.equal(calls.dispatch.length, 0);
  const read = await call(mw, { path: "/devices/g12/inventory", headers: TICKETS() });
  assert.equal(read.statusCode, 200);
});

test("Notaus → policy_denied; Notaus „nur Skripte“ hält Skripte, nicht das Inventar", async () => {
  let r = await call(router({ halt: { all: true, scripts: false } }).mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "inventory" } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.error.code, "policy_denied");
  assert.match(r.body.error.message, /Notaus/);
  const scriptsOnly = router({
    halt: { all: false, scripts: true },
    pool: fakePool([...DEVICE_FOUND, [/FROM rmm_scripts s\s+JOIN LATERAL/, () => [{ id: 41, version: 3, timeout_seconds: 300, customer_id: null, archived_at: null }]]]),
  });
  r = await call(scriptsOnly.mw, { method: "POST", path: "/devices/g12/scripts/5/run", headers: TICKETS(), body: {} });
  assert.equal(r.body.error.code, "policy_denied");
  r = await call(scriptsOnly.mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "inventory" } });
  assert.equal(r.statusCode, 201);
});

test("Vorfall-Modus, Feature-Flag aus, Richtlinie verbietet → policy_denied mit Grund; refusal → conflict", async () => {
  let r = await call(router({ incident: { id: 4 } }).mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "inventory" } });
  assert.equal(r.body.error.code, "policy_denied");
  assert.match(r.body.error.message, /Vorfall/);
  r = await call(router({ flag: false }).mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "reboot" } });
  assert.equal(r.body.error.code, "policy_denied");
  assert.equal(r.body.error.flag, "reboot_command");
  r = await call(router({ policy: { values: { patchMode: "off" }, sources: { patchMode: { scope: "device", label: "Richtlinie Gerät PC-07" } } } }).mw,
    { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "patch_scan" } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.error.code, "policy_denied");
  assert.equal(r.body.error.policy, "patchMode");
  assert.match(r.body.error.message, /gesetzt durch: Richtlinie Gerät PC-07/);
  r = await call(router({ refusal: "Agent ist in Quarantäne." }).mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "inventory" } });
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.error.code, "conflict");
});

test("Bedenkzeit: Oberfläche antwortet 202 held → API 202 status held mit releaseAt (ISO UTC)", async () => {
  const { mw } = router({ dispatchResult: () => ({ status: 202, data: { id: "0b0c3e1a-1111-4222-8333-444455556666", held: true, holdId: 9, holdUntil: "2026-10-02T12:10:00+02:00", message: "Bedenkzeit: wird um 12:10 Uhr ausgeführt" } }) });
  const r = await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "reboot" } });
  assert.equal(r.statusCode, 202);
  assert.equal(r.body.data.status, "held");
  assert.equal(r.body.data.releaseAt, "2026-10-02T10:10:00.000Z");
  assert.equal(r.body.data.holdId, 9);
});

test("Fehler der Oberflächen-Route: 403 mit Recht → forbidden, 403 Richtlinie → policy_denied, 409 → conflict, 429 → rate_limited", () => {
  assert.equal(api.mapUiError({ status: 403, data: { error: "x", permission: "rmm.command.reboot" } }).code, "forbidden");
  assert.equal(api.mapUiError({ status: 403, data: { error: "Die Richtlinie …", policy: "patchMode" } }).code, "policy_denied");
  assert.equal(api.mapUiError({ status: 409, data: { error: "x", code: "special-alert" } }).code, "not_resolvable");
  assert.equal(api.mapUiError({ status: 409, data: { error: "x" } }).code, "conflict");
  assert.equal(api.mapUiError({ status: 429, data: { error: "Zu viele Neustarts" } }).code, "rate_limited");
  assert.equal(api.mapUiError({ status: 500, data: null }).code, "internal_error");
});

test("Eingaben werden vor jeder Handlung abgelehnt (unbekannter Typ, fremde Felder, kaputte GUID)", async () => {
  assert.match(api.validateAction({ type: "format_c" }).error, /type:/);
  assert.match(api.validateAction({ type: "reboot", force: true }).error, /Unbekanntes Feld/);
  assert.match(api.validateAction({ type: "reboot", params: { delay: 5 } }).error, /nicht vorgesehen/);
  assert.match(api.validateAction({ type: "service_restart", params: {} }).error, /Dienstname/);
  assert.match(api.validateAction({ type: "patch_install", params: { updateIds: ["KB123"] } }).error, /GUID/);
  assert.match(api.validateAction({ type: "patch_install", params: { updateIds: [], reboot: "now" } }).error, /1–200/);
  assert.deepEqual(api.validateAction({ type: "metrics" }).value, { type: "metrics", params: {} });
  const { mw, calls } = router();
  const r = await call(mw, { method: "POST", path: "/devices/g12/actions", headers: TICKETS(), body: { type: "reboot", params: { x: 1 } } });
  assert.equal(r.statusCode, 400);
  assert.equal(r.body.error.code, "validation_error");
  assert.equal(calls.dispatch.length, 0);
});

// --- Skripte ---------------------------------------------------------------------------------------
test("Skript ausführen: neueste Version der Bibliothek, Parameter als args, Zeitlimit nur das der Version", async () => {
  const pool = fakePool([...DEVICE_FOUND, [/FROM rmm_scripts s\s+JOIN LATERAL/, () => [{ id: 41, version: 3, timeout_seconds: 300, customer_id: null, archived_at: null }]]]);
  const { mw, calls } = router({ pool, dispatchResult: () => ({ status: 200, data: { id: "0b0c3e1a-1111-4222-8333-444455556666", status: "queued" } }) });
  let r = await call(mw, { method: "POST", path: "/devices/g12/scripts/5/run", headers: TICKETS(), body: { params: { Pfad: "C:\\Temp" }, timeoutSeconds: 300 } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.deepEqual(calls.dispatch[0].body, { versionId: 41, args: { Pfad: "C:\\Temp" } });
  assert.equal(calls.dispatch[0].path, "/api/agents/7/scripts/run");
  r = await call(mw, { method: "POST", path: "/devices/g12/scripts/5/run", headers: TICKETS(), body: { timeoutSeconds: 3600 } });
  assert.equal(r.statusCode, 400);
  assert.match(r.body.error.message, /300 s/);
});

test("Skript eines anderen Kunden oder archiviert → 404", async () => {
  const pool = fakePool([...DEVICE_FOUND, [/FROM rmm_scripts s\s+JOIN LATERAL/, () => [{ id: 41, version: 1, timeout_seconds: 60, customer_id: 99, archived_at: null }]]]);
  const r = await call(router({ pool }).mw, { method: "POST", path: "/devices/g12/scripts/5/run", headers: TICKETS(), body: {} });
  assert.equal(r.statusCode, 404);
});

test("Skriptliste: Name, Sprache, Version, Parameter mit Typ — nie der Skriptkörper, nie eine Vorgabe für Geheimes", async () => {
  const pool = fakePool([[/FROM rmm_scripts s\s+LEFT JOIN customers/, () => [{
    id: 5, name: "Temp leeren", language: "powershell", category: "Wartung", customer_id: null, version_id: 41, version: 3, timeout_seconds: 300,
    body: "Remove-Item -Recurse C:\\Temp\\*", published_at: "2026-09-01T08:00:00Z",
    parameters: [{ name: "Pfad", label: "Pfad", type: "string", required: true, default: "C:\\Temp" }, { name: "Kennwort", label: "Kennwort", type: "secret", default: "geheim" }],
  }]]]);
  const r = await call(router({ pool }).mw, { path: "/scripts", headers: TICKETS() });
  assert.equal(r.statusCode, 200);
  const s = r.body.data[0];
  assert.equal(s.version, 3);
  assert.equal(s.versionId, 41);
  assert.equal(JSON.stringify(r.body).includes("Remove-Item"), false);
  assert.equal(JSON.stringify(r.body).includes("geheim"), false);
  assert.deepEqual(s.parameters.map((p) => p.type), ["string", "secret"]);
  assert.match(pool.seen[0].sql, /archived_at IS NULL/);
});

// --- Alarme -----------------------------------------------------------------------------------------
const ALERT = (id, extra = {}) => ({ id, title: "Festplatte C: fast voll", detail: "5 % frei", severity: "warning", status: "open", kind: "", general_device_id: 12,
  device_name: "PC-07", opened_at: new Date(Date.UTC(2026, 9, 2, 8, 0, 0) - id * 60000).toISOString(), customer_id: 3, central_id: "c-musterbau", customer_name: "Musterbau GmbH", ...extra });

test("Alarmliste: Filter geprüft, Seiten mit nextCursor (Schlüsselmenge opened_at/id), kaputter Cursor → 400", async () => {
  const pool = fakePool([[/FROM rmm_alerts al JOIN customers c/, (p) => [ALERT(1), ALERT(2), ALERT(3)].slice(0, p[p.length - 1])]]);
  const { mw } = router({ pool });
  const r = await call(mw, { path: "/alerts", headers: TICKETS(), query: { limit: "2", severity: "warning,critical", customer: "c-musterbau", since: "2026-10-01T00:00:00Z" } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.length, 2);
  assert.equal(r.body.data[0].device.key, "g12");
  assert.equal(r.body.data[0].customer.centralId, "c-musterbau");
  assert.ok(r.body.nextCursor);
  const sql = pool.seen[0];
  assert.match(sql.sql, /ORDER BY al\.opened_at DESC, al\.id DESC/);
  assert.deepEqual(sql.params[0], ["open", "acknowledged", "suppressed"]);
  const next = await call(mw, { path: "/alerts", headers: TICKETS(), query: { limit: "2", cursor: r.body.nextCursor } });
  assert.equal(next.statusCode, 200);
  assert.match(pool.seen[1].sql, /\(al\.opened_at, al\.id\) </);
  // Cursor gehört zum Filter „open" — mit resolved ungültig.
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS(), query: { status: "resolved", cursor: r.body.nextCursor } })).body.error.code, "invalid_cursor");
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS(), query: { cursor: "kaputt!" } })).statusCode, 400);
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS(), query: { status: "alle" } })).body.error.code, "validation_error");
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS(), query: { severity: "egal" } })).body.error.code, "validation_error");
  assert.equal((await call(mw, { path: "/alerts", headers: TICKETS(), query: { since: "gestern" } })).body.error.code, "validation_error");
});

test("Alarm quittieren/auflösen über die Oberflächen-Route; Sonderalarm → 409 not_resolvable ohne Aufruf", async () => {
  let current = ALERT(5);
  const pool = fakePool([[/FROM rmm_alerts al JOIN customers c/, () => [current]]]);
  const { mw, calls } = router({ pool, dispatchResult: () => { current = { ...current, status: "acknowledged" }; return { status: 200, data: {} }; } });
  const r = await call(mw, { method: "POST", path: "/alerts/5/ack", headers: TICKETS(), body: { note: "Kümmere mich" } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.status, "acknowledged");
  assert.deepEqual(calls.dispatch[0], { method: "POST", path: "/api/alerts/5/ack", body: { note: "Kümmere mich" }, actor: "b.keller", keyName: "Skript Überwachung", requestId: undefined });
  current = ALERT(6, { kind: "incident" });
  const s = await call(mw, { method: "POST", path: "/alerts/6/resolve", headers: TICKETS(), body: {} });
  assert.equal(s.statusCode, 409);
  assert.equal(s.body.error.code, "not_resolvable");
  assert.equal(calls.dispatch.length, 1);
  assert.equal((await call(mw, { path: "/alerts/6", headers: TICKETS() })).body.data.resolvable, false);
});

// Review rl-w1, Befund 3: tickets fragt vor jeder Handlung den Kunden des Ziels ab.
test("Kundenbindung vor der Handlung: /scope nennt nur den Kunden (Gerät, Alarm, Job; globaler Job null), fremd → 404", async () => {
  const JOB = (customer) => ({ id: 8, name: "J", steps: [], schedule: { kind: "manual" }, enabled: true, ...(customer ? { customer_id: 3, central_id: "c-musterbau", customer_name: "Musterbau GmbH" } : { customer_id: null }) });
  let job = JOB(true);
  const pool = fakePool([...DEVICE_FOUND, [/FROM rmm_alerts al JOIN customers c/, (p) => (p[0] === 5 ? [ALERT(5)] : [])], [/FROM rmm_jobs j/, (p) => (p[1] === 8 || p[0] === 8 ? [job] : [])]]);
  const { mw, calls } = router({ pool });
  const want = { centralId: "c-musterbau", name: "Musterbau GmbH" };
  for (const path of ["/scope/devices/g12", "/scope/devices/a7", "/scope/alerts/5", "/scope/jobs/8"]) {
    const r = await call(mw, { path, headers: TICKETS() });
    assert.equal(r.statusCode, 200, path);
    assert.deepEqual(r.body, { data: { customer: want } }, path);
  }
  job = JOB(false);
  assert.deepEqual((await call(mw, { path: "/scope/jobs/8", headers: TICKETS() })).body, { data: { customer: null } });
  for (const path of ["/scope/devices/g99", "/scope/devices/kaputt", "/scope/alerts/6", "/scope/alerts/x", "/scope/jobs/9", "/scope/geraete/1"]) {
    const r = await call(mw, { path, headers: TICKETS() });
    assert.equal(r.statusCode, 404, path);
  }
  assert.equal(calls.dispatch.length, 0, "keine Handlung");
  assert.equal((await call(mw, { method: "POST", path: "/scope/alerts/5", headers: TICKETS() })).statusCode, 404, "nur GET");
});

// --- Befehle, Jobs ----------------------------------------------------------------------------------
test("Befehl: Ausgabe höchstens 16 KB, nur mit dem Recht des Befehlstyps; nie params", async () => {
  const big = "ä".repeat(20000);
  const row = { id: "0b0c3e1a-1111-4222-8333-444455556666", type: "RUN_POWERSHELL", source: "api", status: "success", exit_code: 0, output: big, params: { command: "Get-Secret" },
    created_by: "b.keller", created_at: "2026-10-02T08:00:00Z", agent_id: 7, general_device_id: 12, hostname: "PC-07", central_id: "c-musterbau", customer_name: "Musterbau GmbH" };
  const pool = fakePool([[/FROM rmm_commands cmd/, () => [row]]]);
  let r = await call(router({ pool, perms: new Set([...ALL_PERMS, "rmm.terminal.powershell"]) }).mw, { path: "/commands/0B0C3E1A-1111-4222-8333-444455556666", headers: TICKETS() });
  assert.equal(r.statusCode, 200);
  assert.ok(Buffer.byteLength(r.body.data.output, "utf8") <= 16 * 1024);
  assert.equal(r.body.data.outputTruncated, true);
  assert.equal(JSON.stringify(r.body).includes("Get-Secret"), false);
  r = await call(router({ pool }).mw, { path: "/commands/0b0c3e1a-1111-4222-8333-444455556666", headers: TICKETS() });
  assert.equal(r.body.data.output, null);
  assert.equal(r.body.data.outputHidden, true);
  assert.equal((await call(router({ pool }).mw, { path: "/commands/123", headers: TICKETS() })).statusCode, 404);
});

test("Joblauf: höchstens 50 Geräte, Demo-Kunden fallen weg, deviceIds nur aus den Zielen, agentIds an die Oberflächen-Route", async () => {
  const JOB = { id: 8, customer_id: null, name: "Temp leeren", steps: [{ type: "RUN_INVENTORY" }], schedule: { kind: "manual" }, enabled: true };
  const mkAgents = (n, customer = 3) => Array.from({ length: n }, (_, i) => ({ id: 100 + i, customer_id: customer, general_device_id: 200 + i, hostname: `PC-${i}` }));
  const pool = fakePool([[/FROM rmm_jobs j/, () => [JOB]], [/FROM customers c WHERE id = ANY/, (p) => p[0].filter((id) => id !== 77).map((id) => ({ id }))]]);
  let r = await call(router({ pool, resolveJobTargets: async () => mkAgents(51) }).mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.error.limit, 50);
  const demo = router({ pool, demo: [5], resolveJobTargets: async () => [...mkAgents(2), ...mkAgents(60, 5)] });
  r = await call(demo.mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.deepEqual(demo.calls.dispatch[0].body, { agentIds: [100, 101] });
  assert.equal(demo.calls.dispatch[0].path, "/api/rmm/jobs/8/run");
  const onlyDemo = router({ pool, demo: [5], resolveJobTargets: async () => mkAgents(3, 5) });
  r = await call(onlyDemo.mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.statusCode, 403);
  const sub = router({ pool, resolveJobTargets: async () => mkAgents(5) });
  r = await call(sub.mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: { deviceIds: ["g201", "a104"] } });
  assert.equal(r.statusCode, 201);
  assert.deepEqual(sub.calls.dispatch[0].body, { agentIds: [101, 104] });
  r = await call(sub.mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: { deviceIds: ["g999"] } });
  assert.equal(r.statusCode, 400);
  r = await call(router({ pool, resolveJobTargets: async () => mkAgents(2), halt: { all: true } }).mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.body.error.code, "policy_denied");
  r = await call(router({ pool, perms: new Set(["rmm.view", "rmm.jobs.edit"]) }).mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.body.error.permission, "rmm.command.inventory", "Recht jedes Schritts wie in der Oberfläche");
  const held = router({ pool, resolveJobTargets: async () => mkAgents(2), dispatchResult: () => ({ status: 202, data: { runId: 31, targets: 2, held: true, holdId: 4, holdUntil: "2026-10-02T08:20:00Z" } }) });
  r = await call(held.mw, { method: "POST", path: "/jobs/8/run", headers: TICKETS(), body: {} });
  assert.equal(r.statusCode, 202);
  assert.deepEqual([r.body.data.runId, r.body.data.status, r.body.data.releaseAt], [31, "held", "2026-10-02T08:20:00.000Z"]);
  assert.match(api.validateJobRun({ deviceIds: ["g1"], groupId: 2 }).error, /nicht beides/);
});

test("Jobliste: Schritte ohne Parameter (kein PowerShell-Text), Joblauf je Gerät ohne Ausgabe", async () => {
  const pool = fakePool([
    [/FROM rmm_jobs j/, () => [{ id: 8, customer_id: 3, central_id: "c-musterbau", customer_name: "Musterbau GmbH", name: "Aufräumen", steps: [{ type: "RUN_POWERSHELL", params: { command: "Remove-Item geheim" } }], enabled: true, schedule: { kind: "manual" } }]],
    [/FROM rmm_job_runs r LEFT JOIN customers/, () => [{ id: 31, job_id: 8, job_name: "Aufräumen", trigger: "manual", started_by: "b.keller", started_at: "2026-10-02T08:00:00Z", counts: { success: 1 } }]],
    [/FROM rmm_job_run_targets t/, () => [{ agent_id: 7, hostname: "PC-07", status: "success", detail: "", step_index: 0, command_id: "x", command_type: "RUN_POWERSHELL", command_status: "success", exit_code: 0, output: "geheime Ausgabe", general_device_id: 12 }]],
  ]);
  const { mw } = router({ pool });
  const list = await call(mw, { path: "/jobs", headers: TICKETS() });
  assert.equal(list.body.data[0].steps[0].label, "PowerShell-Befehl");
  assert.equal(JSON.stringify(list.body).includes("Remove-Item"), false);
  const run = await call(mw, { path: "/jobs/runs/31", headers: TICKETS() });
  assert.equal(run.statusCode, 200);
  assert.equal(run.body.data.targets[0].device.key, "g12");
  assert.equal(run.body.data.targets[0].command.exitCode, 0);
  assert.equal(JSON.stringify(run.body).includes("geheime Ausgabe"), false);
});

// --- Inventar, Software, Richtlinie, Kunde ---------------------------------------------------------
test("Inventar: Identität, Agent online, Messwerte, Patches, Ampeln, Score — keine Zugangsdaten/BitLocker", async () => {
  const pool = fakePool([
    ...DEVICE_FOUND,
    [/FROM general_devices gd LEFT JOIN locations/, () => [{ id: 12, name: "PC-07", geraetetyp: "Arbeitsplatz", serial: "SN-1", ip_adresse: "192.0.2.70", mac_adresse: "", location_name: "Zentrale", passwort: "enc:geheim" }]],
    [/FROM rmm_device_metrics/, () => [{ collected_at: "2026-10-02T07:59:00Z", cpu_percent: 12.4, mem_percent: 55.5, disks: [{ drive: "C:", freeGb: 20, totalGb: 200 }], uptime_seconds: 3600, logged_on_user: "MUSTER\\anna", pending_reboot: true, defender_ok: true, firewall_ok: false, bitlocker: "Schlüssel 1234" }]],
    [/rmm_inventory_uploads/, () => [{ server: { manufacturer: "Dell Inc.", model: "OptiPlex 7010" } }]],
    [/FROM rmm_device_patches/, () => [{ pending: 4, failed: 1 }]],
    [/rmm_device_software_upgrades WHERE agent_id/, () => [{ n: 2 }]],
  ]);
  const r = await call(router({ pool }).mw, { path: "/devices/g12/inventory", headers: TICKETS() });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const d = r.body.data;
  assert.equal(d.key, "g12");
  assert.equal(d.customer.centralId, "c-musterbau");
  assert.equal(d.agent.online, true);
  assert.equal(d.hardware.manufacturer, "Dell Inc.");
  assert.deepEqual(d.network.ips, ["192.0.2.7", "192.0.2.70"]);
  assert.equal(d.metrics.disks[0].freePercent, 10);
  assert.equal(d.metrics.firewallOk, false);
  assert.deepEqual(d.patches, { pending: 4, failed: 1, lastScanAt: null, lastInstallAt: null });
  assert.equal(d.softwareUpdates.available, 2);
  assert.equal(d.backup.state, "kritisch");
  assert.equal(d.antivirus.state, "ok");
  assert.equal(d.health.score, 70);
  const text = JSON.stringify(r.body);
  assert.equal(text.includes("enc:geheim"), false);
  assert.equal(text.includes("Schlüssel 1234"), false);
});

test("Software: Name, Version, Hersteller, verfügbare Version, CVE-Zahl", async () => {
  const pool = fakePool([...DEVICE_FOUND, [/FROM rmm_device_software s WHERE/, () => [{ name: "7-Zip", version: "22.01", publisher: "Igor Pavlov", install_date: "20240101", arch: "x64", available: "24.08", cves: 2 }]]]);
  const r = await call(router({ pool }).mw, { path: "/devices/g12/software", headers: TICKETS() });
  assert.deepEqual(r.body.data[0], { name: "7-Zip", version: "22.01", publisher: "Igor Pavlov", installDate: "20240101", architecture: "x64", availableVersion: "24.08", cveCount: 2 });
});

test("Richtlinie: Wert und Herkunft je Einstellung, nur Katalogschlüssel", async () => {
  const r = await call(router({ policy: { role: "windows-server", values: { scriptsEnabled: true, unbekannt: 1 }, sources: { scriptsEnabled: { scope: "customer", label: "Richtlinie Kunde Musterbau" } } } }).mw,
    { path: "/devices/g12/policy", headers: TICKETS() });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.data.settings.scriptsEnabled, { value: true, label: "Skripte erlaubt", source: { scope: "customer", label: "Richtlinie Kunde Musterbau" } });
  assert.equal(r.body.data.settings.unbekannt, undefined);
  assert.equal(r.body.data.role, "windows-server");
});

test("Kunde: Zähler (Geräte, online, Alarme nach Schwere, Updates, Ampeln) — fremder Kunde 404", async () => {
  const pool = fakePool([[/FROM customers c WHERE central_id = \$1/, (p) => (p[0] === "c-musterbau" ? [CUST] : [])]]);
  const summary = { devices: 10, agentDevices: 8, buckets: { offline: 1 }, counts: { online: 7, updates: 3, "av-veraltet": 1, backup: 0 }, alerts: { critical: 1, warning: 2, info: 0, total: 3 }, units: { updates: 12 } };
  const { mw } = router({ pool, summary });
  const r = await call(mw, { path: "/customers/c-musterbau/rmm", headers: TICKETS() });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.data.devices, { documented: 10, withAgent: 8, online: 7, offline: 1 });
  assert.equal(r.body.data.alertsOpen.critical, 1);
  assert.equal(r.body.data.updatesPending.updates, 12);
  assert.equal(r.body.data.antivirus.state, "warnung");
  assert.equal(r.body.data.backup.state, "ok");
  assert.equal((await call(mw, { path: "/customers/c-fremd/rmm", headers: TICKETS() })).statusCode, 404);
});

// --- Marke „via api", Herkunft 'api', Bedenkzeit ----------------------------------------------------
test("viaApiMiddleware: nur mit der echten Marke → req.viaApi, Kontext „via api (<Name>)“, source api", () => {
  const nonce = crypto.randomBytes(24).toString("base64url");
  const mw = api.viaApiMiddleware(nonce);
  const good = mkReq({ headers: { "X-Via-Api": `${nonce}.${encodeURIComponent("Monitoring Ü")}` } });
  good.ctx = {};
  mw(good, {}, () => {});
  assert.deepEqual(good.viaApi, { keyName: "Monitoring Ü" });
  assert.equal(good.ctx.via, "via api (Monitoring Ü)");
  assert.equal(api.commandSource(good), "api");
  for (const h of [`falsch.${encodeURIComponent("x")}`, nonce, "", `${nonce.slice(1)}x.y`]) {
    const bad = mkReq({ headers: { "X-Via-Api": h } });
    bad.ctx = {};
    mw(bad, {}, () => {});
    assert.equal(bad.viaApi, undefined, h);
    assert.equal(bad.ctx.via, undefined);
    assert.equal(api.commandSource(bad), "manual");
  }
});

test("Bedenkzeit gilt für source 'api' wie für 'manual' (Neustart eines Servers, neue Skriptversion)", () => {
  assert.equal(rmmHold.classifyCommand({ type: "REBOOT", server: true, source: "api" }).riskClass, "power-server");
  assert.equal(rmmHold.classifyCommand({ type: "RUN_SCRIPT", scriptKnown: false, source: "api" }).riskClass, "new-script");
  assert.equal(rmmHold.classifyCommand({ type: "REBOOT", server: true, source: "job" }), null);
  assert.ok(rmmHold.HUMAN_SOURCES.includes("api"));
});

// Review rl-w1, Befund 9: Verlauf nennt den API-Besitzer mit Mailadresse wie die Oberfläche.
test("createOwnerEmail: Mail aus dem settings-Verzeichnis, zwischengespeichert; unbekannt, ungültig oder settings weg → leer", async () => {
  let t = 0;
  let calls = 0;
  let users = [{ username: "B.Keller", email: "b.keller@example.test" }, { username: "x", email: "kaputt" }, { username: "y", email: "a@b\r\nX-Evil: 1" }];
  const lookup = api.createOwnerEmail({ fetchUsers: async () => { calls++; return users; }, now: () => t });
  assert.equal(await lookup("b.keller"), "b.keller@example.test");
  assert.equal(await lookup("x"), "", "ungültige Adresse fällt weg");
  assert.equal(await lookup("y"), "", "Zeilenumbruch fällt weg");
  assert.equal(await lookup(""), "");
  assert.equal(calls, 1, "ein Abruf für alle");
  t += 6 * 60 * 1000;
  users = null; // settings nicht erreichbar → letzter Stand bleibt
  assert.equal(await lookup("b.keller"), "b.keller@example.test");
  assert.equal(calls, 2);
  assert.equal(await lookup("b.keller"), "b.keller@example.test");
  assert.equal(calls, 2, "Fehlschlag 30 s gemerkt");
  const none = api.createOwnerEmail({ fetchUsers: async () => { throw new Error("weg"); } });
  assert.equal(await none("b.keller"), "");
  assert.equal(await api.createOwnerEmail({})("b.keller"), "");
});

test("Loopback: X-Authentik-Email nur mit gültiger Adresse, Benutzername bleibt; Router reicht die Mail des Besitzers weiter", async () => {
  const seen = [];
  const app = (req, res) => { seen.push(req.headers); res.setHeader("content-type", "application/json"); res.end("{}"); };
  const lb = api.createLoopback(app, { secret: "s", nonce: "n".repeat(32) });
  try {
    await lb.call({ method: "POST", path: "/x", body: {}, actor: "b.keller", keyName: "K", email: "b.keller@example.test" });
    await lb.call({ method: "POST", path: "/x", body: {}, actor: "b.keller", keyName: "K", email: "" });
    await lb.call({ method: "POST", path: "/x", body: {}, actor: "b.keller", keyName: "K", email: "kein mail" });
  } finally {
    lb.close();
  }
  assert.equal(seen[0]["x-authentik-email"], "b.keller@example.test");
  assert.equal(seen[0]["x-authentik-username"], "b.keller");
  assert.equal(seen[1]["x-authentik-email"], undefined);
  assert.equal(seen[2]["x-authentik-email"], undefined);
  const pool = fakePool([[/FROM rmm_alerts al JOIN customers c/, () => [ALERT(5)]]]);
  const { mw, calls } = router({ pool, ownerEmail: async (u) => (u === "b.keller" ? "b.keller@example.test" : ""), dispatchResult: () => ({ status: 200, data: {} }) });
  const res = await call(mw, { method: "POST", path: "/alerts/5/ack", headers: TICKETS(), body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.dispatch[0].actor, "b.keller");
  assert.equal(calls.dispatch[0].email, "b.keller@example.test");
});

test("cutOutput schneidet kein Zeichen entzwei; parseDeviceRef nimmt g/a/Zahl", () => {
  const out = api.cutOutput("€".repeat(10), 7);
  assert.equal(out.output, "€€");
  assert.equal(out.truncated, true);
  assert.deepEqual(api.parseDeviceRef("g12"), { kind: "device", id: 12 });
  assert.deepEqual(api.parseDeviceRef("12"), { kind: "device", id: 12 });
  assert.deepEqual(api.parseDeviceRef("a7"), { kind: "agent", id: 7 });
  for (const bad of ["r5", "g0", "g99999999999", "", "a-1", "g1;DROP"]) assert.equal(api.parseDeviceRef(bad), null, bad);
});
