// Paket rmm-im-ticket (D4): GET /api/internal/devices/:key/brief — die Gerätekarte der Ticketakte
// (tickets ruft sie mit Dienst-Token und dem Nutzer des Tickets auf). Geprüft gegen eine
// Pool-Attrappe, ohne Datenbank und ohne node_modules: Rechte (ohne Recht `{}`, RMM nur mit
// rmm.view, Zugangsdaten nur als Zahl mit doku.secrets), Kundenbindung, Schrankgeräte, die Wörter
// des Agent-Zustands, Alarme, Aktivitäten (höchstens fünf) und die Route (nur Absender tickets).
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
const APPS = ["doku", "tickets", "status", "customers"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));
process.env.SERVICE_KEY_DOKU = KEYS.doku.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const sa = require("@emha/stack-core/service-auth");
const { buildBrief, briefRouter, activityFor, agentWord, KEY_RE } = require("./lib/device-brief");

const C = "11111111-2222-3333-4444-555555555555";
const NOW = Date.parse("2026-10-01T12:00:00Z");
const minutesAgo = (m) => new Date(NOW - m * 60000);
const ALL = new Set(["rmm.view", "doku.secrets", "rmm.remote.desktop", "rmm.command.reboot", "rmm.script.run"]);
const VIEW = new Set(["rmm.view"]);

const DEVICE = { id: 12, name: "FW-01", kind: "Firewall", os: "pfSense 2.7", ip: "10.10.0.1", location: "Zentrale Ulm", has_pw: true, customer_id: 7, customer_name: "Musterbau GmbH", central_id: C };
const AGENT = { id: 5, hostname: "FW-01", status: "active", os: "FreeBSD 14", ip_address: "10.10.0.77", agent_version: "2.7.3", heartbeat_state: "ok", approval_pending_at: null, seen: minutesAgo(2) };

function fakePool(overrides = {}) {
  const calls = [];
  const fixtures = {
    general: [DEVICE],
    rack: [],
    agent: [AGENT],
    metrics: [{ pending_reboot: false }],
    alerts: [],
    secrets: [{ n: 2 }],
    ...overrides,
  };
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM general_devices gd/.test(sql)) return { rows: fixtures.general };
      if (/FROM devices d JOIN racks/.test(sql)) return { rows: fixtures.rack };
      if (/FROM rmm_agents a/.test(sql) && !/rmm_device_secrets/.test(sql)) return { rows: fixtures.agent };
      if (/FROM rmm_device_metrics/.test(sql)) return { rows: fixtures.metrics };
      if (/FROM rmm_alerts/.test(sql)) return { rows: fixtures.alerts };
      if (/FROM rmm_device_secrets/.test(sql)) return { rows: fixtures.secrets };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}
const ACTIVITY = [
  { at: "2026-10-01T10:00:00.000Z", title: "Skript „Bereinigung“ ausgeführt", detail: "x", actor: "a.schmidt", kind: "commands" },
  { at: "2026-10-01T11:30:00.000Z", title: "Windows-Updates installiert", detail: "", actor: "", kind: "updates" },
  { at: "2026-09-30T08:00:00.000Z", title: "Fernsteuerung (Desktop)", detail: "", actor: "m.weber", kind: "remote" },
];
const activityOf = async () => ACTIVITY;
const healthOf = async () => null;
const brief = (pool, key, opts = {}) => buildBrief(pool, key, { perms: ALL, now: NOW, activityOf, healthOf, ...opts });
const rmmQueries = (pool) => pool.calls.filter((c) => /rmm_/.test(c.sql));

test("Schlüssel: nur g<zahl> oder r<zahl>", () => {
  for (const ok of ["g1", "g12", "r7", "g1234567890"]) assert.match(ok, KEY_RE);
  for (const bad of ["12", "g0", "g", "x1", "g1a", "G1", "g01", "g12345678901", "g1;DROP", ""]) assert.doesNotMatch(bad, KEY_RE, bad);
});

test("Mit allen Rechten: Gerät, Kunde, Standort, Agent mit Wort, Alarme, Aktivitäten, Neustart, Zugangsdaten als Zahl", async () => {
  const pool = fakePool({ alerts: [{ id: 9, title: "Festplatte C: voll", severity: "critical", status: "open", opened_at: minutesAgo(90), total: 1 }] });
  const b = await brief(pool, "g12");
  assert.equal(b.key, "g12");
  assert.equal(b.name, "FW-01");
  assert.equal(b.kind, "Firewall");
  assert.deepEqual(b.customer, { centralId: C, name: "Musterbau GmbH" });
  assert.equal(b.location, "Zentrale Ulm");
  assert.equal(b.os, "FreeBSD 14", "das Betriebssystem des Agenten gewinnt");
  assert.equal(b.ip, "10.10.0.77", "letzte IP kommt vom Agenten");
  assert.deepEqual(b.agent, { word: "online", state: "online", online: true, hostname: "FW-01", version: "2.7.3", lastContactAt: minutesAgo(2).toISOString() });
  assert.equal(b.pendingReboot, false);
  assert.deepEqual(b.alerts, { total: 1, items: [{ id: 9, severity: "critical", severityWord: "kritisch", title: "Festplatte C: voll", since: minutesAgo(90).toISOString(), state: "offen" }] });
  assert.equal(b.activity.length, 3);
  assert.deepEqual(b.activity[0], { at: "2026-10-01T11:30:00.000Z", title: "Windows-Updates installiert" }, "neueste zuerst, nur Titel und Zeit");
  assert.deepEqual(b.credentials, { count: 3 }, "Gerätekennwort + zwei aktuelle Schlüssel — nur die Zahl");
  assert.deepEqual(b.can, { remote: true, reboot: true, script: true });
  assert.equal("health" in b, false, "ohne Gesundheitsscore (D1) bleibt das Feld weg");
});

test("Geheimnisse: nie Spalten mit Inhalt, Zugangsdaten nur gezählt, Gerätekennwort nur als vorhanden", async () => {
  const pool = fakePool();
  const b = await brief(pool, "g12");
  const json = JSON.stringify(b);
  assert.doesNotMatch(json, /passwort|password|secret|token|credential_hash|machine_guid|mac/i);
  const sec = pool.calls.find((c) => /rmm_device_secrets/.test(c.sql)).sql;
  assert.match(sec, /count\(\*\)/);
  const dev = pool.calls.find((c) => /FROM general_devices gd/.test(c.sql)).sql;
  assert.doesNotMatch(dev.replace(/\(gd\.passwort <> ''\)/g, ""), /passwort|benutzername|\bpw\b/, "das Kennwort wird nur auf Vorhandensein verglichen");
  const agentSql = pool.calls.find((c) => /FROM rmm_agents a/.test(c.sql)).sql;
  assert.doesNotMatch(agentSql, /credential_hash|machine_guid|smbios|serial|mac/i);
});

test("Ohne Recht (kein Aufrufer, kein tool-doku) gibt es `{}` — und keine einzige Abfrage", async () => {
  for (const perms of [null, undefined]) {
    const pool = fakePool();
    assert.deepEqual(await brief(pool, "g12", { perms }), {});
    assert.equal(pool.calls.length, 0);
  }
});

test("Ungültiger Schlüssel oder unbekanntes Gerät: `{}`; Kunde im Papierkorb/inaktiv kommt gar nicht erst aus der Abfrage", async () => {
  const pool = fakePool();
  assert.deepEqual(await brief(pool, "12"), {});
  assert.deepEqual(await brief(pool, "g12; DROP TABLE x"), {});
  assert.equal(pool.calls.length, 0, "ein ungültiger Schlüssel erreicht die Datenbank nie");
  assert.deepEqual(await brief(fakePool({ general: [] }), "g12"), {}, "unbekannt oder Kunde gelöscht");
  const sql = fakePool();
  await brief(sql, "g12");
  assert.match(sql.calls.find((c) => /FROM general_devices gd/.test(c.sql)).sql, /c\.deleted_at IS NULL AND c\.active IS NOT FALSE/);
});

test("Kundenbindung: gehört das Gerät zu einem anderen Kunden als genannt, `{}`", async () => {
  assert.equal((await brief(fakePool(), "g12", { customer: C })).name, "FW-01");
  assert.deepEqual(await brief(fakePool(), "g12", { customer: "99999999-2222-3333-4444-555555555555" }), {});
  assert.deepEqual(await brief(fakePool({ general: [{ ...DEVICE, central_id: null }] }), "g12", { customer: C }), {}, "Kunde ohne zentrale Kennung nie raten");
});

test("Nur tool-doku (ohne rmm.view): Grunddaten, keine RMM-Abfrage, keine Alarme, kein Agent, keine Knöpfe", async () => {
  const pool = fakePool();
  const b = await brief(pool, "g12", { perms: new Set(["doku.write"]) });
  assert.equal(b.name, "FW-01");
  assert.equal(b.agent, null);
  assert.equal(b.alerts, undefined);
  assert.equal(b.activity, undefined);
  assert.equal(b.pendingReboot, undefined);
  assert.equal(b.credentials, undefined);
  assert.deepEqual(b.can, { remote: false, reboot: false, script: false });
  assert.equal(rmmQueries(pool).length, 0, "ohne rmm.view läuft keine einzige RMM-Abfrage");
});

test("Zugangsdaten-Zahl nur mit doku.secrets; Knöpfe nur mit dem jeweiligen Recht UND rmm.view UND Agent", async () => {
  const noSecrets = await brief(fakePool(), "g12", { perms: new Set(["rmm.view", "rmm.remote.desktop"]) });
  assert.equal(noSecrets.credentials, undefined);
  assert.deepEqual(noSecrets.can, { remote: true, reboot: false, script: false });
  const onlySecrets = await brief(fakePool(), "g12", { perms: new Set(["doku.secrets"]) });
  assert.deepEqual(onlySecrets.credentials, { count: 3 }, "wie beim Chip „Verknüpft“: die Zahl hängt allein an doku.secrets");
  assert.equal(onlySecrets.agent, null, "ohne rmm.view trotzdem kein Agent");
  const reboot = await brief(fakePool(), "g12", { perms: new Set(["rmm.view", "rmm.command.reboot"]) });
  assert.deepEqual(reboot.can, { remote: false, reboot: true, script: false });
  const script = await brief(fakePool(), "g12", { perms: new Set(["rmm.view", "rmm.script.run"]) });
  assert.deepEqual(script.can, { remote: false, reboot: false, script: true });
  // Rechte ohne Agent: keine Knöpfe
  const noAgent = await brief(fakePool({ agent: [] }), "g12", { perms: ALL });
  assert.equal(noAgent.agent, null);
  assert.deepEqual(noAgent.can, { remote: false, reboot: false, script: false });
  assert.equal(noAgent.pendingReboot, null, "ohne Agent unbekannt, nicht „nein“");
});

test("Gerätekennwort zählt auch ohne RMM nicht mit, wenn kein doku.secrets da ist; mit Recht zählt es allein", async () => {
  const b = await brief(fakePool({ agent: [], secrets: [{ n: 0 }] }), "g12", { perms: new Set(["rmm.view", "doku.secrets"]) });
  assert.deepEqual(b.credentials, { count: 1 });
  const none = await brief(fakePool({ general: [{ ...DEVICE, has_pw: false }], secrets: [{ n: 0 }] }), "g12", { perms: ALL });
  assert.equal(none.credentials, undefined, "keine Zugangsdaten: das Feld fehlt (statt „0“)");
});

test("Schrankgerät r<id>: Grunddaten ohne Agent, auch mit allen Rechten keine RMM-Abfrage", async () => {
  const pool = fakePool({ rack: [{ id: 7, name: "Patchfeld A", kind: "patchpanel", location: "Serverraum", rack_name: "Rack 1", customer_id: 7, customer_name: "Musterbau GmbH", central_id: C }] });
  const b = await brief(pool, "r7");
  assert.equal(b.key, "r7");
  assert.equal(b.name, "Patchfeld A");
  assert.equal(b.agent, null);
  assert.deepEqual(b.can, { remote: false, reboot: false, script: false });
  assert.equal(rmmQueries(pool).length, 0);
  assert.deepEqual(await brief(fakePool({ rack: [] }), "r7"), {});
});

test("Agent-Wörter: online, verzögert, offline, noch nie gemeldet, Quarantäne, wartet auf Freigabe — online nur im ersten Fall", () => {
  const w = (a) => agentWord({ ...AGENT, ...a }, NOW);
  assert.deepEqual([w({ seen: minutesAgo(2) }).word, w({ seen: minutesAgo(2) }).online], ["online", true]);
  assert.deepEqual([w({ seen: minutesAgo(20) }).word, w({ seen: minutesAgo(20) }).online], ["verzögert", false]);
  assert.deepEqual([w({ seen: minutesAgo(300) }).word, w({ seen: minutesAgo(300) }).online], ["offline", false]);
  assert.deepEqual([w({ seen: null }).word, w({ seen: null }).online], ["noch nie gemeldet", false]);
  assert.equal(w({ status: "quarantined" }).word, "Quarantäne");
  assert.equal(w({ status: "quarantined" }).online, false);
  assert.equal(w({ approval_pending_at: minutesAgo(5) }).word, "wartet auf Freigabe");
  assert.equal(w({ approval_pending_at: minutesAgo(5) }).online, false);
});

test("Ausstehender Neustart: Messwert oder Heartbeat-Zustand", async () => {
  assert.equal((await brief(fakePool({ metrics: [{ pending_reboot: true }] }), "g12")).pendingReboot, true);
  assert.equal((await brief(fakePool({ agent: [{ ...AGENT, heartbeat_state: "pending_reboot" }], metrics: [] }), "g12")).pendingReboot, true);
  assert.equal((await brief(fakePool({ metrics: [{ pending_reboot: null }] }), "g12")).pendingReboot, false);
});

test("Alarme: Schwere als Wort, Zustand als Wort, Zahl = Gesamtzahl", async () => {
  const rows = [
    { id: 1, title: "A", severity: "critical", status: "open", opened_at: minutesAgo(10), total: 3 },
    { id: 2, title: "B", severity: "warning", status: "acknowledged", opened_at: minutesAgo(20), total: 3 },
    { id: 3, title: "C", severity: "info", status: "open", opened_at: minutesAgo(30), total: 3 },
  ];
  const b = await brief(fakePool({ alerts: rows }), "g12");
  assert.equal(b.alerts.total, 3);
  assert.deepEqual(b.alerts.items.map((a) => [a.severityWord, a.state]), [["kritisch", "offen"], ["Warnung", "quittiert"], ["Info", "offen"]]);
  assert.deepEqual((await brief(fakePool(), "g12")).alerts, { total: 0, items: [] });
});

test("Aktivitäten: höchstens fünf, neueste zuerst, nur Titel und Zeit — kein Akteur, keine Einzelheiten", async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ at: new Date(NOW - i * 3600000).toISOString(), title: `Eintrag ${i}`, detail: "geheim?", actor: "x" }));
  const b = await brief(fakePool(), "g12", { activityOf: async () => many.slice().reverse() });
  assert.equal(b.activity.length, 5);
  assert.deepEqual(b.activity.map((a) => a.title), ["Eintrag 0", "Eintrag 1", "Eintrag 2", "Eintrag 3", "Eintrag 4"]);
  for (const a of b.activity) assert.deepEqual(Object.keys(a).sort(), ["at", "title"]);
  // Fällt die Aktivitätsabfrage aus, bleibt der Rest der Karte stehen.
  const broken = await brief(fakePool(), "g12", { activityOf: async () => { throw new Error("kaputt"); } });
  assert.deepEqual(broken.activity, []);
  assert.equal(broken.name, "FW-01");
});

test("Gesundheitsscore (D1): Zahl und Wort der Stufe mit rmm.view und Agent; sonst fehlt das Feld", async () => {
  const asked = [];
  const live = async (pool, { agentId, now }) => { asked.push([agentId, now]); return { score: 42, level: "kritisch", word: "kritisch", sign: "✕", reasons: [{ points: 25, text: "geheim?" }] }; };
  const b = await brief(fakePool(), "g12", { healthOf: live });
  assert.deepEqual(b.health, { score: 42, label: "kritisch", level: "kritisch" }, "nur Zahl, Wort und Stufe — keine Gründe");
  assert.deepEqual(asked, [[AGENT.id, NOW]]);
  // Ohne rmm.view, ohne Agent und für Schrankgeräte wird gar nicht gerechnet.
  asked.length = 0;
  assert.equal((await brief(fakePool(), "g12", { perms: new Set(["doku.secrets"]), healthOf: live })).health, undefined);
  assert.equal((await brief(fakePool({ agent: [] }), "g12", { healthOf: live })).health, undefined);
  assert.equal((await brief(fakePool({ general: [], rack: [{ ...DEVICE, rack_name: "R1" }] }), "r3", { healthOf: live })).health, undefined);
  assert.equal(asked.length, 0);
  // Kein Wert (Agent wartet) oder eine kaputte Rechnung: Feld fehlt, die Karte steht.
  assert.equal((await brief(fakePool(), "g12", { healthOf: async () => null })).health, undefined);
  const broken = await brief(fakePool(), "g12", { healthOf: async () => { throw new Error("kaputt"); } });
  assert.equal(broken.health, undefined);
  assert.equal(broken.agent.word, "online");
});

test("activityFor: Befehle, Updates und Fernsitzungen — nie Alarme oder Doku-Änderungen — des einen Geräts", async () => {
  const seen = [];
  const overview = {
    resolveScope: async (_pool, args) => { seen.push(["scope", args]); return { scope: { customerId: args.customerId, device: args.device } }; },
    loadActivity: async (_pool, scope, q, opts) => {
      seen.push(["load", q.kind, q.limit, q.days, opts.canChanges, scope.device]);
      return { rows: [{ at: `2026-10-01T0${seen.length}:00:00.000Z`, title: `t-${q.kind}` }], next: null };
    },
  };
  const rows = await activityFor({}, { customerId: 7, deviceId: 12 }, { overview });
  assert.deepEqual(seen[0], ["scope", { customerId: 7, device: { kind: "g", id: 12 } }]);
  const kinds = seen.filter((s) => s[0] === "load").map((s) => s[1]).sort();
  assert.deepEqual(kinds, ["commands", "remote", "updates"]);
  for (const s of seen.filter((x) => x[0] === "load")) assert.deepEqual([s[2], s[3], s[4]], [5, null, false], "fünf Zeilen, ohne Zeitgrenze, ohne Doku-Änderungen");
  assert.equal(rows.length, 3);
  const none = await activityFor({}, { customerId: 7, deviceId: 12 }, { overview: { resolveScope: async () => ({ notFound: true }), loadActivity: async () => { throw new Error("nicht erreichbar"); } } });
  assert.deepEqual(none, []);
});

// --- Route ----------------------------------------------------------------------------------------
const token = (iss) => sa.signServiceToken({ iss, aud: "doku", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } });
function req({ path, method = "GET", headers = {}, query = {} } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, originalUrl: `/api/internal/devices${path}`, ip: "10.0.0.5", query, get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()] };
}
function res() {
  const r = { statusCode: 200, body: undefined, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
  r.end = () => r;
  r.json = (b) => { r.body = b; r.done(); return r; };
  r.done = () => {};
  return r;
}
const quiet = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };
async function call(mw, request) {
  const r = res();
  let nexted = false;
  await new Promise((resolve) => {
    r.done = resolve;
    const origEnd = r.end;
    r.end = (...a) => { origEnd(...a); resolve(); return r; };
    quiet(() => mw(request, r, () => { nexted = true; resolve(); }));
  });
  return { r, nexted };
}
const router = (opts = {}) => briefRouter({ getPool: () => fakePool(), secret: "alt", permissionsOf: async () => ALL, activityOf, ...opts });

test("Route: Token von tickets bekommt die Karte, Absender status nicht (404), Methoden und Pfade anderer Routen laufen weiter", async () => {
  const ok = await call(router(), req({ path: "/g12/brief", query: { user: "a.schmidt" }, headers: { "X-Service-Token": token("tickets") } }));
  assert.equal(ok.r.statusCode, 200);
  assert.equal(ok.r.body.name, "FW-01");
  assert.equal(ok.r.headers["cache-control"], "no-store");
  assert.equal((await call(router(), req({ path: "/g12/brief", headers: { "X-Service-Token": token("status") } }))).r.statusCode, 404);
  assert.equal((await call(router(), req({ path: "/g12/brief" }))).r.statusCode, 404, "ohne Ausweis");
  const legacy = await call(router(), req({ path: "/g12/brief", headers: { "X-Internal-Auth": "alt" } }));
  assert.equal(legacy.r.statusCode, 404, "altes Geheimnis öffnet nichts mehr (strikt ist Standard)");
  assert.equal((await call(router(), req({ path: "/g12/brief", method: "POST", headers: { "X-Service-Token": token("tickets") } }))).nexted, true);
  assert.equal((await call(router(), req({ path: "/g12/other", headers: { "X-Service-Token": token("tickets") } }))).nexted, true);
});

test("Route: ungültiger Schlüssel 400, kein Recht `{}` mit 200, Kunde aus ?customer= bindet", async () => {
  // Jeder Aufruf trägt sein eigenes Token (die Wiederholsperre lässt ein Token nur einmal zu).
  const hdr = () => ({ "X-Service-Token": token("tickets") });
  assert.equal((await call(router(), req({ path: "/abc/brief", headers: hdr() }))).r.statusCode, 400);
  const none = await call(router({ permissionsOf: async () => null }), req({ path: "/g12/brief", headers: hdr() }));
  assert.equal(none.r.statusCode, 200);
  assert.deepEqual(none.r.body, {});
  const wrong = await call(router(), req({ path: "/g12/brief", query: { customer: "99999999-2222-3333-4444-555555555555" }, headers: hdr() }));
  assert.deepEqual(wrong.r.body, {});
  const right = await call(router(), req({ path: "/g12/brief", query: { customer: C }, headers: hdr() }));
  assert.equal(right.r.body.name, "FW-01");
});

test("Route: der Aufrufer-Nutzer geht an permissionsOf, nie in die Datenbank", async () => {
  let seen = null;
  const mw = router({ permissionsOf: async (r) => { seen = r.query.user; return VIEW; } });
  const out = await call(mw, req({ path: "/g12/brief", query: { user: "a.schmidt" }, headers: { "X-Service-Token": token("tickets") } }));
  assert.equal(seen, "a.schmidt");
  assert.deepEqual(out.r.body.can, { remote: false, reboot: false, script: false });
});

test("Ein Fehler in der Abfrage wird zum Express-Fehler (kein Absturz, keine Stapelspur im Body)", async () => {
  const boom = router({ getPool: () => ({ query: async () => { throw new Error("db weg"); } }) });
  const r = res();
  const err = await new Promise((resolve) => quiet(() => boom(req({ path: "/g12/brief", query: { user: "x" }, headers: { "X-Service-Token": token("tickets") } }), r, resolve)));
  assert.match(String(err.message), /db weg/);
});
