// Fernsteuerung für Konten mit Kundenbeschränkung (Auftrag kke-fern, Spec
// emha-plans/2026-12-08-spec-fernsteuerung-kundenkreis.md). Schalter SCOPE_REMOTE=off|on (Vorgabe off):
//   off — Schranke und Sitzung für Beschränkte zu, byte-gleich wie vor dem Umbau;
//   on  — Beschränkte kommen durch, wenn doku UND MeshCentral bestätigen, dass der MeshCentral-Benutzer
//         nur Geräte-Rechte auf Kunden im Kreis hat (keine Gruppen-, keine Verwaltungsrechte).
// MeshCentral ist hier eine Attrappe, die wie meshuser.js 1.3.1 antwortet (`users` ohne responseid).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.REMOTE_HOST = "remote.example.test";
process.env.REMOTE_LOGIN_KEY = crypto.randomBytes(80).toString("hex");
process.env.REMOTE_MESH_UNATTENDED = "mesh-u";
process.env.REMOTE_MESH_CONSENT = "mesh-c";

const { Scope, SYSTEM } = require("@emha/stack-core/stack-scope");
const policyStore = require("./rmm/policy-store");
const remote = require("./rmm/remote-routes");
const remoteScope = require("./lib/remote-scope");
const mc = require("./lib/mesh-control");
const meshUsersLib = require("./lib/mesh-users");

const TECH_MESH = "user//t-0123456789ab";
const TECH = { "X-Authentik-Username": "tech", "X-Authentik-Email": "tech@example.test", "X-Authentik-Uid": "0123456789abcdef0123456789abcdef" };
const NODE_HEX = "a1b2c3d4e5f60718";
const NODE = mc.meshNodeId(NODE_HEX);
const FOREIGN_NODE = mc.meshNodeId("ffeeddccbbaa9988");
const AGENT = { id: 7, customer_id: 3, hostname: "PC-07", mesh_node_id: NODE_HEX, mesh_group: "consent", general_device_id: 11, status: "active" };
const FOREIGN = { ...AGENT, id: 8, customer_id: 9, hostname: "PC-08", mesh_node_id: "ffeeddccbbaa9988" };
const OPEN_POLICY = { remoteConsent: "user-consent", scriptsEnabled: true, terminalEnabled: true, filesAccess: "full" };

const restricted = (ids = [3]) => new Scope({ all: false, localIds: new Set(ids), mode: "on", user: "tech" });
const logMode = () => new Scope({ all: true, mode: "log", user: "tech", strict: restricted() });
// settings nicht erreichbar: die Rechteauskunft liefert „beschränkt, leer" (scopeFallback).
const fallback = () => new Scope({ all: false, localIds: new Set(), mode: "on", user: "tech" });
const TECH_RIGHTS = mc.TECH_SITE_RIGHTS;

function withRemote(t, value) {
  const old = process.env.SCOPE_REMOTE;
  if (value === undefined) delete process.env.SCOPE_REMOTE; else process.env.SCOPE_REMOTE = value;
  t.after(() => { if (old === undefined) delete process.env.SCOPE_REMOTE; else process.env.SCOPE_REMOTE = old; });
}

// ---- Schalter -----------------------------------------------------------------------------------

test("SCOPE_REMOTE: nur „on“ schaltet ein, alles andere (auch leer, unbekannt) ist off", (t) => {
  for (const [v, want] of [[undefined, false], ["", false], ["off", false], ["log", false], ["yes", false], ["1", false], ["on", true], [" ON ", true]]) {
    withRemote(t, v);
    assert.equal(remoteScope.enabled(), want, `SCOPE_REMOTE=${JSON.stringify(v)}`);
  }
});

// ---- Steuerkanal: Benutzerzustand bei MeshCentral ------------------------------------------------

// Attrappe wie meshuser.js 1.3.1: `users` antwortet bei Erfolg OHNE responseid (serverCommandUsers),
// bei fehlendem Recht MIT responseid und result "Access denied".
function fakeWs(users, { denied = false } = {}) {
  const sent = [];
  class FakeWs {
    constructor() { this.listeners = {}; setImmediate(() => this.emit("open", {})); }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg); }
    send(text) {
      const cmd = JSON.parse(text);
      sent.push(cmd);
      if (cmd.action !== "users") return;
      // Dazwischen ein Ereignis an das Dienstkonto (Abo '*'): darf nicht als Antwort gelten.
      setImmediate(() => this.emit("message", { data: JSON.stringify({ action: "event", event: { action: "users" } }) }));
      const reply = denied ? { action: "users", responseid: cmd.responseid, result: "Access denied" } : { action: "users", users, tag: cmd.tag };
      setImmediate(() => this.emit("message", { data: JSON.stringify(reply) }));
    }
    close() { setImmediate(() => this.emit("close", {})); }
  }
  return { FakeWs, sent };
}

test("Steuerkanal userState: liest siteadmin und Links aus `users` (Antwort ohne responseid)", async () => {
  const { FakeWs, sent } = fakeWs([
    { _id: "user//emha", siteadmin: 0xFFFFFFFF },
    { _id: TECH_MESH, siteadmin: TECH_RIGHTS, links: { [NODE]: { rights: 8 } } },
  ]);
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs });
  const state = await client.withSession((c) => c.userState(TECH_MESH));
  assert.deepEqual(state, { exists: true, siteadmin: TECH_RIGHTS, links: [NODE] });
  assert.equal(sent[0].action, "users");
  const none = await client.withSession((c) => c.userState("user//t-ffffffffffff"));
  assert.deepEqual(none, { exists: false, siteadmin: 0, links: [] });
});

test("Steuerkanal userState: „Access denied“ wirft (nie still „kein Benutzer“)", async () => {
  const { FakeWs } = fakeWs([], { denied: true });
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs, timeoutMs: 500 });
  await assert.rejects(client.withSession((c) => c.userState(TECH_MESH)), /Benutzerliste/);
});

// ---- Regel: was MeshCentral über den Benutzer sagen darf ------------------------------------------

test("meshStateRefusal: nur Sperrbits, nur Geräte-Links, jedes Gerät im Kreis", () => {
  const nodes = new Map([[NODE, [3]], [FOREIGN_NODE, [9]]]);
  const sc = restricted();
  const ok = (state) => remoteScope.meshStateRefusal(state, nodes, sc);
  assert.equal(ok({ exists: false, siteadmin: 0, links: [] }), null, "noch kein Benutzer");
  assert.equal(ok({ exists: true, siteadmin: TECH_RIGHTS, links: [NODE] }), null);
  assert.equal(ok({ exists: true, siteadmin: 0, links: [] }), null);
  assert.match(ok({ exists: true, siteadmin: 0xFFFFFFFF, links: [] }), /Verwaltungsrechte/);
  assert.match(ok({ exists: true, siteadmin: TECH_RIGHTS | 2, links: [] }), /Verwaltungsrechte/, "Benutzer verwalten");
  assert.match(ok({ exists: true, siteadmin: 2048, links: [] }), /Verwaltungsrechte/, "alle Ereignisse");
  assert.match(ok({ exists: true, siteadmin: "x", links: [] }), /Verwaltungsrechte/);
  assert.match(ok({ exists: true, siteadmin: TECH_RIGHTS, links: ["mesh//abc"] }), /Gerätegruppe/);
  assert.match(ok({ exists: true, siteadmin: TECH_RIGHTS, links: ["ugrp//abc"] }), /Gerätegruppe/);
  assert.match(ok({ exists: true, siteadmin: TECH_RIGHTS, links: [NODE, FOREIGN_NODE] }), /außerhalb/);
  assert.match(ok({ exists: true, siteadmin: TECH_RIGHTS, links: ["node//unbekannt"] }), /außerhalb/, "Gerät, das doku nicht kennt");
  assert.match(remoteScope.meshStateRefusal({ exists: true, siteadmin: 0, links: [NODE] }, new Map([[NODE, [3, 9]]]), sc), /außerhalb/,
    "zwei Agenten mit demselben Knoten: alle müssen im Kreis liegen");
  assert.match(remoteScope.meshStateRefusal({ exists: true, siteadmin: 0, links: [NODE] }, nodes, fallback()), /außerhalb/, "scopeFallback");
});

// ---- Routen mit Attrappen -------------------------------------------------------------------------

function harness({ agent = AGENT, grants = [], meshState = null, meshError = null, agents = [AGENT, FOREIGN], perms = ["rmm.remote.desktop"] } = {}) {
  const routes = {};
  const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
  const queries = [];
  const audits = [];
  const opened = [];
  const meshCalls = [];
  const pool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM rmm_remote_grants g\s+JOIN rmm_agents/.test(sql)) return { rows: grants };
      if (/SELECT mesh_node_id, customer_id FROM rmm_agents/.test(sql)) return { rows: agents.map((a) => ({ mesh_node_id: a.mesh_node_id, customer_id: a.customer_id })) };
      if (/FROM rmm_agents WHERE id/.test(sql)) return { rows: agent && Number(params[0]) === agent.id ? [agent] : [] };
      if (/INSERT INTO rmm_remote_sessions/.test(sql)) return { rows: [{ id: 55 }] };
      return { rows: [] };
    },
  };
  const mesh = {
    async withSession(fn) {
      return fn({
        async moveDevice() { return "unchanged"; },
        async userState(u) {
          meshCalls.push(u);
          if (meshError) throw meshError;
          return meshState || { exists: true, siteadmin: TECH_RIGHTS, links: [NODE] };
        },
      });
    },
  };
  const meshUsers = {
    identityOf: meshUsersLib.identityOf,
    GRANT_MINUTES: meshUsersLib.GRANT_MINUTES,
    async revokeGrants() { return { revoked: 0, requested: 0, errors: [], reset: 0 }; },
    async openGrant(_pool, m, args) {
      opened.push(args);
      // Wie die echte openGrant: verify nach ensureUser und nach dem Setzen, im selben Steuerkanal.
      if (args.verify) await m.withSession(async (c) => { await args.verify(c, TECH_MESH); await args.verify(c, TECH_MESH); });
      return { meshUser: TECH_MESH, grantId: 1, expiresAt: new Date(Date.now() + 7200000) };
    },
  };
  const hasPermission = (_req, name) => perms.includes(name);
  const requirePermission = (req, res, name) => {
    if (hasPermission(req, name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  remote.register(app, {
    pool, requirePermission, hasPermission, logAudit: async (_p, e) => { audits.push(e); }, currentUser: (req) => req.header("X-Authentik-Email") || "unbekannt",
    isAdminReq: () => false, mesh, meshUsers, resetWaitMs: 100,
  });
  return { routes, queries, audits, opened, meshCalls };
}

function call(handler, { headers = {}, params = {}, body = {}, scope } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {}, body: undefined,
      set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      type(v) { this.headers["content-type"] = v; return this; },
      json(b) { this.body = b; resolve(this); return this; },
      send(b) { this.body = b; resolve(this); return this; },
      end() { resolve(this); return this; },
    };
    const req = { params, body, scope, header: (n) => headers[n] };
    Promise.resolve(handler(req, res)).then(() => { if (res.body === undefined && res.statusCode !== 204) resolve(res); });
  });
}

const gate = (h, scope, path = "/") => call(h.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": path }, scope });
const session = (h, scope, id = "7", mode = "desktop") => call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id }, body: { mode }, scope });
const LIVE_GRANT = { agent_id: 7, customer_id: 3, wanted: true };

test("off (Vorgabe): Beschränkte an Schranke und Sitzung abgelehnt, Text wie bisher, kein MeshCentral-Aufruf", async (t) => {
  for (const value of [undefined, "off", "quatsch"]) {
    withRemote(t, value);
    remoteScope.clearCache();
    t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
    const h = harness({ grants: [LIVE_GRANT] });
    const g = await gate(h, restricted());
    assert.equal(g.statusCode, 403);
    assert.equal(g.body, "Die Fernsteuerungsoberfläche zeigt alle Kunden und ist für Konten mit Kundenbeschränkung gesperrt.");
    assert.equal(h.audits[0].detail, "Konto mit Kundenbeschränkung");
    const s = await session(h, restricted());
    assert.equal(s.statusCode, 403);
    assert.deepEqual(s.body, { error: "Die Fernsteuerung läuft über eine Oberfläche, die für Konten mit Kundenbeschränkung gesperrt ist." });
    assert.equal(h.opened.length, 0);
    assert.equal(h.meshCalls.length, 0);
    t.mock.restoreAll();
  }
});

test("off: Übersicht zeigt Beschränkten je Modus den Grund (Knopf aus), Unbeschränkten nichts Neues", async (t) => {
  withRemote(t, "off");
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ perms: ["rmm.view", "rmm.remote.desktop", "rmm.terminal.powershell", "rmm.files.write"] });
  const r = await call(h.routes["GET /api/agents/:id/remote"], { headers: TECH, params: { id: "7" }, scope: restricted() });
  for (const mode of remote.MODES) assert.match(r.body.blocked[mode], /Kundenbeschränkung/);
  const u = await call(h.routes["GET /api/agents/:id/remote"], { headers: TECH, params: { id: "7" }, scope: SYSTEM });
  for (const mode of remote.MODES) assert.equal(u.body.blocked[mode], null);
  withRemote(t, "on");
  const on = await call(h.routes["GET /api/agents/:id/remote"], { headers: TECH, params: { id: "7" }, scope: restricted() });
  for (const mode of remote.MODES) assert.equal(on.body.blocked[mode], null);
});

test("on, beschränkt, Gerät im Kreis: Sitzung mit Nachprüfung vor und nach dem Recht, Schranke danach offen", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ grants: [LIVE_GRANT] });
  const s = await session(h, restricted());
  assert.equal(s.statusCode, 200, JSON.stringify(s.body));
  assert.ok(s.body.url);
  assert.equal(h.opened.length, 1);
  assert.equal(typeof h.opened[0].verify, "function", "beschränkt: openGrant mit Nachprüfung");
  assert.equal(h.meshCalls.length, 2, "vor und nach dem Setzen, ohne Zwischenspeicher");
  const g = await gate(h, restricted());
  assert.equal(g.statusCode, 204);
  const again = await gate(h, restricted(), "/scripts/x.js");
  assert.equal(again.statusCode, 204);
  assert.equal(h.meshCalls.length, 3, "Schranke fragt MeshCentral höchstens einmal je Zwischenspeicher-Frist");
});

test("on, beschränkt, Gerät außerhalb: 404 wie der Riegel, kein Recht, kein Token, kein MeshCentral", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ agent: FOREIGN });
  const s = await session(h, restricted(), "8");
  assert.equal(s.statusCode, 404);
  assert.deepEqual(s.body, { error: "Nicht gefunden" }, "byte-gleich zur 404 des Riegels (server.js notFound)");
  assert.equal(h.opened.length, 0);
  assert.equal(h.meshCalls.length, 0);
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)));
});

test("Riegel: Sitzung, Übersicht, Einrichten je Gerät sind Klasse „kunde“ (fremd und unbekannt = dieselbe 404)", () => {
  const { createScopeMap } = require("./lib/scope-map");
  const { createScope } = require("@emha/stack-core/stack-scope");
  const scopes = createScope({ app: "doku", isAdmin: () => false, username: () => "t", localCustomers: async () => [] });
  const guard = scopes.guard(createScopeMap({ pool: { query: async () => ({ rows: [] }) } }));
  for (const [m, p] of [["POST", "/api/agents/7/remote/session"], ["GET", "/api/agents/7/remote"], ["GET", "/api/agents/7/quick-actions"]]) {
    const hit = guard.classify(m, p);
    assert.ok(hit, `${m} ${p} eingeordnet`);
    assert.equal(hit.cls, "kunde", `${m} ${p}`);
  }
  // Die Schranke selbst hat keinen Kunden im Pfad: Klasse „global“, der Handler prüft (Spec 3).
  assert.equal(guard.classify("GET", "/api/remote/gate").cls, "global");
});

test("on, beschränkt: Schranke zu ohne gültiges Recht, mit fremdem Recht, bei Gruppenrechten, Verwaltungsrechten, MeshCentral weg", async (t) => {
  withRemote(t, "on");
  const cases = [
    { name: "kein Recht", opts: { grants: [] }, want: /Starte die Sitzung/ },
    { name: "nur entzogen-unbestätigt", opts: { grants: [{ ...LIVE_GRANT, wanted: false }] }, want: /Starte die Sitzung/ },
    { name: "Recht auf fremdem Gerät", opts: { grants: [LIVE_GRANT, { agent_id: 8, customer_id: 9, wanted: true }] }, want: /außerhalb/ },
    { name: "Gruppenrecht", opts: { grants: [LIVE_GRANT], meshState: { exists: true, siteadmin: TECH_RIGHTS, links: [NODE, "mesh//x"] } }, want: /Gerätegruppe/ },
    { name: "Site-Admin", opts: { grants: [LIVE_GRANT], meshState: { exists: true, siteadmin: 0xFFFFFFFF, links: [NODE] } }, want: /Verwaltungsrechte/ },
    { name: "fremder Link in MeshCentral", opts: { grants: [LIVE_GRANT], meshState: { exists: true, siteadmin: 0, links: [NODE, FOREIGN_NODE] } }, want: /außerhalb/ },
    { name: "MeshCentral nicht erreichbar", opts: { grants: [LIVE_GRANT], meshError: new Error("MeshCentral ist nicht erreichbar.") }, want: /nicht erreichbar/ },
  ];
  for (const c of cases) {
    remoteScope.clearCache();
    const h = harness(c.opts);
    const g = await gate(h, restricted());
    assert.equal(g.statusCode, 403, c.name);
    assert.match(g.body, c.want, c.name);
    assert.equal(h.audits.length, 1, `${c.name}: Seitenaufruf protokolliert`);
    assert.equal(h.audits[0].result, "denied");
  }
});

test("on, beschränkt: Ablehnung wird nicht zwischengespeichert, Erfolg nur kurz", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const bad = harness({ grants: [LIVE_GRANT], meshError: new Error("weg") });
  assert.equal((await gate(bad, restricted())).statusCode, 403);
  const good = harness({ grants: [LIVE_GRANT] });
  assert.equal((await gate(good, restricted())).statusCode, 204, "nach dem Ausfall sofort wieder offen");
  assert.ok(remoteScope.CACHE_MS <= 30000);
});

test("on, beschränkt: settings weg (scopeFallback, Kreis leer) → Schranke zu, Sitzung 404", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ grants: [LIVE_GRANT] });
  assert.equal((await gate(h, fallback())).statusCode, 403);
  const s = await session(h, fallback());
  assert.equal(s.statusCode, 404);
  assert.equal(h.opened.length, 0);
});

test("on, beschränkt: ohne Recht Fernsteuerung bleibt die Schranke zu (Text: fehlendes Recht)", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const h = harness({ grants: [LIVE_GRANT], perms: ["rmm.view"] });
  const g = await gate(h, restricted());
  assert.equal(g.statusCode, 403);
  assert.match(g.body, /fehlt dir das Recht/);
  assert.equal(h.meshCalls.length, 0);
});

test("on, beschränkt: Nachprüfung scheitert → Sitzung abgelehnt mit Grund, Fehler im Verlauf", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ meshState: { exists: true, siteadmin: TECH_RIGHTS, links: [NODE, "ugrp//g"] } });
  // Echte Fehlerbehandlung von openGrant: verify wirft → Recht zurück, Fehler weiter.
  const s = await session(h, restricted());
  assert.equal(s.statusCode, 403);
  assert.match(s.body.error, /Gerätegruppe/);
  assert.equal(s.body.url, undefined);
  assert.ok(h.audits.some((a) => a.result === "error" && /Gerätegruppe/.test(a.detail)));
});

test("on, unbeschränkt, Superuser, Probebetrieb (log), Kreis aus: Verhalten unverändert, keine Nachprüfung", async (t) => {
  withRemote(t, "on");
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  for (const [name, scope] of [["unbeschränkt", SYSTEM], ["log", logMode()], ["ohne Riegel", undefined]]) {
    remoteScope.clearCache();
    const h = harness({ grants: [] });
    assert.equal((await gate(h, scope)).statusCode, 204, name);
    const s = await session(h, scope);
    assert.equal(s.statusCode, 200, name);
    assert.equal(h.opened[0].verify, undefined, `${name}: openGrant ohne Nachprüfung`);
    assert.equal(h.meshCalls.length, 0, name);
  }
});

// ---- openGrant: verify im selben Steuerkanal, Fehlschlag nimmt das Recht zurück ---------------------

function grantDb() {
  const log = [];
  return {
    log,
    async query(sql, params) {
      log.push({ sql, params });
      if (/INSERT INTO rmm_mesh_users/.test(sql)) return { rows: [{ mesh_user: params[0] }] };
      if (/INSERT INTO rmm_remote_grants/.test(sql)) return { rows: [{ id: 41, expires_at: new Date(Date.now() + 3600000) }] };
      if (/SELECT g.id, g.mode/.test(sql)) return { rows: [{ id: 41, mode: "desktop", wanted: !log.some((q) => /revoke_reason = 'fehler'/.test(q.sql)) }] };
      return { rows: [] };
    },
  };
}

test("openGrant: verify läuft nach ensureUser und nach dem Setzen; wirft es, wird das Recht zurückgenommen", async () => {
  const steps = [];
  const mesh = {
    async withSession(fn) {
      return fn({
        async ensureUser() { steps.push("ensureUser"); return "exists"; },
        async setDeviceRights(u, n, r) { steps.push(`rights:${r ? "set" : "0"}`); },
        async nodeGroups() { return new Map([[NODE, "mesh//c"]]); },
        endDesktop() {},
      });
    },
  };
  const ok = await meshUsersLib.openGrant(grantDb(), mesh, {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t",
    verify: async () => { steps.push("verify"); },
  });
  assert.equal(ok.meshUser, TECH_MESH);
  assert.deepEqual(steps, ["ensureUser", "verify", "rights:set", "verify"]);

  steps.length = 0;
  let n = 0;
  const db = grantDb();
  await assert.rejects(meshUsersLib.openGrant(db, mesh, {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t",
    verify: async () => { steps.push("verify"); if (++n === 2) throw new meshUsersLib.GrantError("Gerätegruppe", 403); },
  }), /Gerätegruppe/);
  assert.ok(db.log.some((q) => /revoke_reason = 'fehler'/.test(q.sql)), "Recht als Wunsch entzogen");
  assert.equal(steps.at(-1), "rights:0", "MeshCentral zurückgesetzt");

  steps.length = 0;
  await assert.rejects(meshUsersLib.openGrant(grantDb(), mesh, {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t",
    verify: async () => { throw new meshUsersLib.GrantError("Verwaltungsrechte", 403); },
  }), /Verwaltungsrechte/);
  assert.ok(!steps.includes("rights:set"), "vor dem Setzen abgelehnt: nie ein Recht gesetzt");
});

// ---- Aufräumlauf: Kreis enger → bei on zusätzlich trennen ---------------------------------------------

test("revokeOutsideScope: bei on trennt der Entzug wegen Kreis offene Sitzungen, bei off wie bisher nicht", async (t) => {
  for (const [value, wantReset] of [["on", true], ["off", false]]) {
    withRemote(t, value);
    const resets = [];
    meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
    const db = {
      async query(sql) {
        if (/FROM rmm_remote_grants g\s+JOIN rmm_agents a ON a.id = g.agent_id\s+JOIN rmm_mesh_users/.test(sql)) {
          return { rows: [{ id: 41, mesh_user: TECH_MESH, customer_id: 9, username: "tech", authentik_uid: "u" }] };
        }
        if (/UPDATE rmm_remote_grants SET revoked_at/.test(sql)) return { rows: [{ id: 41, session_id: null, mesh_user: TECH_MESH, node_id: NODE_HEX, agent_id: 8 }] };
        if (/count\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 1 }] };
        return { rows: [] };
      },
    };
    const mesh = { async withSession(fn) { return fn({ async nodeGroups() { return new Map([[NODE, "m"], [FOREIGN_NODE, "m"]]); }, async setDeviceRights() {}, endDesktop() {} }); } };
    const r = await meshUsersLib.revokeOutsideScope(db, mesh, async () => restricted());
    assert.equal(r.requested, 1, value);
    assert.equal(resets.length > 0, wantReset, `SCOPE_REMOTE=${value}`);
    meshUsersLib.onSessionReset(null);
  }
});

// ---- Schnellaktionen am Gerät: Knopf nur, wo der Server ihn erlaubt ------------------------------------

test("Schnellaktion Fernsteuerung: off → Beschränkten mit Grund nicht angeboten; on → wie für alle", (t) => {
  const req = (scope) => ({ scope });
  withRemote(t, "off");
  assert.match(remote.scopeRefusal(req(restricted())), /Kundenbeschränkung/);
  assert.equal(remote.scopeRefusal(req(SYSTEM)), null);
  assert.equal(remote.scopeRefusal(req(undefined)), null);
  assert.equal(remote.scopeRefusal(req(logMode())), null, "Probebetrieb sperrt nie");
  withRemote(t, "on");
  assert.equal(remote.scopeRefusal(req(restricted())), null);
});

test("Schnellaktionen am Gerät: Symbol Fernsteuerung für Beschränkte bei off gesperrt mit Grund, bei on frei", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const routes = {};
  require("./lib/quick-actions").register({ get: (p, h) => { routes[p] = h; } }, {
    pool: { query: async (sql) => ({ rows: /FROM rmm_agents/.test(sql) ? [AGENT] : [] }) },
    requirePermission: () => true, hasPermission: () => true,
    commandQueue: { refusal: async () => null }, policyStore, policies: require("./rmm/policies"), remoteRoutes: remote,
  });
  const item = async (scope) => (await call(routes["/api/agents/:id/quick-actions"], { params: { id: "7" }, scope })).body.items.find((i) => i.key === "remote");
  withRemote(t, "off");
  const off = await item(restricted());
  assert.equal(off.ok, false);
  assert.match(off.reason, /Kundenbeschränkung/);
  assert.equal((await item(SYSTEM)).ok, true, "unbeschränkt unverändert");
  withRemote(t, "on");
  assert.equal((await item(restricted())).ok, true);
});
