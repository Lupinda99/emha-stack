// Fernsteuerung für Konten mit Kundenbeschränkung (Auftrag kke-fern, zweite Runde: Weg S, Spec
// emha-plans/2026-12-08-spec-fernsteuerung-kundenkreis.md „Nachtrag zweite Runde“). Schalter SCOPE_REMOTE=off|on:
//   off — Schranke und Sitzung für Beschränkte zu, byte-gleich wie vor dem Umbau; gültige Freigaben werden entzogen;
//   on  — Beschränkte bekommen KEINE MeshCentral-Sitzung, sondern eine Gerätefreigabe des Freigabe-Benutzers
//         `user//s-…`; die Schranke öffnet nur deren Seite (/sharing?c=…) und deren Dateien.
// MeshCentral ist hier eine Attrappe, die wie meshuser.js 1.3.1 antwortet.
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
const SHARE_MESH = "user//s-0123456789ab";
const TECH = { "X-Authentik-Username": "tech", "X-Authentik-Email": "tech@example.test", "X-Authentik-Uid": "0123456789abcdef0123456789abcdef" };
const NODE_HEX = "a1b2c3d4e5f60718";
const NODE = mc.meshNodeId(NODE_HEX);
const FOREIGN_NODE = mc.meshNodeId("ffeeddccbbaa9988");
const AGENT = { id: 7, customer_id: 3, hostname: "PC-07", mesh_node_id: NODE_HEX, mesh_group: "consent", general_device_id: 11, status: "active" };
const FOREIGN = { ...AGENT, id: 8, customer_id: 9, hostname: "PC-08", mesh_node_id: "ffeeddccbbaa9988" };
const OPEN_POLICY = { remoteConsent: "user-consent", scriptsEnabled: true, terminalEnabled: true, filesAccess: "full" };
const SHARE_C = "Ab12@$cdEFghIJklMNopQRstUVwx";
const SHARE_HASH = meshUsersLib.shareHash(SHARE_C);

const restricted = (ids = [3]) => new Scope({ all: false, localIds: new Set(ids), mode: "on", user: "tech" });
const logMode = () => new Scope({ all: true, mode: "log", user: "tech", strict: restricted() });
// settings nicht erreichbar: die Rechteauskunft liefert „beschränkt, leer" (scopeFallback).
const fallback = () => new Scope({ all: false, localIds: new Set(), mode: "on", user: "tech" });
const SHARE_RIGHTS = mc.SHARE_SITE_RIGHTS;

function withRemote(t, value) {
  const old = process.env.SCOPE_REMOTE;
  if (value === undefined) delete process.env.SCOPE_REMOTE; else process.env.SCOPE_REMOTE = value;
  t.after(() => { if (old === undefined) delete process.env.SCOPE_REMOTE; else process.env.SCOPE_REMOTE = old; });
}

// ---- Schalter und Kennungen ---------------------------------------------------------------------

test("SCOPE_REMOTE: nur „on“ schaltet ein, alles andere (auch leer, unbekannt) ist off", (t) => {
  for (const [v, want] of [[undefined, false], ["", false], ["off", false], ["log", false], ["yes", false], ["1", false], ["on", true], [" ON ", true]]) {
    withRemote(t, v);
    assert.equal(remoteScope.enabled(), want, `SCOPE_REMOTE=${JSON.stringify(v)}`);
  }
});

test("Freigabe-Benutzer: eigene Kennung je Person, gesperrt, GUESTSHARING nur für ihn, nie ein Login-Token", () => {
  assert.equal(mc.shareUserFor(TECH["X-Authentik-Uid"]), SHARE_MESH);
  assert.equal(mc.shareUserFor(""), null);
  assert.ok(mc.isShareUser(SHARE_MESH));
  assert.ok(!mc.isShareUser(TECH_MESH));
  assert.ok(!mc.isShareUser("user//emha"));
  assert.equal(mc.SHARE_SITE_RIGHTS, mc.TECH_SITE_RIGHTS | 32, "Sperrbits + gesperrt, sonst nichts");
  assert.equal(mc.rightsForUser(SHARE_MESH, ["desktop"]), mc.rightsFor(["desktop"]) | mc.MESHRIGHT.GUESTSHARING);
  assert.equal(mc.rightsForUser(TECH_MESH, ["desktop"]), mc.rightsFor(["desktop"]), "Techniker unverändert");
  assert.equal(mc.rightsForUser(SHARE_MESH, []), 0, "entziehen bleibt 0");
  assert.throws(() => remote.loginToken(SHARE_MESH), /nur Technikerkonten/);
});

// ---- Steuerkanal: Attrappe wie meshuser.js 1.3.1 ---------------------------------------------------

// `users` antwortet bei Erfolg OHNE responseid; createDeviceShareLink schickt den Befehl mit result/url/publicid
// zurück; removeDeviceShare schickt zuerst {removed}, dann {result:"OK"} mit derselben responseid.
function fakeWs({ users = [], denied = false, share = null, removeReply = null } = {}) {
  const sent = [];
  const urls = [];
  class FakeWs {
    constructor(url) { urls.push(url); this.listeners = {}; setImmediate(() => this.emit("open", {})); }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg); }
    reply(obj) { setImmediate(() => this.emit("message", { data: JSON.stringify(obj) })); }
    send(text) {
      const cmd = JSON.parse(text);
      sent.push(cmd);
      if (cmd.action === "users") {
        this.reply({ action: "event", event: { action: "users" } });
        this.reply(denied ? { action: "users", responseid: cmd.responseid, result: "Access denied" } : { action: "users", users, tag: cmd.tag });
      } else if (cmd.action === "createDeviceShareLink") {
        this.reply(share || { ...cmd, result: "OK", url: `https://remote.example.test:443/sharing?c=${SHARE_C}`, publicid: "PUB1" });
      } else if (cmd.action === "removeDeviceShare") {
        for (const r of removeReply || [{ action: "removeDeviceShare", removed: { publicid: cmd.publicid } }, { action: "removeDeviceShare", result: "OK" }]) {
          this.reply({ ...r, responseid: cmd.responseid });
        }
      }
    }
    close() { setImmediate(() => this.emit("close", {})); }
  }
  return { FakeWs, sent, urls };
}

function decodeCookie(key, value) {
  const buf = Buffer.from(String(value).replace(/@/g, "+").replace(/\$/g, "/"), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key.subarray(0, 32), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8"));
}

test("Steuerkanal userState: liest siteadmin und Links aus `users` (Antwort ohne responseid)", async () => {
  const { FakeWs, sent } = fakeWs({ users: [
    { _id: "user//emha", siteadmin: 0xFFFFFFFF },
    { _id: SHARE_MESH, siteadmin: SHARE_RIGHTS, links: { [NODE]: { rights: 8 } } },
  ] });
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs });
  const state = await client.withSession((c) => c.userState(SHARE_MESH));
  assert.deepEqual(state, { exists: true, siteadmin: SHARE_RIGHTS, links: [NODE] });
  assert.equal(sent[0].action, "users");
  const none = await client.withSession((c) => c.userState("user//s-ffffffffffff"));
  assert.deepEqual(none, { exists: false, siteadmin: 0, links: [] });
});

test("Steuerkanal userState: „Access denied“ wirft (nie still „kein Benutzer“)", async () => {
  const { FakeWs } = fakeWs({ denied: true });
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs, timeoutMs: 500 });
  await assert.rejects(client.withSession((c) => c.userState(SHARE_MESH)), /Benutzerliste/);
});

test("Steuerkanal als Freigabe-Benutzer: Cookie nennt nur user//s-…, jeder andere Name wird abgelehnt", async () => {
  const key = crypto.randomBytes(80);
  const { FakeWs, urls } = fakeWs();
  const client = mc.createClient({ url: "ws://remote/control.ashx", key, WebSocketImpl: FakeWs });
  await client.withSession(async () => {}, { as: SHARE_MESH });
  await client.withSession(async () => {});
  const who = urls.map((u) => decodeCookie(key, new URL(u).searchParams.get("auth")).userid);
  assert.deepEqual(who, [SHARE_MESH, "user//emha"]);
  for (const bad of [TECH_MESH, "user//emha", "user//s-x", ""]) {
    await assert.rejects(client.withSession(async () => {}, { as: bad }), /nur Freigabe-Benutzer/, bad);
  }
  assert.equal(urls.length, 2, "abgelehnte Namen öffnen keinen Kanal");
});

test("Steuerkanal ensureUser: Freigabe-Benutzer mit SHARE_SITE_RIGHTS, Techniker wie bisher", async () => {
  const { FakeWs, sent } = fakeWs();
  class Replying extends FakeWs {
    send(text) { super.send(text); const cmd = JSON.parse(text); if (cmd.action === "adduser") this.reply({ action: "adduser", responseid: cmd.responseid, result: "ok" }); }
  }
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: Replying });
  await client.withSession(async (c) => { await c.ensureUser(SHARE_MESH, "Tech"); await c.ensureUser(TECH_MESH, "Tech"); });
  assert.deepEqual(sent.filter((s) => s.action === "adduser").map((s) => [s.username, s.siteadmin]),
    [["s-0123456789ab", mc.SHARE_SITE_RIGHTS], ["t-0123456789ab", mc.TECH_SITE_RIGHTS]]);
});

test("Steuerkanal createShare: genau ein Knoten, Modus als p, Zeitraum in Sekunden, liefert nur `c` und publicid", async () => {
  const { FakeWs, sent } = fakeWs();
  const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs });
  const start = Date.UTC(2026, 11, 8, 10, 0, 0);
  const r = await client.withSession((c) => c.createShare({ nodeId: NODE_HEX, mode: "terminal", guestName: "Tech Niker", start, end: start + 7200000 }), { as: SHARE_MESH });
  assert.deepEqual(r, { publicId: "PUB1", cookie: SHARE_C });
  const cmd = sent.find((s) => s.action === "createDeviceShareLink");
  assert.equal(cmd.nodeid, NODE);
  assert.equal(cmd.p, 1);
  assert.equal(cmd.consent, 0, "Rückfrage bestimmt die Gerätegruppe");
  assert.equal(cmd.start, start / 1000);
  assert.equal(cmd.end, start / 1000 + 7200);
  assert.equal(cmd.expire, undefined, "nie unbefristet");
  await assert.rejects(client.withSession((c) => c.createShare({ nodeId: NODE_HEX, mode: "x", start, end: start + 1 }), { as: SHARE_MESH }), /Modus/);
});

test("Steuerkanal createShare: Ablehnung oder Antwort ohne brauchbares `c` wirft", async () => {
  for (const share of [
    { action: "deviceShares", result: "Access denied" },
    { action: "createDeviceShareLink", result: "OK", url: "https://x/sharing", publicid: "P" },
    { action: "createDeviceShareLink", result: "OK", url: `https://x/sharing?c=${SHARE_C}` },
  ]) {
    const { FakeWs } = fakeWs();
    class Custom extends FakeWs {
      send(text) { const cmd = JSON.parse(text); this.reply({ ...share, responseid: cmd.responseid }); }
    }
    const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: Custom, timeoutMs: 300 });
    await assert.rejects(client.withSession((c) => c.createShare({ nodeId: NODE_HEX, mode: "desktop", start: 0, end: 1000 }), { as: SHARE_MESH }), /Gerätefreigabe/);
  }
});

test("Steuerkanal removeShare: gelöscht, gab es nicht mehr, Fehler", async () => {
  const run = async (removeReply) => {
    const { FakeWs } = fakeWs({ removeReply });
    const client = mc.createClient({ url: "ws://remote/control.ashx", key: crypto.randomBytes(80), WebSocketImpl: FakeWs, timeoutMs: 300 });
    return client.withSession((c) => c.removeShare(NODE_HEX, "PUB1"), { as: SHARE_MESH });
  };
  assert.equal(await run(null), "removed");
  assert.equal(await run([{ action: "removeDeviceShare", removed: null }, { action: "removeDeviceShare", result: "Invalid device share identifier." }]), "missing");
  await assert.rejects(run([{ action: "deviceShares", result: "Access denied" }]), /nicht löschen/);
});

// ---- Regel: was MeshCentral über den Freigabe-Benutzer sagen darf ---------------------------------

test("meshStateRefusal: nur Sperrbits (mit „gesperrt“), nur Geräte-Links, jedes Gerät im Kreis", () => {
  const nodes = new Map([[NODE, [3]], [FOREIGN_NODE, [9]]]);
  const sc = restricted();
  const ok = (state) => remoteScope.meshStateRefusal(state, nodes, sc);
  assert.equal(ok({ exists: false, siteadmin: 0, links: [] }), null, "noch kein Benutzer");
  assert.equal(ok({ exists: true, siteadmin: SHARE_RIGHTS, links: [NODE] }), null);
  assert.equal(ok({ exists: true, siteadmin: 0, links: [] }), null);
  assert.match(ok({ exists: true, siteadmin: 0xFFFFFFFF, links: [] }), /Verwaltungsrechte/);
  assert.match(ok({ exists: true, siteadmin: SHARE_RIGHTS | 2, links: [] }), /Verwaltungsrechte/, "Benutzer verwalten");
  assert.match(ok({ exists: true, siteadmin: 2048, links: [] }), /Verwaltungsrechte/, "alle Ereignisse");
  assert.match(ok({ exists: true, siteadmin: "x", links: [] }), /Verwaltungsrechte/);
  assert.match(ok({ exists: true, siteadmin: SHARE_RIGHTS, links: ["mesh//abc"] }), /Gerätegruppe/);
  assert.match(ok({ exists: true, siteadmin: SHARE_RIGHTS, links: ["ugrp//abc"] }), /Gerätegruppe/);
  assert.match(ok({ exists: true, siteadmin: SHARE_RIGHTS, links: [NODE, FOREIGN_NODE] }), /außerhalb/);
  assert.match(ok({ exists: true, siteadmin: SHARE_RIGHTS, links: ["node//unbekannt"] }), /außerhalb/, "Gerät, das doku nicht kennt");
  assert.match(remoteScope.meshStateRefusal({ exists: true, siteadmin: 0, links: [NODE] }, new Map([[NODE, [3, 9]]]), sc), /außerhalb/,
    "zwei Agenten mit demselben Knoten: alle müssen im Kreis liegen");
  assert.match(remoteScope.meshStateRefusal({ exists: true, siteadmin: 0, links: [NODE] }, nodes, fallback()), /außerhalb/, "scopeFallback");
});

// ---- Routen mit Attrappen -------------------------------------------------------------------------

// grants: Zeilen für grantsRefusal ({agent_id, customers, wanted}); shares: {hash, customers} gültiger Freigaben.
function harness({ agent = AGENT, grants = [], shares = [], filesShares = [], meshState = null, meshError = null, agents = [AGENT, FOREIGN], perms = ["rmm.remote.desktop"] } = {}) {
  const routes = {};
  const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
  const queries = [];
  const audits = [];
  const opened = [];
  const meshCalls = [];
  const pool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/g\.mode = 'files'/.test(sql)) return { rows: filesShares.map((s) => ({ agent_id: 7, node_id: NODE_HEX, customers: s.customers })) };
      if (/share_cookie_sha256 = \$2/.test(sql)) return { rows: shares.filter((s) => s.hash === params[1]).map((s) => ({ agent_id: 7, node_id: NODE_HEX, customers: s.customers })) };
      if (/FROM rmm_remote_grants g\s+WHERE g.mesh_user = \$1 AND/.test(sql)) return { rows: grants };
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
          return meshState || { exists: true, siteadmin: SHARE_RIGHTS, links: [NODE] };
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
      const meshUser = args.share ? SHARE_MESH : TECH_MESH;
      // Wie die echte openGrant: verify nach ensureUser und nach dem Setzen, im selben Steuerkanal.
      if (args.verify) await m.withSession(async (c) => { await args.verify(c, meshUser); await args.verify(c, meshUser); });
      return { meshUser, grantId: 1, expiresAt: new Date(Date.now() + 7200000), ...(args.share ? { shareCookie: SHARE_C } : {}) };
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
const LIVE_GRANT = { agent_id: 7, customers: [3], wanted: true };
const SHARE = { hash: SHARE_HASH, customers: [3] };
const SHARING = `/sharing?c=${SHARE_C}`;

test("off (Vorgabe): Beschränkte an Schranke und Sitzung abgelehnt, Text wie bisher, kein MeshCentral-Aufruf", async (t) => {
  for (const value of [undefined, "off", "quatsch"]) {
    withRemote(t, value);
    remoteScope.clearCache();
    t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
    const h = harness({ grants: [LIVE_GRANT], shares: [SHARE] });
    const g = await gate(h, restricted());
    assert.equal(g.statusCode, 403);
    assert.equal(g.body, "Die Fernsteuerungsoberfläche zeigt alle Kunden und ist für Konten mit Kundenbeschränkung gesperrt.");
    assert.equal(h.audits[0].detail, "Konto mit Kundenbeschränkung");
    assert.equal((await gate(h, restricted(), SHARING)).statusCode, 403, "auch eine alte Freigabe bleibt bei off zu");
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

test("on, beschränkt, Gerät im Kreis: Gerätefreigabe statt Login-Token, Nachprüfung vor und nach dem Recht", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ grants: [LIVE_GRANT], shares: [SHARE] });
  const s = await session(h, restricted());
  assert.equal(s.statusCode, 200, JSON.stringify(s.body));
  assert.equal(s.body.url, `https://remote.example.test/sharing?c=${encodeURIComponent(SHARE_C)}`);
  assert.doesNotMatch(s.body.url, /login=|gotonode=/, "keine MeshCentral-Sitzung");
  assert.equal(s.body.meshUser, SHARE_MESH);
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].share, true);
  assert.equal(typeof h.opened[0].verify, "function", "beschränkt: openGrant mit Nachprüfung");
  assert.deepEqual(h.meshCalls, [SHARE_MESH, SHARE_MESH], "vor und nach dem Setzen, ohne Zwischenspeicher, für den Freigabe-Benutzer");
  assert.ok(h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql) && q.params[5] === SHARE_MESH), "Sitzung nennt den Freigabe-Benutzer");
  assert.ok(h.audits.some((a) => /Gerätefreigabe/.test(a.detail)));
});

test("on, beschränkt: Schranke öffnet nur die eigene Freigabe und deren Dateien, nie Oberfläche oder Steuerkanal", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const h = harness({ grants: [LIVE_GRANT], shares: [SHARE] });
  assert.equal((await gate(h, restricted(), SHARING)).statusCode, 204);
  assert.equal(h.meshCalls.length, 1, "die Seite fragt MeshCentral");
  for (const p of ["/scripts/agent-desktop-0.0.2.js", "/styles/style.css", "/images/trash.png", "/favicon-303x303.png"]) {
    assert.equal((await gate(h, restricted(), p)).statusCode, 204, p);
  }
  assert.equal(h.meshCalls.length, 1, "Dateien ohne Rückfrage bei MeshCentral");
  for (const p of ["/", "/?login=x&gotonode=y", "/control.ashx", "/webrelay.ashx", "/login", "/sharing", `/sharing?c=${SHARE_C}x`,
    "/scripts/../control.ashx", "/meshagents", "/player"]) {
    const g = await gate(h, restricted(), p);
    assert.equal(g.statusCode, 403, p);
  }
  assert.equal(h.meshCalls.length, 1);
  const root = await gate(h, restricted(), "/");
  assert.match(root.body, /nur die Freigabe eines Geräts/);
});

test("on, beschränkt: fremde Freigabe (Hash eines anderen Kontos) öffnet nicht — die Abfrage nennt den eigenen Freigabe-Benutzer", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const h = harness({ grants: [LIVE_GRANT], shares: [SHARE] });
  await gate(h, restricted(), SHARING);
  const q = h.queries.find((x) => /share_cookie_sha256 = \$2/.test(x.sql));
  assert.deepEqual(q.params, [SHARE_MESH, SHARE_HASH]);
  assert.match(q.sql, /revoked_at IS NULL AND g\.expires_at > now\(\)/, "nur gültige Rechte");
});

test("on, beschränkt: Schranke zu ohne Recht, mit fremdem Recht, Knoten geteilt, Gruppen-/Verwaltungsrechte, MeshCentral weg", async (t) => {
  withRemote(t, "on");
  const cases = [
    { name: "kein Recht", opts: { grants: [], shares: [SHARE] }, want: /Starte die Sitzung/ },
    { name: "nur entzogen-unbestätigt", opts: { grants: [{ ...LIVE_GRANT, wanted: false }], shares: [SHARE] }, want: /Starte die Sitzung/ },
    { name: "Recht auf fremdem Gerät", opts: { grants: [LIVE_GRANT, { agent_id: 8, customers: [9], wanted: true }], shares: [SHARE] }, want: /außerhalb/ },
    { name: "Knoten auch bei Kunde B (Befund 2)", opts: { grants: [{ ...LIVE_GRANT, customers: [3, 9] }], shares: [SHARE] }, want: /außerhalb/ },
    { name: "Freigabe-Knoten auch bei Kunde B", opts: { grants: [LIVE_GRANT], shares: [{ ...SHARE, customers: [3, 9] }] }, want: /außerhalb/ },
    { name: "keine passende Freigabe", opts: { grants: [LIVE_GRANT], shares: [] }, want: /Starte die Sitzung/ },
    { name: "Gruppenrecht", opts: { grants: [LIVE_GRANT], shares: [SHARE], meshState: { exists: true, siteadmin: SHARE_RIGHTS, links: [NODE, "mesh//x"] } }, want: /Gerätegruppe/ },
    { name: "Site-Admin", opts: { grants: [LIVE_GRANT], shares: [SHARE], meshState: { exists: true, siteadmin: 0xFFFFFFFF, links: [NODE] } }, want: /Verwaltungsrechte/ },
    { name: "fremder Link in MeshCentral", opts: { grants: [LIVE_GRANT], shares: [SHARE], meshState: { exists: true, siteadmin: 0, links: [NODE, FOREIGN_NODE] } }, want: /außerhalb/ },
    { name: "MeshCentral nicht erreichbar", opts: { grants: [LIVE_GRANT], shares: [SHARE], meshError: new Error("MeshCentral ist nicht erreichbar.") }, want: /nicht erreichbar/ },
  ];
  for (const c of cases) {
    remoteScope.clearCache();
    const h = harness(c.opts);
    const g = await gate(h, restricted(), SHARING);
    assert.equal(g.statusCode, 403, c.name);
    assert.match(g.body, c.want, c.name);
    assert.equal(h.audits.length, 1, `${c.name}: Seitenaufruf protokolliert`);
    assert.equal(h.audits[0].result, "denied");
  }
});

test("on, beschränkt: ohne gültige Freigabe auch keine Dateien", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const h = harness({ grants: [], shares: [] });
  assert.equal((await gate(h, restricted(), "/scripts/x.js")).statusCode, 403);
  assert.equal(h.audits.length, 0, "Dateien werden nicht einzeln protokolliert");
});

// Review kke-fern2, Befund 2: der Download der Freigabeseite (devicefile.ashx?c=<Relay-Cookie>) liegt jetzt
// hinter SSO und Schranke. Durch nur mit eigener, gültiger Freigabe im Modus Dateien, Gerät im Kreis, und
// sauberem Zustand in MeshCentral; das Relay-Cookie selbst kennt doku nicht (verschlüsselt).
test("on, beschränkt: devicefile.ashx nur mit eigener gültiger Dateien-Freigabe im Kreis", async (t) => {
  withRemote(t, "on");
  const DL = "/devicefile.ashx?c=Ab12@$cd&f=C:/Users/x.txt";
  remoteScope.clearCache();
  let h = harness({ grants: [{ ...LIVE_GRANT }], filesShares: [{ customers: [3] }] });
  assert.equal((await gate(h, restricted(), DL)).statusCode, 204);
  assert.equal(h.meshCalls.length, 1, "Zustand bei MeshCentral geprüft");
  const q = h.queries.find((x) => /g\.mode = 'files'/.test(x.sql));
  assert.deepEqual(q.params, [SHARE_MESH]);
  assert.match(q.sql, /share_public_id IS NOT NULL/);
  assert.match(q.sql, /revoked_at IS NULL AND g\.expires_at > now\(\)/);
  for (const [name, opts, want] of [
    ["nur Bildschirm-Freigabe", { grants: [LIVE_GRANT], filesShares: [] }, /Starte die Sitzung/],
    ["Knoten auch bei Kunde B", { grants: [LIVE_GRANT], filesShares: [{ customers: [3, 9] }] }, /außerhalb/],
    ["kein gültiges Recht", { grants: [], filesShares: [{ customers: [3] }] }, /Starte die Sitzung/],
    ["fremder Link", { grants: [LIVE_GRANT], filesShares: [{ customers: [3] }], meshState: { exists: true, siteadmin: 0, links: [NODE, FOREIGN_NODE] } }, /außerhalb/],
  ]) {
    remoteScope.clearCache();
    h = harness(opts);
    const g = await gate(h, restricted(), DL);
    assert.equal(g.statusCode, 403, name);
    assert.match(g.body, want, name);
  }
  for (const p of ["/devicefile.ashx/x", "/devicefile.ashx;x?c=1"]) {
    remoteScope.clearCache();
    h = harness({ grants: [LIVE_GRANT], filesShares: [{ customers: [3] }] });
    assert.equal((await gate(h, restricted(), p)).statusCode, 403, p);
  }
  // Unbeschränkte wie bisher (Recht genügt), auch für den Download der Oberfläche.
  h = harness();
  assert.equal((await gate(h, SYSTEM, DL)).statusCode, 204);
  assert.equal(h.queries.length, 0);
});

test("on, beschränkt: parallele Seitenaufrufe teilen eine Abfrage bei MeshCentral (Befund 6), Fehler nicht gespeichert", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  let calls = 0;
  let release;
  const wait = new Promise((r) => { release = r; });
  const mesh = { async withSession(fn) { return fn({ async userState() { calls++; await wait; return { exists: true, siteadmin: SHARE_RIGHTS, links: [NODE] }; } }); } };
  const pool = { query: async (sql, params) => {
    if (/share_cookie_sha256 = \$2/.test(sql)) return { rows: [{ customers: [3] }] };
    if (/FROM rmm_remote_grants g\s+WHERE g.mesh_user = \$1 AND/.test(sql)) return { rows: [LIVE_GRANT] };
    if (/SELECT mesh_node_id, customer_id/.test(sql)) return { rows: [{ mesh_node_id: NODE_HEX, customer_id: 3 }] };
    return { rows: [] };
  } };
  const all = Promise.all([1, 2, 3, 4].map(() => remoteScope.shareGateRefusal({ pool, mesh, scope: restricted(), shareUser: SHARE_MESH, uri: SHARING })));
  setImmediate(release);
  assert.deepEqual(await all, [null, null, null, null]);
  assert.equal(calls, 1);
  remoteScope.clearCache();
  const bad = { async withSession() { throw new Error("weg"); } };
  assert.match(await remoteScope.shareGateRefusal({ pool, mesh: bad, scope: restricted(), shareUser: SHARE_MESH, uri: SHARING }), /nicht erreichbar/);
  assert.equal(await remoteScope.shareGateRefusal({ pool, mesh, scope: restricted(), shareUser: SHARE_MESH, uri: SHARING }), null, "nach dem Ausfall sofort wieder offen");
  assert.ok(remoteScope.CACHE_MS <= 30000);
});

test("on, beschränkt: settings weg (scopeFallback, Kreis leer) → Schranke zu, Sitzung 404", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ grants: [LIVE_GRANT], shares: [SHARE] });
  assert.equal((await gate(h, fallback(), SHARING)).statusCode, 403);
  const s = await session(h, fallback());
  assert.equal(s.statusCode, 404);
  assert.equal(h.opened.length, 0);
});

test("on, beschränkt, Gerät außerhalb: 404 wie der Riegel, kein Recht, keine Freigabe, kein MeshCentral", async (t) => {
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

test("on, beschränkt: ohne Recht Fernsteuerung bleibt die Schranke zu (Text: fehlendes Recht)", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  const h = harness({ grants: [LIVE_GRANT], shares: [SHARE], perms: ["rmm.view"] });
  const g = await gate(h, restricted(), SHARING);
  assert.equal(g.statusCode, 403);
  assert.match(g.body, /fehlt dir das Recht/);
  assert.equal(h.meshCalls.length, 0);
});

test("on, beschränkt: Nachprüfung scheitert → Sitzung abgelehnt mit Grund, Fehler im Verlauf", async (t) => {
  withRemote(t, "on");
  remoteScope.clearCache();
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ meshState: { exists: true, siteadmin: SHARE_RIGHTS, links: [NODE, "ugrp//g"] } });
  const s = await session(h, restricted());
  assert.equal(s.statusCode, 403);
  assert.match(s.body.error, /Gerätegruppe/);
  assert.equal(s.body.url, undefined);
  assert.ok(h.audits.some((a) => a.result === "error" && /Gerätegruppe/.test(a.detail)));
});

test("on, unbeschränkt, Superuser, Probebetrieb (log), Kreis aus: Verhalten unverändert, Login-Token wie bisher", async (t) => {
  withRemote(t, "on");
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  for (const [name, scope] of [["unbeschränkt", SYSTEM], ["log", logMode()], ["ohne Riegel", undefined]]) {
    remoteScope.clearCache();
    const h = harness({ grants: [] });
    assert.equal((await gate(h, scope)).statusCode, 204, name);
    assert.equal((await gate(h, scope, "/control.ashx")).statusCode, 204, name);
    const s = await session(h, scope);
    assert.equal(s.statusCode, 200, name);
    assert.equal(h.opened[0].verify, undefined, `${name}: openGrant ohne Nachprüfung`);
    assert.equal(h.opened[0].share, undefined, `${name}: keine Freigabe`);
    assert.match(s.body.url, /\?login=.*&gotonode=/, name);
    assert.equal(s.body.meshUser, TECH_MESH);
    assert.equal(h.meshCalls.length, 0, name);
  }
});

// ---- openGrant mit Freigabe ------------------------------------------------------------------------

function grantDb({ failUpdate = false } = {}) {
  const log = [];
  return {
    log,
    async query(sql, params) {
      log.push({ sql, params });
      if (/INSERT INTO rmm_mesh_users/.test(sql)) return { rows: [{ mesh_user: params[0] }] };
      if (/INSERT INTO rmm_remote_grants/.test(sql)) return { rows: [{ id: 41, expires_at: new Date(Date.now() + 3600000) }] };
      if (/SELECT g.id, g.mode/.test(sql)) return { rows: [{ id: 41, mode: "desktop", wanted: !log.some((q) => /revoke_reason = 'fehler'/.test(q.sql)) }] };
      if (failUpdate && /SET share_public_id/.test(sql)) throw new Error("db weg");
      return { rows: [] };
    },
  };
}

function stepMesh(steps, { failCreate = false } = {}) {
  return {
    async withSession(fn, opts = {}) {
      const as = opts.as || "emha";
      return fn({
        async ensureUser(u) { steps.push(`ensureUser:${u}@${as}`); return "exists"; },
        async setDeviceRights(u, n, r) { steps.push(`rights:${r ? r.toString(16) : "0"}@${as}`); },
        async nodeGroups() { return new Map([[NODE, "mesh//c"]]); },
        endDesktop() {},
        async createShare(a) { steps.push(`share:${a.mode}@${as}`); if (failCreate) throw new Error("Gerätefreigabe abgelehnt"); return { publicId: "PUB1", cookie: SHARE_C }; },
        async removeShare(n, p) { steps.push(`remove:${p}@${as}`); return "removed"; },
      });
    },
  };
}

test("openGrant share: Freigabe-Benutzer, Recht mit GUESTSHARING, Nachprüfung, dann Freigabe in seinem Kanal; gespeichert nur Hash", async () => {
  const steps = [];
  const db = grantDb();
  const r = await meshUsersLib.openGrant(db, stepMesh(steps), {
    identity: { uid: TECH["X-Authentik-Uid"], name: "Tech" }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t", share: true,
    verify: async () => { steps.push("verify"); },
  });
  const rights = mc.rightsForUser(SHARE_MESH, ["desktop"]).toString(16);
  assert.deepEqual(steps, [`ensureUser:${SHARE_MESH}@emha`, "verify", `rights:${rights}@emha`, "verify", `share:desktop@${SHARE_MESH}`]);
  assert.equal(r.meshUser, SHARE_MESH);
  assert.equal(r.shareCookie, SHARE_C);
  const upd = db.log.find((q) => /SET share_public_id/.test(q.sql));
  assert.deepEqual(upd.params, [41, "PUB1", SHARE_HASH]);
  assert.ok(!db.log.some((q) => (q.params || []).includes(SHARE_C)), "das `c` selbst steht nie in der Datenbank");
});

test("openGrant share: Freigabe scheitert → Recht zurück; Speichern scheitert → Freigabe gelöscht, dann Recht zurück", async () => {
  let steps = [];
  let db = grantDb();
  await assert.rejects(meshUsersLib.openGrant(db, stepMesh(steps, { failCreate: true }), {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t", share: true,
  }), /abgelehnt/);
  assert.ok(db.log.some((q) => /revoke_reason = 'fehler'/.test(q.sql)));
  assert.equal(steps.at(-1), "rights:0@emha");
  assert.ok(!steps.some((s) => s.startsWith("remove:")));

  steps = [];
  db = grantDb({ failUpdate: true });
  await assert.rejects(meshUsersLib.openGrant(db, stepMesh(steps), {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t", share: true,
  }), /db weg/);
  const iRemove = steps.indexOf(`remove:PUB1@${SHARE_MESH}`);
  assert.ok(iRemove > 0, "angelegte Freigabe gelöscht");
  assert.ok(iRemove < steps.lastIndexOf("rights:0@emha"), "vor dem Zurücksetzen des Links (removeDeviceShare braucht das Recht)");
});

test("openGrant ohne share: wie bisher Technikerbenutzer, kein Freigabe-Schritt; verify wirft → Recht zurück", async () => {
  const steps = [];
  const ok = await meshUsersLib.openGrant(grantDb(), stepMesh(steps), {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t",
  });
  assert.equal(ok.meshUser, TECH_MESH);
  assert.equal(ok.shareCookie, undefined);
  assert.deepEqual(steps, [`ensureUser:${TECH_MESH}@emha`, `rights:${mc.rightsFor(["desktop"]).toString(16)}@emha`]);
  const db = grantDb();
  await assert.rejects(meshUsersLib.openGrant(db, stepMesh([]), {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t", share: true,
    verify: async () => { throw new meshUsersLib.GrantError("Verwaltungsrechte", 403); },
  }), /Verwaltungsrechte/);
  assert.ok(db.log.some((q) => /revoke_reason = 'fehler'/.test(q.sql)));
});

// ---- Entzug: Freigabe zuerst löschen (trennt sofort), Fehlschlag → Agent trennt ----------------------

function revokeDb(rows, extra = {}) {
  const log = [];
  return {
    log,
    async query(sql, params) {
      log.push({ sql, params });
      if (/UPDATE rmm_remote_grants SET revoked_at/.test(sql)) return { rows };
      if (/count\(\*\)::int AS n FROM rmm_remote_grants WHERE id/.test(sql)) return { rows: [{ n: rows.length }] };
      for (const [re, res] of Object.entries(extra)) if (new RegExp(re).test(sql)) return typeof res === "function" ? res(sql, params) : res;
      return { rows: [] };
    },
  };
}
const SHARE_ROW = { id: 41, session_id: null, mesh_user: SHARE_MESH, node_id: NODE_HEX, agent_id: 7, share_public_id: "PUB1" };

test("revokeGrants: Freigabe im Kanal des Freigabe-Benutzers löschen, bevor der Link fällt", async () => {
  const steps = [];
  const r = await meshUsersLib.revokeGrants(revokeDb([SHARE_ROW]), stepMesh(steps), { filter: { grantIds: [41] }, reason: "entzogen" });
  assert.deepEqual(steps, [`remove:PUB1@${SHARE_MESH}`, "rights:0@emha"]);
  assert.deepEqual(r.errors, []);
});

test("revokeGrants: Freigabe lässt sich nicht löschen → Agent trennt (auch ohne endSessions), beim Ablauf nicht", async () => {
  for (const [filter, wantReset] of [[{ grantIds: [41] }, true], [{ expired: true }, false]]) {
    const resets = [];
    meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
    const mesh = { async withSession(fn) { return fn({
      async removeShare() { throw new Error("Access denied"); }, async setDeviceRights() {}, async nodeGroups() { return new Map([[NODE, "m"]]); }, endDesktop() {},
    }); } };
    const r = await meshUsersLib.revokeGrants(revokeDb([SHARE_ROW]), mesh, { filter, reason: "x" });
    assert.ok(r.errors.some((e) => /Access denied/.test(e)));
    assert.deepEqual(resets, wantReset ? [[7]] : [], JSON.stringify(filter));
    meshUsersLib.onSessionReset(null);
  }
});

// ---- Aufräumlauf: Kreis enger, Knoten geteilt, offene Sitzungen ----------------------------------------

function scopeDb({ grants = [], sessions = [] } = {}) {
  return revokeDb([SHARE_ROW], {
    "FROM rmm_remote_grants g\\s+JOIN rmm_mesh_users": { rows: grants },
    "FROM rmm_remote_sessions s\\s+JOIN rmm_agents": { rows: sessions },
  });
}
const okMesh = { async withSession(fn) { return fn({ async nodeGroups() { return new Map([[NODE, "m"], [FOREIGN_NODE, "m"]]); }, async setDeviceRights() {}, endDesktop() {}, async removeShare() { return "removed"; } }); } };

test("revokeOutsideScope: Knoten, der auch Kunde B gehört, ist außerhalb (Befund 2); Abfrage rechnet alle Agenten des Knotens", async (t) => {
  withRemote(t, "on");
  const db = scopeDb({ grants: [{ id: 41, mesh_user: SHARE_MESH, customers: [3, 9], username: "tech", authentik_uid: "u" }] });
  const r = await meshUsersLib.revokeOutsideScope(db, okMesh, async () => restricted());
  assert.equal(r.requested, 1);
  const q = db.log.find((x) => /JOIN rmm_mesh_users u ON u.mesh_user = g.mesh_user/.test(x.sql));
  assert.match(q.sql, /o\.mesh_node_id = g\.node_id/);
  const inside = scopeDb({ grants: [{ id: 41, mesh_user: SHARE_MESH, customers: [3], username: "tech", authentik_uid: "u" }] });
  assert.equal((await meshUsersLib.revokeOutsideScope(inside, okMesh, async () => restricted())).requested, 0);
  const unr = scopeDb({ grants: [{ id: 41, mesh_user: TECH_MESH, customers: [3, 9, null], username: "tech", authentik_uid: "u" }] });
  assert.equal((await meshUsersLib.revokeOutsideScope(unr, okMesh, async () => SYSTEM)).requested, 0, "Unbeschränkte unverändert");
});

test("revokeOutsideScope: bei on trennt der Entzug wegen Kreis offene Sitzungen, bei off wie bisher nicht", async (t) => {
  for (const [value, wantReset] of [["on", true], ["off", false]]) {
    withRemote(t, value);
    const resets = [];
    meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
    const db = scopeDb({ grants: [{ id: 41, mesh_user: TECH_MESH, customers: [9], username: "tech", authentik_uid: "u" }] });
    const r = await meshUsersLib.revokeOutsideScope(db, okMesh, async () => restricted());
    assert.equal(r.requested, 1, value);
    assert.equal(resets.length > 0, wantReset, `SCOPE_REMOTE=${value}`);
    assert.equal(db.log.some((q) => /FROM rmm_remote_sessions s/.test(q.sql)), wantReset, "Sitzungen nur bei on");
    meshUsersLib.onSessionReset(null);
  }
});

test("revokeOutsideScope (Befund 3): Sitzung überdauert ihr Recht → bei on trotzdem getrennt, je Sitzung nur einmal", async (t) => {
  withRemote(t, "on");
  const resets = [];
  meshUsersLib.onSessionReset(async (_db, ids, ctx) => { resets.push({ ids, reason: ctx.reason }); return ids.length; });
  const db = scopeDb({ sessions: [
    { id: 90, agent_id: 8, mesh_user: TECH_MESH, customers: [9], username: "tech", authentik_uid: "u" },
    { id: 91, agent_id: 7, mesh_user: TECH_MESH, customers: [3], username: "tech", authentik_uid: "u" },
  ] });
  const r = await meshUsersLib.revokeOutsideScope(db, okMesh, async () => restricted());
  assert.equal(r.requested, 0, "kein gültiges Recht mehr");
  assert.equal(r.reset, 1);
  assert.deepEqual(resets, [{ ids: [8], reason: "kundenkreis" }]);
  const mark = db.log.find((q) => /SET scope_reset_at = now\(\)/.test(q.sql));
  assert.deepEqual(mark.params, [[90]]);
  const sel = db.log.find((q) => /FROM rmm_remote_sessions s/.test(q.sql));
  assert.match(sel.sql, /scope_reset_at IS NULL/, "schon getrennte Sitzungen nie wieder");
  meshUsersLib.onSessionReset(null);
});

// ---- Minütlicher Freigabe-Lauf (Befunde 4 und 8) --------------------------------------------------------

test("watchShares: ohne Freigabe nur eine Zählabfrage; off → alle Freigaben entziehen und trennen; on → nur Freigaben prüfen", async (t) => {
  const counting = (n, extra = {}) => revokeDb([SHARE_ROW], { "count\\(\\*\\)::int AS n FROM rmm_remote_grants\\s+WHERE mesh_user LIKE": { rows: [{ n }] }, ...extra });
  withRemote(t, "on");
  let db = counting(0);
  assert.equal((await meshUsersLib.watchShares(db, okMesh, async () => restricted())).requested, 0);
  // Dritte Runde: dazu die Abfrage nach unbestätigt gelöschten Freigaben (Befund 5); nichts wird geändert.
  assert.equal(db.log.length, 2);
  assert.ok(!db.log.some((q) => /^\s*UPDATE/.test(q.sql)));

  withRemote(t, "off");
  const resets = [];
  meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
  db = counting(1);
  const off = await meshUsersLib.watchShares(db, okMesh, null);
  assert.equal(off.requested, 1);
  const upd = db.log.find((q) => /UPDATE rmm_remote_grants SET revoked_at/.test(q.sql));
  assert.match(upd.sql, /mesh_user LIKE 'user\/\/s-%'/, "nur Freigabe-Benutzer");
  assert.equal(upd.params.at(-1), "schalter-aus");
  assert.deepEqual(resets, [[7]], "Notbremse trennt");

  withRemote(t, "on");
  db = counting(1, { "FROM rmm_remote_grants g\\s+JOIN rmm_mesh_users": { rows: [{ id: 41, mesh_user: SHARE_MESH, customers: [9], username: "tech", authentik_uid: "u" }] } });
  const on = await meshUsersLib.watchShares(db, okMesh, async () => restricted());
  assert.equal(on.requested, 1);
  const sel = db.log.find((q) => /JOIN rmm_mesh_users u ON u.mesh_user = g.mesh_user/.test(q.sql));
  assert.match(sel.sql, /g\.mesh_user LIKE 'user\/\/s-%'/);
  meshUsersLib.onSessionReset(null);
});

// ---- Dritte Runde (Review kke-fern2, Befunde 4, 5, 6) ----------------------------------------------------

function withEnforce(t, value) {
  const prev = process.env.SCOPE_ENFORCE;
  if (value == null) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = value;
  t.after(() => { if (prev == null) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = prev; });
}

// Steuerkanal, der je Kanal (Dienstkonto „emha“ bzw. Freigabe-Benutzer) Schritte mitschreibt.
function chanMesh(steps, { removeFails = () => false, deleteFails = false } = {}) {
  return {
    async withSession(fn, opts = {}) {
      const as = opts.as || "emha";
      return fn({
        async removeShare(n, p) { steps.push(`remove:${p}@${as}`); if (removeFails(as, p)) throw new Error("Zeitüberschreitung"); return "removed"; },
        async setDeviceRights(u, n, r) { steps.push(`rights:${u}:${r ? "x" : "0"}@${as}`); },
        async nodeGroups() { return new Map([[NODE, "m"], [FOREIGN_NODE, "m"]]); },
        async deleteUser(u) { steps.push(`deleteUser:${u}@${as}`); if (deleteFails) throw new Error("MeshCentral antwortet nicht"); return "deleted"; },
        endDesktop() {},
      });
    },
  };
}

test("Befund 5: Freigabe lässt sich als Freigabe-Benutzer nicht löschen → Dienstkonto versucht es; Erfolg wird vermerkt", async () => {
  const steps = [];
  const db = revokeDb([SHARE_ROW]);
  const r = await meshUsersLib.revokeGrants(db, chanMesh(steps, { removeFails: (as) => as !== "emha" }), { filter: { grantIds: [41] }, reason: "x" });
  assert.deepEqual(steps.slice(0, 2), [`remove:PUB1@${SHARE_MESH}`, "remove:PUB1@emha"]);
  assert.deepEqual(r.errors, [], "gelöscht ist gelöscht");
  const ok = db.log.find((q) => /SET share_removed_at = now\(\)/.test(q.sql));
  assert.deepEqual(ok.params, [[41]]);
  assert.ok(!db.log.some((q) => /share_remove_failures = share_remove_failures \+ 1/.test(q.sql)));
});

test("Befund 5: beide Wege scheitern → Fehlversuch gezählt, Agent trennt; Minutenlauf wiederholt, bis es gelingt", async () => {
  const steps = [];
  const resets = [];
  meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
  const db = revokeDb([SHARE_ROW]);
  const r = await meshUsersLib.revokeGrants(db, chanMesh(steps, { removeFails: () => true }), { filter: { grantIds: [41] }, reason: "x" });
  assert.ok(r.errors.some((e) => /Zeitüberschreitung/.test(e)));
  const fail = db.log.find((q) => /share_remove_failures = share_remove_failures \+ 1/.test(q.sql));
  assert.deepEqual(fail.params, [[41]]);
  assert.deepEqual(resets, [[7]]);
  meshUsersLib.onSessionReset(null);

  // Minutenlauf: offene Löschung wird wiederholt; gelingt sie, ist sie vermerkt.
  const pending = { ...SHARE_ROW, share_remove_failures: 1 };
  const audits = [];
  const steps2 = [];
  const db2 = revokeDb([], { "share_removed_at IS NULL AND g\\.revoked_at IS NOT NULL": { rows: [pending] } });
  const out = await meshUsersLib.retryShareRemovals(db2, chanMesh(steps2, { removeFails: (as) => as !== "emha" }), { logAudit: async (_d, e) => audits.push(e) });
  assert.equal(out.removed, 1);
  assert.ok(steps2.includes("remove:PUB1@emha"));
  assert.deepEqual(db2.log.find((q) => /SET share_removed_at = now\(\)/.test(q.sql)).params, [[41]]);
  const sel = db2.log.find((q) => /share_removed_at IS NULL AND g\.revoked_at IS NOT NULL/.test(q.sql));
  assert.match(sel.sql, /g\.expires_at > now\(\)/, "nach dem Ende der Freigabe nutzlos, kein weiterer Versuch");
  assert.equal(audits.length, 0);
});

test("Befund 5: nach 5 Fehlversuchen einmal Eintrag im Verlauf (und Befund „nicht abgleichbar“), weiter versuchen", async () => {
  for (const [before, wantAudit] of [[3, 0], [4, 1], [5, 0]]) {
    const audits = [];
    const db = revokeDb([], { "share_removed_at IS NULL AND g\\.revoked_at IS NOT NULL": { rows: [{ ...SHARE_ROW, share_remove_failures: before }] } });
    const out = await meshUsersLib.retryShareRemovals(db, chanMesh([], { removeFails: () => true }), { logAudit: async (_d, e) => audits.push(e) });
    assert.equal(out.removed, 0);
    assert.equal(audits.length, wantAudit, `vorher ${before}`);
    if (wantAudit) {
      assert.equal(audits[0].action, "mesh-share-stuck");
      assert.match(audits[0].detail, /Gerätefreigabe/);
      assert.doesNotMatch(JSON.stringify(audits[0]), /PUB1/, "keine Kennung der Freigabe im Verlauf");
    }
  }
  assert.equal(meshUsersLib.SHARE_REMOVE_ALERT, 5);
  const fs = require("node:fs");
  const path = require("node:path");
  const attention = fs.readFileSync(path.join(__dirname, "central-customers.js"), "utf8");
  assert.match(attention, /share_remove_failures >= 5/);
  const list = fs.readFileSync(path.join(__dirname, "lib", "device-search-queries.js"), "utf8");
  assert.match(list, /share_remove_failures >= 5/);
});

test("Befund 5: neue Freigabe auf demselben Gerät löscht zuerst eine alte, unbestätigt gelöschte (Link gilt wieder)", async () => {
  const steps = [];
  const base = grantDb();
  const db = {
    log: base.log,
    async query(sql, params) {
      if (/share_removed_at IS NULL AND revoked_at IS NOT NULL AND mesh_user = \$1 AND node_id = \$2/.test(sql)) {
        base.log.push({ sql, params });
        return { rows: [{ id: 30, mesh_user: SHARE_MESH, node_id: NODE_HEX, agent_id: 7, share_public_id: "OLD" }] };
      }
      return base.query(sql, params);
    },
  };
  await meshUsersLib.openGrant(db, stepMesh(steps), {
    identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t", share: true,
  });
  const iOld = steps.indexOf(`remove:OLD@${SHARE_MESH}`);
  assert.ok(iOld > 0 && iOld < steps.indexOf(`share:desktop@${SHARE_MESH}`), steps.join(" "));
  assert.deepEqual(db.log.find((q) => /SET share_removed_at = now\(\)/.test(q.sql)).params, [[30]]);
});

function techDb(users, extra = {}) {
  return revokeDb([], { "FROM rmm_mesh_users\\s+WHERE deleted_at IS NULL AND mesh_user LIKE 'user//t-%'": { rows: users }, ...extra });
}

// Antwort von settings (stack-perms permissionsFor), frisch und vollständig: ausdrücklich beschränkt.
const FRESH_RESTRICTED = { source: "rollen", roles: [], permissions: new Set(), scope: { mode: "beschraenkt", customers: ["c-1"], locations: {} } };
const healthOk = () => ({ state: "ok" });
const dropOpts = (extra = {}) => ({ answerFor: async () => FRESH_RESTRICTED, health: healthOk, streak: new Map(), ...extra });

test("Befund 4: bei SCOPE_ENFORCE=on verliert ein beschränktes Konto seinen Technikerbenutzer — erst im zweiten Lauf in Folge", async (t) => {
  withEnforce(t, "on");
  withRemote(t, "off");
  const users = [
    { mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1", display_name: "Eng" },
    { mesh_user: "user//t-aaaaaaaaaaaa", username: "frei", authentik_uid: "u2" },
    { mesh_user: "user//t-bbbbbbbbbbbb", username: "probe", authentik_uid: "u3" },
    { mesh_user: "user//t-cccccccccccc", username: "unklar", authentik_uid: "u4" },
    { mesh_user: "user//t-dddddddddddd", username: "", authentik_uid: "u5" },
  ];
  const scopes = { eng: restricted(), frei: SYSTEM, probe: logMode() };
  const scopeFor = async (name) => { if (name === "unklar") throw new Error("settings weg"); return scopes[name]; };
  const opts = dropOpts();
  // Erster Lauf (auch der erste nach dem Start von doku): nichts löschen, nichts trennen.
  let steps = [];
  let db = techDb(users);
  let r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps), scopeFor, opts);
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(steps, []);
  assert.ok(!db.log.some((q) => /^\s*UPDATE/.test(q.sql)));
  // Zweiter Lauf in Folge mit derselben Auskunft: löschen.
  steps = [];
  const audits = [];
  db = techDb(users);
  r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps), scopeFor, { ...opts, logAudit: async (_d, e) => audits.push(e) });
  assert.deepEqual(r.deleted, [TECH_MESH]);
  assert.ok(r.errors.some((e) => /settings weg/.test(e)), "nicht ermittelbar → diesmal nichts, Fehler gemeldet");
  assert.deepEqual(steps.filter((s) => s.startsWith("deleteUser")), [`deleteUser:${TECH_MESH}@emha`]);
  const rev = db.log.find((q) => /UPDATE rmm_remote_grants SET revoked_at/.test(q.sql));
  assert.deepEqual(rev.params, [TECH_MESH, "Aufräumlauf", "kundenkreis-beschraenkt"]);
  const mark = db.log.find((q) => /SET scope_drop_at = now\(\)/.test(q.sql));
  assert.ok(db.log.indexOf(mark) < db.log.findIndex((q) => /UPDATE rmm_mesh_users SET deleted_at/.test(q.sql)), "Marke vor dem Löschen: Trennen nie doppelt");
  const del = db.log.find((q) => /UPDATE rmm_mesh_users SET deleted_at/.test(q.sql));
  assert.equal(del.params[2], "kundenkreis-beschraenkt");
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /Kundenbeschränkung/);
  const sel = db.log.find((q) => /FROM rmm_mesh_users/.test(q.sql));
  assert.match(sel.sql, /mesh_user LIKE 'user\/\/t-%'/, "nur Technikerbenutzer; Freigabe-Benutzer regelt watchShares");
});

// Review kke-fern3, Befund 3: Benutzerliste kommt, die Rechte-Auskunft nicht (Rückfall „beschränkt, leer“),
// veralteter Zwischenspeicher, gestörte Auskunft → nie löschen, nie trennen; die Folge beginnt neu.
test("Befund 3 (Review 3): nur eine vollständige, frische Auskunft „beschränkt“ zählt — Rückfall, Zwischenspeicher, Störung nie", async (t) => {
  withEnforce(t, "on");
  const users = [{ mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1" }];
  const locked = { source: "gesperrt", roles: [], permissions: new Set(), scope: { mode: "beschraenkt", customers: [], locations: {} }, scopeFallback: "gesperrt", reason: "nicht-erreichbar" };
  const cases = [
    ["Rückfall gesperrt (Liste ohne Rechte)", { answerFor: async () => locked }],
    ["Kreis fehlt", { answerFor: async () => ({ ...FRESH_RESTRICTED, scopeFallback: "fehlt" }) }],
    ["Zwischenspeicher nach Fehler", { answerFor: async () => ({ ...FRESH_RESTRICTED, cachedAt: Date.now() - 120000 }) }],
    ["Auskunft gestört", { health: () => ({ state: "gestoert" }) }],
    ["kein Dienstschlüssel", { answerFor: async () => ({ ...FRESH_RESTRICTED, source: "standard", scopeFallback: "kein-secret" }) }],
  ];
  for (const [name, extra] of cases) {
    const opts = dropOpts(extra);
    for (let i = 0; i < 3; i++) {
      const steps = [];
      const db = techDb(users);
      const r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps), async () => restricted([]), opts);
      assert.deepEqual(r.deleted, [], name);
      assert.deepEqual(steps, [], `${name}: kein MeshCentral-Aufruf`);
      assert.ok(!db.log.some((q) => /^\s*UPDATE/.test(q.sql)), `${name}: nichts geschrieben`);
    }
  }
  // Ein Lauf mit Störung dazwischen setzt die Folge zurück.
  const streak = new Map();
  let answer = FRESH_RESTRICTED;
  const opts = dropOpts({ streak, answerFor: async () => answer });
  const steps = [];
  await meshUsersLib.dropRestrictedTechUsers(techDb(users), chanMesh(steps), async () => restricted(), opts);
  answer = locked;
  await meshUsersLib.dropRestrictedTechUsers(techDb(users), chanMesh(steps), async () => restricted(), opts);
  answer = FRESH_RESTRICTED;
  await meshUsersLib.dropRestrictedTechUsers(techDb(users), chanMesh(steps), async () => restricted(), opts);
  assert.deepEqual(steps, [], "Folge unterbrochen → noch nicht");
  // Echte Bibliothek: ohne Dienstschlüssel liefert stack-perms den Rückfall — die Vorgabe löscht nichts.
  const r = await meshUsersLib.dropRestrictedTechUsers(techDb(users), chanMesh(steps), async () => restricted(), { streak: new Map([[TECH_MESH, 5]]) });
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(steps, []);
});

// Review kke-fern3, Befund 2: bestätigt MeshCentral deleteuser nicht, darf der Minutenlauf nicht jede Minute
// REMOTE_RESET schicken. Einmal trennen (Marke scope_drop_at), danach nur das Löschen wiederholen, nach 5
// Fehlversuchen Verlauf („nicht abgleichbar“), dann Ruhe (stündlich still weiter).
test("Befund 2 (Review 3): Löschen scheitert → genau ein Trennen, Wiederholung ohne Trennen, nach 5 Fehlversuchen Verlauf und Ruhe", async (t) => {
  withEnforce(t, "on");
  const resets = [];
  meshUsersLib.onSessionReset(async (_db, ids, ctx) => { resets.push({ ids, reason: ctx.reason }); return ids.length; });
  const base = { mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1" };
  const opts = dropOpts({ streak: new Map([[TECH_MESH, 1]]) });
  const sessions = { "SELECT DISTINCT agent_id FROM rmm_remote_sessions": { rows: [{ agent_id: 7 }, { agent_id: 8 }] } };
  // Erster Versuch: Rechte weg, Geräte einmal getrennt, Löschen scheitert, Fehlversuch 1.
  // Vierte Runde: je Gerät ein eigener Auftrag (rmm_mesh_user_resets), damit jeder einzeln bestätigt wird.
  // Der Auftrag steht nach dem INSERT offen (einmal; danach gilt er als angefordert).
  let inserted = false;
  const pending = {
    "INSERT INTO rmm_mesh_user_resets": () => { inserted = true; return { rows: [] }; },
    "FROM rmm_mesh_user_resets r": () => { if (!inserted) return { rows: [] }; inserted = false; return { rows: [{ mesh_user: TECH_MESH, agent_id: 7, attempts: 0 }, { mesh_user: TECH_MESH, agent_id: 8, attempts: 0 }] }; },
  };
  let db = techDb([base], { ...sessions, ...pending });
  let r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh([], { deleteFails: true }), async () => restricted(), opts);
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(resets, [{ ids: [7], reason: "kundenkreis-beschraenkt" }, { ids: [8], reason: "kundenkreis-beschraenkt" }]);
  const ins = db.log.find((q) => /INSERT INTO rmm_mesh_user_resets/.test(q.sql));
  assert.deepEqual(ins.params, [TECH_MESH, [7, 8]]);
  assert.ok(db.log.some((q) => /SET scope_drop_at = now\(\)/.test(q.sql)));
  assert.ok(db.log.some((q) => /scope_drop_failures = scope_drop_failures \+ 1/.test(q.sql)));
  // Folgeversuche (Marke gesetzt): nur deleteUser, kein Trennen, keine Sitzungsabfrage.
  const audits = [];
  for (let failures = 1; failures <= 4; failures++) {
    const steps = [];
    db = techDb([{ ...base, scope_drop_at: new Date(Date.now() - 60000), scope_drop_failures: failures }], sessions);
    r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps, { deleteFails: true }), async () => restricted(), { ...opts, logAudit: async (_d, e) => audits.push(e) });
    assert.deepEqual(steps.filter((s) => s.startsWith("deleteUser")), [`deleteUser:${TECH_MESH}@emha`], `Versuch ${failures + 1}`);
    assert.ok(!db.log.some((q) => /FROM rmm_remote_sessions/.test(q.sql)), "keine Geräte zum Trennen gesucht");
  }
  assert.equal(resets.length, 2, "fremde Sitzungen nie mehrfach getrennt (je Gerät einmal)");
  assert.equal(audits.length, 1, "Verlauf genau beim 5. Fehlversuch");
  assert.equal(audits[0].action, "mesh-user-stuck");
  assert.match(audits[0].detail, /nicht abgleichbar/);
  // Ruhe: nach 5 Fehlversuchen kein Versuch binnen einer Stunde, danach still einmal je Stunde.
  let steps = [];
  db = techDb([{ ...base, scope_drop_at: new Date(Date.now() - 10 * 60000), scope_drop_failures: 5 }]);
  await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps, { deleteFails: true }), async () => restricted(), { ...opts, logAudit: async (_d, e) => audits.push(e) });
  assert.deepEqual(steps, []);
  steps = [];
  db = techDb([{ ...base, scope_drop_at: new Date(Date.now() - 61 * 60000), scope_drop_failures: 7 }]);
  await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps, { deleteFails: true }), async () => restricted(), { ...opts, logAudit: async (_d, e) => audits.push(e) });
  assert.deepEqual(steps, [`deleteUser:${TECH_MESH}@emha`]);
  assert.equal(audits.length, 1, "keine weitere Meldung");
  assert.equal(resets.length, 2);
  meshUsersLib.onSessionReset(null);
  // Und die Sperre in resetSessions kennt den Anlass (eine Stunde, auch erfolgreiche Befehle).
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "rmm", "remote-routes.js"), "utf8");
  assert.match(src, /reason === "kundenkreis-beschraenkt"/);
  // Wieder unbeschränkt benutzt → Marke und Zähler zurück (rememberUser).
  const g = grantDb();
  await meshUsersLib.openGrant(g, stepMesh([]), { identity: { uid: TECH["X-Authentik-Uid"] }, agent: AGENT, mode: "desktop", sessionId: 5, actor: "t" });
  assert.match(g.log.find((q) => /INSERT INTO rmm_mesh_users/.test(q.sql)).sql, /scope_drop_at = NULL, scope_drop_failures = 0/);
});

// Nachprüfung Review 3, Befund 5: das EINE Trennen kann scheitern (alter Agent, Befehl abgelehnt, Abbruch).
// Je (Benutzer, Gerät) ein Auftrag in rmm_mesh_user_resets: angefordert erst, wenn ein REMOTE_RESET-Befehl
// existiert; bestätigt, wenn er „success“/„warning“ meldet. Sonst höchstens 3 Befehle, frühestens stündlich,
// dann Verlauf „Sitzung nicht trennbar“ und Ruhe.
function resetWorld() {
  const state = { resets: new Map(), commands: [], clock: Date.UTC(2026, 11, 8, 12, 0, 0) };
  const key = (u, a) => `${u}|${a}`;
  const db = {
    async query(sql, params = []) {
      if (/FROM rmm_mesh_user_resets r/.test(sql)) {
        const rows = [...state.resets.values()].filter((r) => !r.confirmed_at && !r.gave_up_at && (!params[0] || r.mesh_user === params[0]))
          .map((r) => ({ ...r, status: (state.commands.find((c) => c.id === r.command_id) || {}).status || null, hostname: `PC-${r.agent_id}`, customer_id: 3 }));
        return { rows };
      }
      if (/INSERT INTO rmm_mesh_user_resets/.test(sql)) {
        for (const a of params[1]) if (!state.resets.has(key(params[0], a))) state.resets.set(key(params[0], a), { mesh_user: params[0], agent_id: a, attempts: 0, last_at: null, command_id: null, created_at: new Date(state.clock) });
        return { rows: [] };
      }
      if (/SET confirmed_at/.test(sql)) { state.resets.get(key(params[0], params[1])).confirmed_at = new Date(state.clock); return { rows: [] }; }
      if (/SET gave_up_at/.test(sql)) { state.resets.get(key(params[0], params[1])).gave_up_at = new Date(state.clock); return { rows: [] }; }
      if (/SET attempts = attempts \+ 1/.test(sql)) {
        const r = state.resets.get(key(params[0], params[1]));
        r.attempts++; r.last_at = params[2]; r.command_id = params[3];
        return { rows: [] };
      }
      if (/SELECT id FROM rmm_commands/.test(sql)) {
        // Dritter Parameter (Benutzer): nur Befehle, die nicht älter sind als der Auftrag selbst.
        const since = params[2] ? state.resets.get(key(params[2], params[0])).created_at.getTime() : 0;
        const c = state.commands.filter((x) => x.agent_id === params[0] && x.created_at > params[1].getTime() && x.created_at >= since).at(-1);
        return { rows: c ? [{ id: c.id }] : [] };
      }
      return { rows: [] };
    },
  };
  return { state, db };
}

test("Befund 5 (Nachprüfung): Trennen erst bestätigt bei Erfolg des Befehls; dauerhaft scheiternd über 48 h → höchstens 3 Befehle je Gerät", async (t) => {
  withEnforce(t, "on");
  for (const mode of ["failed", "refused"]) {
    const { state, db } = resetWorld();
    const calls = [];
    // „failed“: Befehl entsteht, der Agent meldet Fehler. „refused“: zu alter Agent, kein Befehl.
    meshUsersLib.onSessionReset(async (_db, ids) => {
      calls.push(ids[0]);
      if (mode === "refused") return 0;
      state.commands.push({ id: state.commands.length + 1, agent_id: ids[0], status: "failed", created_at: state.clock });
      return 1;
    });
    await db.query("INSERT INTO rmm_mesh_user_resets", [TECH_MESH, [7, 8]]);
    const audits = [];
    for (let min = 0; min <= 48 * 60; min++) {
      await meshUsersLib.retryTechResets(db, { now: state.clock, logAudit: async (_d, e) => audits.push(e) });
      state.clock += 60000;
    }
    for (const a of [7, 8]) assert.ok(calls.filter((x) => x === a).length <= 3, `${mode}: Gerät ${a} höchstens 3-mal getrennt`);
    assert.equal(calls.length, 6, mode);
    assert.equal(state.commands.length, mode === "failed" ? 6 : 0);
    assert.equal(audits.length, 2, `${mode}: je Gerät einmal „Sitzung nicht trennbar“`);
    assert.equal(audits[0].action, "mesh-reset-stuck");
    assert.match(audits[0].detail, /Sitzung nicht trennbar/);
    assert.match(audits[0].detail, /PC-7/);
    assert.match(audits[0].detail, /nicht abgleichbar/);
    // Abstand: zweiter Versuch frühestens nach einer Stunde.
    meshUsersLib.onSessionReset(null);
  }
});

test("Befund 5 (Nachprüfung): Erfolg bestätigt (keine Wiederholung); laufender Befehl wartet; Abbruch vor dem Befehl zählt nicht", async (t) => {
  withEnforce(t, "on");
  const { state, db } = resetWorld();
  let fail = true;
  const calls = [];
  meshUsersLib.onSessionReset(async (_db, ids) => {
    calls.push(ids[0]);
    if (fail) throw new Error("Datenbank weg"); // Abbruch zwischen Marke und Befehl
    state.commands.push({ id: state.commands.length + 1, agent_id: ids[0], status: "queued", created_at: state.clock });
    return 1;
  });
  await db.query("INSERT INTO rmm_mesh_user_resets", [TECH_MESH, [7]]);
  const r1 = await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.ok(r1.errors.some((e) => /Datenbank weg/.test(e)));
  assert.equal(state.resets.get(`${TECH_MESH}|7`).attempts, 0, "nicht als angefordert gezählt");
  fail = false;
  state.clock += 60000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.equal(state.resets.get(`${TECH_MESH}|7`).attempts, 1, "im nächsten Lauf nachgeholt");
  // Befehl läuft noch: warten, auch nach über einer Stunde kein zweiter.
  state.clock += 2 * 3600000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.equal(calls.length, 2);
  state.commands[0].status = "success";
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.ok(state.resets.get(`${TECH_MESH}|7`).confirmed_at, "bestätigt");
  state.clock += 5 * 3600000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.equal(calls.length, 2, "nach Bestätigung nie wieder");
  meshUsersLib.onSessionReset(null);
});

test("Befund 5 (Nachprüfung): ein älterer Befehl desselben Geräts bestätigt einen neuen Auftrag nicht", async (t) => {
  withEnforce(t, "on");
  const { state, db } = resetWorld();
  // 50 Minuten vorher wurde das Gerät aus demselben Anlass für ein anderes Konto getrennt (Erfolg). Die Sitzung
  // dieses Kontos begann danach; die Sperre gegen Wiederholung legt binnen einer Stunde keinen zweiten Befehl an.
  state.commands.push({ id: 1, agent_id: 7, status: "success", created_at: state.clock - 50 * 60000 });
  const calls = [];
  meshUsersLib.onSessionReset(async (_db, ids) => {
    calls.push(ids[0]);
    if (state.clock - state.commands.at(-1).created_at < 3600000) return 0;
    state.commands.push({ id: state.commands.length + 1, agent_id: ids[0], status: "success", created_at: state.clock });
    return 1;
  });
  await db.query("INSERT INTO rmm_mesh_user_resets", [TECH_MESH, [7]]);
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  state.clock += 60000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  const row = state.resets.get(`${TECH_MESH}|7`);
  assert.equal(row.confirmed_at, undefined, "der alte Befehl zählt nicht als Bestätigung");
  assert.equal(row.command_id, null);
  // Nach Ablauf der Stunde entsteht ein eigener Befehl; erst dessen Erfolg bestätigt.
  state.clock += 61 * 60000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.equal(state.commands.length, 2, "eigener Befehl nach der Sperrfrist");
  state.clock += 60000;
  await meshUsersLib.retryTechResets(db, { now: state.clock });
  assert.ok(row.confirmed_at, "bestätigt durch den eigenen Befehl");
  assert.equal(row.command_id, 2);
  meshUsersLib.onSessionReset(null);
});

// Review kke-fern3, Befund 4: Oberfläche (Gruppe admins) und Hintergrund (Superuser laut Verzeichnis)
// können ein Konto verschieden einordnen. Die Entscheidung der Schranke gewinnt: hat sie dem Konto in den
// letzten 10 Minuten eine unbeschränkte Sitzung erlaubt, wird nie gelöscht; hat sie es zuletzt (≤ 24 h) als
// beschränkt behandelt, gilt es auch im Hintergrund als beschränkt, selbst als Superuser.
test("Befund 4 (Review 3): die Entscheidung der Schranke gewinnt in beide Richtungen", async (t) => {
  withEnforce(t, "on");
  const recent = new Date(Date.now() - 2 * 60000);
  const old = new Date(Date.now() - 30 * 60000);
  const cases = [
    ["Schranke erlaubte eben unbeschränkt", { gate_verdict: "unbeschraenkt", gate_verdict_at: recent }, restricted(), false],
    ["unbeschränkt, aber lange her", { gate_verdict: "unbeschraenkt", gate_verdict_at: old }, restricted(), true],
    ["Superuser, Schranke sagte beschränkt", { gate_verdict: "beschraenkt", gate_verdict_at: recent }, SYSTEM, true],
    ["Superuser, Schranke sagte vor 2 Tagen beschränkt", { gate_verdict: "beschraenkt", gate_verdict_at: new Date(Date.now() - 48 * 3600000) }, SYSTEM, false],
    ["Superuser ohne Schranken-Entscheidung", {}, SYSTEM, false],
  ];
  for (const [name, row, sc, wantDelete] of cases) {
    const steps = [];
    const r = await meshUsersLib.dropRestrictedTechUsers(techDb([{ mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1", ...row }]), chanMesh(steps),
      async () => sc, dropOpts({ streak: new Map([[TECH_MESH, 1]]) }));
    assert.equal(r.deleted.length === 1, wantDelete, name);
  }
});

test("Befund 4 (Review 3): die Schranke merkt sich ihre Entscheidung je Konto (nur bei SCOPE_ENFORCE=on, gedrosselt)", async (t) => {
  withEnforce(t, "on");
  withRemote(t, "on");
  remoteScope.clearCache();
  remoteScope.clearVerdicts();
  let h = harness();
  assert.equal((await gate(h, SYSTEM, "/")).statusCode, 204);
  await new Promise((r) => setImmediate(r));
  const w = h.queries.filter((q) => /SET gate_verdict = \$2/.test(q.sql));
  assert.equal(w.length, 1);
  assert.deepEqual(w[0].params, [TECH_MESH, "unbeschraenkt"]);
  await gate(h, SYSTEM, "/scripts/x.js");
  await new Promise((r) => setImmediate(r));
  assert.equal(h.queries.filter((q) => /SET gate_verdict = \$2/.test(q.sql)).length, 1, "gleiche Entscheidung: nicht jede Anfrage schreiben");
  await gate(h, restricted(), "/");
  await new Promise((r) => setImmediate(r));
  const w2 = h.queries.filter((q) => /SET gate_verdict = \$2/.test(q.sql));
  assert.equal(w2.length, 2);
  assert.deepEqual(w2[1].params, [TECH_MESH, "beschraenkt"]);
  withEnforce(t, "log");
  remoteScope.clearVerdicts();
  h = harness();
  await gate(h, SYSTEM, "/");
  await new Promise((r) => setImmediate(r));
  assert.equal(h.queries.length, 0, "bei log/off nichts");
});

test("Befund 4: bei SCOPE_ENFORCE=log/off nichts — keine Abfrage, kein Löschen", async (t) => {
  for (const v of ["log", "off", null]) {
    withEnforce(t, v);
    const db = techDb([{ mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1" }]);
    const steps = [];
    const r = await meshUsersLib.dropRestrictedTechUsers(db, chanMesh(steps), async () => restricted(), dropOpts({ streak: new Map([[TECH_MESH, 1]]) }));
    assert.deepEqual(r.deleted, [], String(v));
    assert.equal(db.log.length, 0, String(v));
  }
});

test("Befund 4: der Minutenlauf räumt Technikerbenutzer bei on auch mit SCOPE_REMOTE=off ab", async (t) => {
  withEnforce(t, "on");
  withRemote(t, "off");
  const steps = [];
  const mk = () => revokeDb([], {
    "count\\(\\*\\)::int AS n FROM rmm_remote_grants\\s+WHERE mesh_user LIKE": { rows: [{ n: 0 }] },
    "FROM rmm_mesh_users\\s+WHERE deleted_at IS NULL AND mesh_user LIKE 'user//t-%'": { rows: [{ mesh_user: TECH_MESH, username: "eng", authentik_uid: "u1" }] },
  });
  const drop = dropOpts();
  assert.deepEqual((await meshUsersLib.watchShares(mk(), chanMesh(steps), async () => restricted(), { drop })).dropped, []);
  const r = await meshUsersLib.watchShares(mk(), chanMesh(steps), async () => restricted(), { drop });
  assert.deepEqual(r.dropped, [TECH_MESH]);
  assert.ok(steps.includes(`deleteUser:${TECH_MESH}@emha`));
});

test("Befund 6: Kreis länger als 5 Minuten nicht prüfbar → Freigaben beschränkter Konten entzogen und getrennt, Verlauf", async (t) => {
  withRemote(t, "on");
  const live = () => revokeDb([SHARE_ROW], { "count\\(\\*\\)::int AS n FROM rmm_remote_grants\\s+WHERE mesh_user LIKE": { rows: [{ n: 1 }] } });
  const now = Date.now();
  // Kurz nicht erreichbar: nichts entziehen (die Schranke ist ohnehin zu), Fehler melden.
  let db = live();
  let audits = [];
  let r = await meshUsersLib.watchShares(db, okMesh, null, { scopeError: new Error("settings weg"), scopeOkAt: now - 4 * 60000, now, logAudit: async (_d, e) => audits.push(e) });
  assert.equal(r.requested, 0);
  assert.ok(!db.log.some((q) => /SET revoked_at/.test(q.sql)));
  assert.ok(r.errors.some((e) => /nicht prüfbar/.test(e)));
  assert.equal(audits.length, 0);
  // Länger: alle Freigaben (nur s-Benutzer) entziehen, trennen, Eintrag „Kundenkreis nicht prüfbar“.
  const resets = [];
  meshUsersLib.onSessionReset(async (_db, ids) => { resets.push(ids); return ids.length; });
  db = live();
  audits = [];
  r = await meshUsersLib.watchShares(db, okMesh, null, { scopeError: new Error("settings weg"), scopeOkAt: now - 6 * 60000, now, logAudit: async (_d, e) => audits.push(e) });
  assert.equal(r.requested, 1);
  const upd = db.log.find((q) => /UPDATE rmm_remote_grants SET revoked_at/.test(q.sql));
  assert.match(upd.sql, /mesh_user LIKE 'user\/\/s-%'/);
  assert.equal(upd.params.at(-1), "kreis-unpruefbar");
  assert.deepEqual(resets, [[7]]);
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /Kundenkreis nicht prüfbar/);
  meshUsersLib.onSessionReset(null);
  assert.equal(meshUsersLib.UNCHECKABLE_MS, 5 * 60000);
});

test("Befund 6: der Minutenlauf in engines.js merkt sich den letzten geprüften Kreis und reicht den Fehler weiter", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "rmm", "engines.js"), "utf8");
  const run = src.slice(src.indexOf("function runShareWatch"), src.indexOf("setInterval(runShareWatch"));
  assert.match(run, /scopeOkAt = Date\.now\(\)/);
  assert.match(run, /catch \(err\) \{\s*scopeError = err;/);
  assert.match(run, /watchShares\(pool, meshClient, scopeFor, \{ scopeError, scopeOkAt, logAudit \}\)/);
  assert.match(run, /scopeEnforce\(\) === "on"/, "Kreis auch bei SCOPE_REMOTE=off rechnen, wenn SCOPE_ENFORCE=on (Befund 4)");
});

test("kick: Kundenzusammenführung stößt den Freigabe-Lauf sofort an", async () => {
  let ran = 0;
  remoteScope.onKick(async () => { ran++; });
  remoteScope.kick();
  await new Promise((r) => setImmediate(r));
  assert.equal(ran, 1);
  remoteScope.onKick(null);
  remoteScope.kick();
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "routes", "customers.js"), "utf8");
  assert.match(src, /COMMIT"\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*require\("\.\.\/lib\/remote-scope"\)\.kick\(\);/, "nach dem COMMIT der Zusammenführung");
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
