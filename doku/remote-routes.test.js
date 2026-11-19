// Fernsteuerung (remote-routes.js): Login-Token für MeshCentral, Schranke /api/remote/gate vor der
// MeshCentral-Oberfläche, Sitzungsstart mit Recht, Richtlinie und Protokoll (Paket remote-sicher).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const KEY_HEX = crypto.randomBytes(80).toString("hex");
process.env.REMOTE_HOST = "remote.example.test";
process.env.REMOTE_LOGIN_KEY = KEY_HEX;
// URL-kodiert wie in .env (remote-setup.sh), echte IDs enthalten $ und @.
process.env.REMOTE_MESH_UNATTENDED = "mesh%24u%40x";
process.env.REMOTE_MESH_CONSENT = "mesh-c";

const policyStore = require("./rmm/policy-store");
const remote = require("./rmm/remote-routes");

// Nachbau von MeshCentral 1.2.5 meshcentral.js decodeCookieAESGCM + Einmal-Tabelle aus decodeCookie
// (nur die Teile, die für ?login= gelten; Aufruf dort mit timeout 60).
function meshDecode(cookie, key, timeout, onceTable) {
  try {
    const buf = Buffer.from(cookie.replace(/@/g, "+").replace(/\$/g, "/"), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", key.subarray(0, 32), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const o = JSON.parse(d.update(buf.subarray(28), "binary", "utf8") + d.final("utf8"));
    if (typeof o.time !== "number") return null;
    o.time *= 1000;
    o.dtime = Date.now() - o.time;
    if (o.expire == null || typeof o.expire !== "number") {
      if (o.dtime > timeout * 60000 || o.dtime < -30000) return null;
    } else if (o.expire !== 0 && (o.dtime > o.expire * 60000 || o.dtime < -30000)) return null;
    if (typeof o.once === "string" && o.once.length > 0) {
      if (onceTable.has(o.once)) return null;
      onceTable.add(o.once);
    }
    return o;
  } catch {
    return null;
  }
}
const KEY = Buffer.from(KEY_HEX, "hex");

const TECH_MESH = "user//t-0123456789ab";

test("Login-Token: MeshCentral-Format, 5 Minuten, einmalig, Technikerkonto", () => {
  const token = remote.loginToken(TECH_MESH);
  assert.match(token, /^[A-Za-z0-9@$=]+$/, "Base64 mit @ und $ statt + und /");
  const o = meshDecode(token, KEY, 60, new Set());
  assert.equal(o.u, TECH_MESH);
  assert.equal(o.a, 3);
  assert.ok(Math.abs(o.time / 1000 - Date.now() / 1000) < 5, "aktuelle Zeit");
  assert.equal(o.expire, remote.TOKEN_MINUTES);
  assert.ok(remote.TOKEN_MINUTES <= 5);
  assert.match(o.once, /^[0-9a-f]{24}$/);
  assert.notEqual(meshDecode(remote.loginToken(TECH_MESH), KEY, 60, new Set()).once, o.once, "jedes Token hat eine eigene Einmal-Kennung");
});

test("Login-Token: nie für das Dienstkonto oder ohne Benutzer", () => {
  assert.throws(() => remote.loginToken(), /Technikerkonten/);
  assert.throws(() => remote.loginToken("user//emha"), /Technikerkonten/);
  assert.throws(() => remote.loginToken("user//t-zz"), /Technikerkonten/);
});

test("Login-Token: zweites Einlösen und abgelaufenes Token werden abgelehnt", (t) => {
  const once = new Set();
  const token = remote.loginToken(TECH_MESH);
  assert.ok(meshDecode(token, KEY, 60, once));
  assert.equal(meshDecode(token, KEY, 60, once), null, "zweiter Aufruf derselben Adresse");

  const real = Date.now();
  t.mock.method(Date, "now", () => real - (remote.TOKEN_MINUTES + 1) * 60000);
  const old = remote.loginToken(TECH_MESH);
  t.mock.restoreAll();
  assert.equal(meshDecode(old, KEY, 60, new Set()), null, "älter als TOKEN_MINUTES, obwohl MeshCentral sonst 60 min erlaubt");
});

test("Richtlinie → Gerätegruppe: nur 'ohne Rückfrage' landet in der Gruppe ohne Zustimmung", () => {
  assert.equal(remote.groupFor("unattended"), "unattended");
  assert.equal(remote.groupFor("user-consent"), "consent");
  assert.equal(remote.groupFor("user-consent-if-logged-in"), "consent");
  assert.equal(remote.configured(), true);
});

test("Server mit der Vorgabe: ohne Rückfrage; ausdrücklich gesetzte Zustimmung gilt auch am Server", () => {
  const server = { os: "Microsoft Windows Server 2022 Standard", device_type: "Server" };
  const client = { os: "Microsoft Windows 11 Pro", device_type: "Desktop" };
  assert.equal(remote.groupFor("user-consent-if-logged-in", server, true), "unattended");
  assert.equal(remote.groupFor("user-consent-if-logged-in", server, false), "consent");
  assert.equal(remote.groupFor("user-consent", server, false), "consent");
  assert.equal(remote.groupFor("user-consent-if-logged-in", client, true), "consent");
});

test("wantedGroup: Vorgabe erkennt man an der Herkunft \"default\", nicht am Fehlen der Herkunft", () => {
  const server = { os: "Microsoft Windows Server 2022 Standard", device_type: "Server" };
  const eff = require("./rmm/policies").effectivePolicy([]);
  assert.equal(remote.wantedGroup(eff, server), "unattended");
  const set = require("./rmm/policies").effectivePolicy([{ scope: "customer", label: "K", settings: { remoteConsent: "user-consent-if-logged-in" } }]);
  assert.equal(remote.wantedGroup(set, server), "consent");
});

test("forwardedPath schneidet die Query (mit dem Token) ab", () => {
  const req = (v) => ({ header: (n) => (n === "X-Forwarded-Uri" ? v : undefined) });
  assert.equal(remote.forwardedPath(req("/?login=abc&gotonode=x")), "/");
  assert.equal(remote.forwardedPath(req("/scripts/x.js?v=1")), "/scripts/x.js");
  assert.equal(remote.forwardedPath(req(undefined)), "/");
});

// ---- Routen mit Attrappen ----------------------------------------------------------------------

// Attrappe für den MeshCentral-Steuerkanal (lib/mesh-control.js): merkt sich Verschiebungen und
// antwortet wie MeshCentral mit „moved“ bzw. „unchanged“ (schon in der Gruppe).
function fakeMesh(moves, { moveError = null, moveResult = "unchanged" } = {}) {
  return {
    async withSession(fn) {
      return fn({
        async moveDevice(nodeId, meshId) {
          moves.push({ nodeId, meshId });
          if (moveError) throw moveError;
          return moveResult;
        },
      });
    },
  };
}

function harness({ perms = [], agent = null, grantError = null, admin = false, flags = [], incidentOpen = false, moveError = null, moveResult = "unchanged", revokeErrors = [], revokeReset = 0, resetStatuses = [] } = {}) {
  const routes = {};
  const app = {
    get: (p, h) => { routes[`GET ${p}`] = h; },
    post: (p, h) => { routes[`POST ${p}`] = h; },
  };
  const queries = [];
  const audits = [];
  const grants = [];
  const pool = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM rmm_agents/.test(sql)) return { rows: agent ? [agent] : [] };
      // Notaus (lib/command-guard.js haltState): Zeilen wie in rmm_feature_flags.
      if (/FROM rmm_feature_flags/.test(sql)) return { rows: flags };
      if (/FROM rmm_incidents/.test(sql)) return { rows: incidentOpen ? [{ "?column?": 1 }] : [] };
      if (/INSERT INTO rmm_remote_sessions/.test(sql)) return { rows: [{ id: 55 }] };
      // waitForReset: Zustand des letzten REMOTE_RESET, der Reihe nach.
      if (/SELECT status FROM rmm_commands/.test(sql)) return { rows: resetStatuses.length ? [{ status: resetStatuses.shift() }] : [] };
      return { rows: [] };
    },
  };
  // Attrappe für lib/mesh-users.js: die echte Logik prüft mesh-users-db.test.js gegen Postgres.
  const realUsers = require("./lib/mesh-users");
  const meshUsers = {
    identityOf: realUsers.identityOf,
    GRANT_MINUTES: realUsers.GRANT_MINUTES,
    async revokeGrants(_pool, _mesh, args) { grants.push({ revoke: args }); return { revoked: 1, requested: 1, pairs: 1, errors: revokeErrors, reset: revokeReset }; },
    async openGrant(_pool, _mesh, args) {
      grants.push(args);
      if (grantError) throw grantError;
      return { meshUser: TECH_MESH, grantId: 1, expiresAt: new Date(Date.now() + 7200000) };
    },
  };
  const hasPermission = (req, name) => perms.includes(name);
  const requirePermission = (req, res, name) => {
    if (hasPermission(req, name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  const logAudit = async (_pool, entry) => { audits.push(entry); };
  const currentUser = (req) => req.header("X-Authentik-Email") || "unbekannt";
  const moves = [];
  remote.register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, isAdminReq: () => admin, mesh: fakeMesh(moves, { moveError, moveResult }), meshUsers, resetWaitMs: 3000 });
  return { routes, queries, audits, grants, moves };
}

function call(handler, { headers = {}, params = {}, body = {} } = {}) {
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
    const req = { params, body, header: (n) => headers[n] };
    Promise.resolve(handler(req, res)).then(() => {
      if (res.body === undefined && res.statusCode !== 204) resolve(res);
    });
  });
}

const TECH = { "X-Authentik-Username": "tech", "X-Authentik-Email": "tech@example.test", "X-Authentik-Uid": "0123456789abcdef0123456789abcdef" };

test("Schranke: ohne SSO-Benutzer 401, ohne Recht 403, mit Recht 204", async () => {
  const none = harness();
  assert.equal((await call(none.routes["GET /api/remote/gate"], { headers: { "X-Forwarded-Uri": "/" } })).statusCode, 401);
  assert.equal(none.audits.length, 0);

  const denied = await call(none.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": "/" } });
  assert.equal(denied.statusCode, 403);
  assert.match(denied.body, /Fernsteuerung/);
  assert.equal(denied.headers["cache-control"], "no-store");

  const ok = harness({ perms: ["rmm.remote.desktop"] });
  const allowed = await call(ok.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": "/?login=x" } });
  assert.equal(allowed.statusCode, 204);
  assert.equal(ok.audits.length, 0);
});

test("Schranke: rmm.view allein (Operator) reicht nicht", async () => {
  const h = harness({ perms: ["rmm.view", "rmm.service.read"] });
  assert.equal((await call(h.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": "/" } })).statusCode, 403);
});

test("Schranke: Ablehnung wird nur für den Seitenaufruf protokolliert, ohne Token", async () => {
  const h = harness();
  await call(h.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": "/scripts/common-0.0.1.js" } });
  assert.equal(h.audits.length, 0, "Dateien der Oberfläche erzeugen keinen Verlaufseintrag");
  await call(h.routes["GET /api/remote/gate"], { headers: { ...TECH, "X-Forwarded-Uri": "/?login=GEHEIM" } });
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].action, "denied");
  assert.equal(h.audits[0].actor, "tech@example.test");
  assert.doesNotMatch(JSON.stringify(h.audits[0]), /GEHEIM/);
});

const AGENT = { id: 7, customer_id: 3, hostname: "PC-07", mesh_node_id: "node//abcdefghijklmnop", mesh_group: "consent", general_device_id: 11, status: "active" };
// Richtlinie, unter der Konsole und Dateien erlaubt sind.
const OPEN_POLICY = { remoteConsent: "user-consent", scriptsEnabled: true, terminalEnabled: true, filesAccess: "full" };
const ALL_TOOLS = ["rmm.remote.desktop", "rmm.terminal.powershell", "rmm.files.write"];

test("Sitzung: ohne Recht Fernsteuerung kein Token und kein Protokolleintrag", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: {} }));
  const h = harness({ perms: ["rmm.view"], agent: AGENT });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.url, undefined);
  assert.ok(!h.queries.some((q) => /rmm_remote_sessions/.test(q.sql)));
});

test("Sitzung: Richtlinie gesperrt → 403 ohne Token", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "disabled" }, sources: { remoteConsent: { label: "Kunde" } } }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: AGENT });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.url, undefined);
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)));
});

test("Sitzung: mit Recht → Protokoll (wer, welches Gerät, Modus) und kurzlebiges Einmal-Token", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ perms: ALL_TOOLS, agent: AGENT });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" }, body: { mode: "terminal" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.body.expiresInMinutes, remote.TOKEN_MINUTES);

  const ins = h.queries.find((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql));
  assert.deepEqual(ins.params, [7, 3, "tech@example.test", "terminal", "user-consent", TECH_MESH]);
  assert.equal(h.grants.length, 1);
  assert.equal(h.grants[0].mode, "terminal");
  assert.equal(h.grants[0].sessionId, 55);
  assert.equal(h.grants[0].identity.uid, TECH["X-Authentik-Uid"]);
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].action, "remote-session");
  assert.equal(h.audits[0].agentId, 7);
  assert.equal(h.audits[0].entityName, "PC-07");
  assert.equal(h.audits[0].actor, "tech@example.test");
  assert.match(h.audits[0].detail, /user\/\/t-0123456789ab/);

  const url = new URL(res.body.url);
  assert.equal(url.host, "remote.example.test");
  assert.equal(url.searchParams.get("viewmode"), "12");
  const o = meshDecode(url.searchParams.get("login"), KEY, 60, new Set());
  assert.equal(o.u, TECH_MESH, "Token nennt den Techniker, nicht das Dienstkonto");
  assert.equal(o.expire, remote.TOKEN_MINUTES);
  assert.ok(o.once);
});

test("Sitzung: ohne Authentik-UID kein Token und kein Sitzungseintrag", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: {} }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: AGENT });
  const { "X-Authentik-Uid": _drop, ...noUid } = TECH;
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: noUid, params: { id: "7" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.url, undefined);
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)));
  assert.equal(h.grants.length, 0);
});

test("Sitzung: MeshCentral scheitert → 502, Sitzung geschlossen, Fehler im Verlauf, kein Token", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: {} }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: AGENT, grantError: new Error("MeshCentral ist nicht erreichbar.") });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.url, undefined);
  assert.match(res.body.error, /nicht erreichbar/);
  assert.ok(h.queries.some((q) => /UPDATE rmm_remote_sessions SET closed_at/.test(q.sql) && q.params[0] === 55));
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].result, "error");
});

// ---- Gerätegruppe folgt der Richtlinie (Live-Befund 2026-10-01) -------------------------------
// MeshCentral fragt nach der Gruppe, nicht nach der Richtlinie: Gerät in „mit Zustimmung“
// eingerichtet, Richtlinie später „ohne Rückfrage“ → es wurde trotzdem gefragt.

const SET_BY_CUSTOMER = { remoteConsent: { scope: "customer", label: "Kunde" } };

test("Sitzung: Richtlinie „ohne Rückfrage“, Gerät noch in der Gruppe mit Zustimmung → erst umstellen, dann Token", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "unattended" }, sources: SET_BY_CUSTOMER }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: AGENT, moveResult: "moved" });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.url);
  assert.deepEqual(h.moves, [{ nodeId: AGENT.mesh_node_id, meshId: "mesh$u@x" }], "Gruppen-ID dekodiert an MeshCentral");
  const upd = h.queries.findIndex((q) => /UPDATE rmm_agents SET mesh_group/.test(q.sql));
  assert.deepEqual(h.queries[upd].params, [7, "unattended"]);
  assert.ok(upd < h.queries.findIndex((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)), "vor dem Sitzungseintrag");
  assert.equal(h.grants.length, 1, "Lockern trennt niemanden");
  assert.equal(h.grants[0].mode, "desktop");
  assert.match(h.audits[0].detail, /Gerätegruppe auf „ohne Rückfrage“ umgestellt/);
  assert.equal(h.audits[1].action, "remote-session");
});

test("Sitzung: Richtlinie verlangt jetzt Zustimmung → zurück in die Gruppe mit Zustimmung, laufende Bildschirme getrennt", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: SET_BY_CUSTOMER }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: { ...AGENT, mesh_group: "unattended" }, moveResult: "moved" });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.moves, [{ nodeId: AGENT.mesh_node_id, meshId: "mesh-c" }]);
  // Wer sich an einen laufenden Bildschirm anhängt, wird von MeshCentral nicht gefragt → erst trennen.
  assert.deepEqual(h.grants[0].revoke.filter, { nodeId: AGENT.mesh_node_id });
  assert.equal(h.grants[0].revoke.endSessions, true);
  assert.equal(h.grants[1].mode, "desktop", "danach das Recht für die neue Sitzung");
});

test("Sitzung: MeshCentral wird immer gefragt, auch wenn mesh_group schon passt (dort maßgeblich)", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: SET_BY_CUSTOMER }));
  // doku glaubt „consent“, MeshCentral hat den Knoten aber in „ohne Rückfrage“ (z. B. von Hand verschoben).
  const h = harness({ perms: ["rmm.remote.desktop"], agent: AGENT, moveResult: "moved" });
  assert.equal((await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } })).statusCode, 200);
  assert.deepEqual(h.moves, [{ nodeId: AGENT.mesh_node_id, meshId: "mesh-c" }]);
  assert.equal(h.grants[0].revoke.endSessions, true);
  assert.ok(!h.queries.some((q) => /UPDATE rmm_agents/.test(q.sql)), "Spalte stimmte schon");

  const same = harness({ perms: ["rmm.remote.desktop"], agent: AGENT });
  assert.equal((await call(same.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } })).statusCode, 200);
  assert.equal(same.moves.length, 1);
  assert.equal(same.grants.length, 1, "schon dort: nichts getrennt");
  assert.equal(same.audits.length, 1, "nur die Sitzung im Verlauf");
});

test("Sitzung: Trennen laufender Bildschirme scheitert → 502, keine neue Sitzung", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: SET_BY_CUSTOMER }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: { ...AGENT, mesh_group: "unattended" }, moveResult: "moved", revokeErrors: ["MeshCentral antwortet nicht"] });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /nicht trennen/);
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)));
  assert.ok(!h.grants.some((g) => g.mode), "kein neues Recht");
});

test("Sitzung: Umstellen scheitert → 502, kein Token, kein Sitzungseintrag, kein MeshCentral-Recht", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: SET_BY_CUSTOMER }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: { ...AGENT, mesh_group: "unattended" }, moveError: new Error("Device not found") });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.url, undefined);
  assert.match(res.body.error, /mit Zustimmung.*Device not found/);
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions|UPDATE rmm_agents/.test(q.sql)));
  assert.equal(h.grants.length, 0);
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].result, "error");
});

test("syncGroups: vergleicht mit MeshCentral, verschiebt nur Abweichende, trennt beim Verschärfen, Unbekannte still übersprungen", async (t) => {
  const node = (n) => `node//${n}`;
  const agents = [
    { ...AGENT, id: 1, hostname: "A", customer_id: 1, mesh_group: "consent", mesh_node_id: node("a") }, // → ohne Rückfrage
    { ...AGENT, id: 2, hostname: "B", customer_id: 1, mesh_group: "consent", mesh_node_id: node("b") }, // MeshCentral: schon dort, Spalte veraltet
    { ...AGENT, id: 3, hostname: "C", customer_id: 2, mesh_group: "consent", mesh_node_id: node("c") }, // gesperrt
    { ...AGENT, id: 4, hostname: "D", customer_id: 3, mesh_group: "consent", mesh_node_id: node("d") }, // verlangt Zustimmung, steht aber ohne
    { ...AGENT, id: 5, hostname: "E", customer_id: 1, mesh_group: "consent", mesh_node_id: node("demo1") }, // MeshCentral kennt ihn nicht
    { ...AGENT, id: 6, hostname: "F", customer_id: 1, mesh_group: "consent", mesh_node_id: node("kaputt") },
  ];
  const consentOf = { 1: "unattended", 2: "disabled", 3: "user-consent" };
  t.mock.method(policyStore, "effectiveForAgent", async (_pool, a) => ({ values: { remoteConsent: consentOf[a.customer_id] }, sources: SET_BY_CUSTOMER }));
  const queries = [];
  const pool = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: /FROM rmm_agents/.test(sql) ? agents : [] }; } };
  const U = "mesh//mesh$u@x";
  const C = "mesh//mesh-c";
  const moved = [];
  const mesh = {
    async withSession(fn) {
      return fn({
        async nodeGroups() { return new Map([[node("a"), C], [node("b"), U], [node("c"), C], [node("d"), U], [node("kaputt"), C]]); },
        async moveDevice(nodeId, meshId) { moved.push([nodeId, meshId]); if (nodeId === node("kaputt")) throw new Error("Permission denied"); return "moved"; },
      });
    },
  };
  const revokes = [];
  const meshUsers = { async revokeGrants(_p, _m, args) { revokes.push(args); return { errors: [] }; } };
  const audits = [];
  const r = await remote.syncGroups(pool, mesh, meshUsers, { logAudit: async (_p, e) => { audits.push(e); }, actor: "chef@example.test" });
  assert.deepEqual(moved, [[node("a"), "mesh$u@x"], [node("d"), "mesh-c"], [node("kaputt"), "mesh$u@x"]]);
  assert.deepEqual({ requested: r.requested, moved: r.moved, missing: r.missing }, { requested: 3, moved: 2, missing: 1 });
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^F: Permission denied/);
  assert.deepEqual(queries.filter((q) => /UPDATE rmm_agents/.test(q.sql)).map((q) => q.params), [[1, "unattended"], [2, "unattended"]], "D stand in der Spalte schon richtig");
  assert.deepEqual(revokes.map((x) => [x.filter.nodeId, x.endSessions]), [[node("d"), true]], "nur beim Verschärfen getrennt");
  assert.deepEqual(audits.map((a) => a.entityName), ["A", "D"]);
  assert.equal(audits[0].actor, "chef@example.test");

  // Keine eingerichteten Geräte → kein Steuerkanal.
  const none = await remote.syncGroups({ query: async () => ({ rows: [] }) }, { withSession: () => assert.fail("kein Steuerkanal nötig") }, meshUsers);
  assert.equal(none.requested, 0);
});

test("syncGroups: Läufe nacheinander, ein Fehler hält den nächsten nicht auf", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "unattended" }, sources: SET_BY_CUSTOMER }));
  const order = [];
  let active = 0;
  const mesh = (name, fail) => ({
    async withSession() {
      active++;
      assert.equal(active, 1, "nie zwei Läufe gleichzeitig");
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 10));
      order.push(`${name}:end`);
      active--;
      if (fail) throw new Error("MeshCentral ist nicht erreichbar.");
    },
  });
  const pool = { query: async () => ({ rows: [AGENT] }) };
  const first = remote.syncGroups(pool, mesh("eins", true), {});
  const second = remote.syncGroups(pool, mesh("zwei", false), {});
  await assert.rejects(first, /nicht erreichbar/);
  await second;
  assert.deepEqual(order, ["eins:start", "eins:end", "zwei:start", "zwei:end"]);
});

test("Rechte jetzt entziehen: nur Admins, je Gerät, trennt Desktop, steht im Verlauf", async () => {
  const no = harness({ perms: ["rmm.remote.desktop"], agent: AGENT });
  assert.equal((await call(no.routes["POST /api/agents/:id/remote/revoke"], { headers: TECH, params: { id: "7" } })).statusCode, 403);
  assert.equal(no.grants.length, 0);
  const h = harness({ agent: AGENT, admin: true });
  const res = await call(h.routes["POST /api/agents/:id/remote/revoke"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.grants[0].revoke.filter, { nodeId: AGENT.mesh_node_id });
  assert.equal(h.grants[0].revoke.endSessions, true);
  assert.equal(h.audits[0].action, "remote-revoke");
});

// ---- Re-Audit R1 (N12, Paket S5): Notaus, Agent-Status, Richtlinie ----------------------------

const may = (...perms) => (p) => perms.includes(p);
const refuse = (o) => remote.sessionRefusal({ agent: AGENT, mode: "desktop", halt: {}, values: OPEN_POLICY, may: may(...ALL_TOOLS), ...o });

test("sessionRefusal: Agent außer Betrieb oder wartet auf Freigabe — gar nichts, auch nicht mit rmm.incident", () => {
  for (const status of ["revoked", "disabled", "retired"]) {
    const r = refuse({ agent: { ...AGENT, status }, may: may(...ALL_TOOLS, "rmm.incident") });
    assert.equal(r.status, 409, status);
    assert.match(r.error, /außer Betrieb/);
  }
  const pending = refuse({ agent: { ...AGENT, status: "quarantined", approval_pending_at: "2026-09-26T10:00:00Z" }, may: may(...ALL_TOOLS, "rmm.incident") });
  assert.match(pending.error, /wartet auf Freigabe/);
});

test("sessionRefusal: Quarantäne und Notaus „alles“ — nur Bildschirm und nur mit rmm.incident", () => {
  for (const o of [{ agent: { ...AGENT, status: "quarantined" } }, { halt: { all: true } }]) {
    assert.equal(refuse(o).status, 403, "ohne rmm.incident");
    assert.match(refuse(o).error, /rmm\.incident/);
    const withIncident = { ...o, may: may(...ALL_TOOLS, "rmm.incident") };
    assert.equal(refuse(withIncident), null, "Bildschirm mit rmm.incident");
    for (const mode of ["terminal", "files"]) {
      const r = refuse({ ...withIncident, mode });
      assert.equal(r.status, 409, mode);
      assert.match(r.error, /nur der Bildschirm/);
    }
  }
});

test("sessionRefusal: offener Vorfall — Fernsteuerung nur mit rmm.incident, dann nach den normalen Regeln", () => {
  assert.equal(refuse({ incidentOpen: true }).status, 403);
  assert.equal(refuse({ incidentOpen: true, mode: "terminal", may: may(...ALL_TOOLS, "rmm.incident") }), null);
});

test("sessionRefusal: Konsole braucht PowerShell-Recht, Skripte UND Live-Terminal in der Richtlinie, keinen Notaus „Skripte“", () => {
  assert.equal(refuse({ mode: "terminal" }), null);
  assert.match(refuse({ mode: "terminal", may: may("rmm.remote.desktop") }).error, /rmm\.terminal\.powershell/);
  assert.equal(refuse({ mode: "terminal", values: { ...OPEN_POLICY, scriptsEnabled: false } }).status, 403);
  assert.equal(refuse({ mode: "terminal", values: { ...OPEN_POLICY, terminalEnabled: false } }).status, 403);
  assert.equal(refuse({ mode: "terminal", halt: { scripts: true } }).status, 409);
  // Der Bildschirm bleibt bei „nur Skripte“ frei.
  assert.equal(refuse({ halt: { scripts: true } }), null);
});

test("sessionRefusal: Dateien brauchen rmm.files.write, vollen Dateizugriff und keinen Notaus „Skripte“", () => {
  assert.equal(refuse({ mode: "files" }), null);
  assert.match(refuse({ mode: "files", may: may("rmm.remote.desktop") }).error, /rmm\.files\.write/);
  assert.equal(refuse({ mode: "files", values: { ...OPEN_POLICY, filesAccess: "read" } }).status, 403);
  assert.equal(refuse({ mode: "files", halt: { scripts: true } }).status, 409);
});

test("Sitzung: Notaus „alles“ am Kunden → Konsole abgelehnt, kein Token, Ablehnung im Verlauf", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const flags = [{ flag: "agent_commands", scope: "customer", scope_id: 3, enabled: false }];
  const h = harness({ perms: [...ALL_TOOLS, "rmm.incident"], agent: AGENT, flags });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" }, body: { mode: "terminal" } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.url, undefined);
  assert.equal(h.grants.length, 0, "kein MeshCentral-Recht");
  assert.ok(!h.queries.some((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)));
  assert.equal(h.audits[0].result, "denied");
  // Bildschirm mit rmm.incident geht.
  const ok = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" }, body: { mode: "desktop" } });
  assert.equal(ok.statusCode, 200);
});

test("Sitzung: Agent in Quarantäne ohne rmm.incident → 403", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: OPEN_POLICY, sources: {} }));
  const h = harness({ perms: ALL_TOOLS, agent: { ...AGENT, status: "quarantined" } });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 403);
  assert.equal(h.grants.length, 0);
});

test("Übersicht: je Modus der Grund, warum er für diesen Nutzer gesperrt ist", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { ...OPEN_POLICY, filesAccess: "none" }, sources: {} }));
  const flags = [{ flag: "automation_commands", scope: "global", scope_id: null, enabled: false }];
  const h = harness({ perms: ["rmm.view", ...ALL_TOOLS], agent: AGENT, flags });
  const res = await call(h.routes["GET /api/agents/:id/remote"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.body.blocked.desktop, null);
  assert.match(res.body.blocked.terminal, /Skripte und Automatik/);
  assert.match(res.body.blocked.files, /Skripte und Automatik|Dateizugriff/);
});

test("Review S5: disallowedModes — was eine verschärfte Richtlinie bzw. der Agent-Status nicht mehr erlaubt", () => {
  const d = (agent, values) => remote.disallowedModes({ ...AGENT, ...agent }, { ...OPEN_POLICY, ...values });
  assert.deepEqual(d({}, {}), []);
  assert.deepEqual(d({}, { terminalEnabled: false }), ["terminal"]);
  assert.deepEqual(d({}, { scriptsEnabled: false, filesAccess: "read" }), ["terminal", "files"]);
  assert.deepEqual(d({}, { remoteConsent: "disabled" }), ["desktop", "terminal", "files"]);
  assert.deepEqual(d({ status: "revoked" }, {}), ["desktop", "terminal", "files"]);
  assert.deepEqual(d({ status: "quarantined", approval_pending_at: "2026-09-26T10:00:00Z" }, {}), ["desktop", "terminal", "files"]);
  assert.deepEqual(d({ status: "quarantined" }, {}), [], "Quarantäne entscheidet der Sitzungsstart (rmm.incident), nicht der Aufräumlauf");
});

// ---- Offene Sitzungen trennen (REMOTE_RESET, Nutzerentscheidung 2026-10-01) --------------------

const commandQueue = require("./rmm/command-queue");
const commandStateMod = require("./rmm/command-state");
const commandGuardMod = require("./lib/command-guard");

test("REMOTE_RESET: nur von doku selbst, ab Agent 2.7.4, auch bei Notaus und in der Quarantäne", () => {
  const def = commandStateMod.COMMAND_TYPES.REMOTE_RESET;
  assert.equal(def.dedicatedRoute, true, "kein Knopf über die allgemeine Befehlsroute");
  assert.equal(def.emergency, true);
  assert.equal(def.minAgent, "2.7.4");
  assert.equal(def.capability, undefined, "nimmt nur Zugriff weg — keine Fähigkeit der Richtlinie");
  assert.ok(commandStateMod.KILL_SWITCH_EXEMPT.has("REMOTE_RESET"));
  assert.ok(commandGuardMod.ALWAYS_DELIVER.includes("REMOTE_RESET"));
  assert.equal(commandGuardMod.isDeliverable({ type: "REMOTE_RESET", source: "revoke" }, { all: true, scripts: true, incident: true }), true);
  assert.match(commandGuardMod.quarantineDeliverableSql().sql, /type IN \('REMOTE_RESET'\)/);
  // Spiegel: Server und Notaus-Ausnahme sind dieselbe Menge.
  assert.deepEqual([...commandStateMod.KILL_SWITCH_EXEMPT].sort(), [...commandGuardMod.ALWAYS_DELIVER].sort());
});

function resetPool({ agents = [], running = null } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM rmm_agents WHERE id = ANY/.test(sql)) return { rows: agents.filter((a) => params[0].includes(a.id)) };
      if (/type = 'REMOTE_RESET' AND status IN/.test(sql)) return { rows: running && running.agentId === params[0] ? [{ id: running.id }] : [] };
      return { rows: [] };
    },
  };
}

test("resetSessions: je Gerät ein REMOTE_RESET, laufendes Trennen nicht doppelt, zu alter Agent steht im Verlauf", async (t) => {
  const A = { id: 1, customer_id: 3, hostname: "PC-1", mesh_node_id: "node//a", general_device_id: 11, status: "active" };
  const B = { id: 2, customer_id: 3, hostname: "PC-2", mesh_node_id: "node//b", general_device_id: 12, status: "active" };
  const C = { id: 3, customer_id: 3, hostname: "PC-3", mesh_node_id: "node//c", general_device_id: 13, status: "active" };
  const enq = [];
  t.mock.method(commandQueue, "enqueue", async (_db, args) => {
    enq.push(args);
    return args.agent.id === 3 ? { error: "Agent 2.7.3 ist zu alt (nötig 2.7.4)." } : { id: `cmd-${args.agent.id}` };
  });
  const audits = [];
  const pool = resetPool({ agents: [A, B, C], running: { agentId: 2, id: "cmd-alt" } });
  const r = await remote.resetSessions(pool, [1, 2, 3, 3, 0, "x"], { actor: "anna@example.test", reason: "notaus", logAudit: async (_p, e) => { audits.push(e); } });
  assert.deepEqual(enq.map((e) => e.agent.id), [1, 3], "B hat schon ein laufendes Trennen");
  assert.ok(enq.every((e) => e.type === "REMOTE_RESET" && e.source === "revoke" && e.createdBy === "anna@example.test"));
  assert.match(enq[0].auditDetail, /Notaus/);
  assert.equal(r.queued, 1);
  assert.deepEqual(r.commandIds, ["cmd-1", "cmd-alt"]);
  assert.deepEqual(r.refused.map((x) => x.agentId), [3]);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].result, "error");
  assert.match(audits[0].detail, /nicht getrennt.*zu alt/);
  // Nur Geräte mit eingerichteter Fernsteuerung (mesh_node_id) kommen aus der Abfrage.
  assert.match(pool.queries[0].sql, /mesh_node_id <> ''/);
});

test("waitForReset: wartet bis zum Endzustand, sonst Zeitüberschreitung", async () => {
  const seq = (statuses) => ({ async query() { return { rows: statuses.length ? [{ status: statuses.shift() }] : [] }; } });
  assert.equal(await remote.waitForReset(seq(["queued", "delivered", "success"]), 1, 5000), "success");
  assert.equal(await remote.waitForReset(seq([]), 1, 5000), "none");
  const t0 = Date.now();
  assert.equal(await remote.waitForReset(seq(["queued", "queued", "queued", "queued"]), 1, 600), "timeout");
  assert.ok(Date.now() - t0 < 3000);
});

test("Sitzung: verschärfte Richtlinie → erst trennen lassen, dann Recht und Token", async (t) => {
  t.mock.method(policyStore, "effectiveForAgent", async () => ({ values: { remoteConsent: "user-consent" }, sources: SET_BY_CUSTOMER }));
  const h = harness({ perms: ["rmm.remote.desktop"], agent: { ...AGENT, mesh_group: "unattended" }, moveResult: "moved", revokeReset: 1, resetStatuses: ["delivered", "running", "success"] });
  const res = await call(h.routes["POST /api/agents/:id/remote/session"], { headers: TECH, params: { id: "7" } });
  assert.equal(res.statusCode, 200);
  const waits = h.queries.filter((q) => /SELECT status FROM rmm_commands/.test(q.sql)).length;
  assert.equal(waits, 3, "bis zum Erfolg gewartet");
  const lastWait = h.queries.map((q) => q.sql).lastIndexOf(h.queries.filter((q) => /SELECT status FROM rmm_commands/.test(q.sql)).at(-1).sql);
  assert.ok(lastWait < h.queries.findIndex((q) => /INSERT INTO rmm_remote_sessions/.test(q.sql)), "vor dem Sitzungseintrag");
  assert.equal(h.grants.at(-1).mode, "desktop");
});

test("resetSessions: ein Fehler bei einem Gerät hält die übrigen nicht auf; Aufräumlauf trennt dasselbe Gerät höchstens stündlich", async (t) => {
  const A = { id: 1, customer_id: 3, hostname: "PC-1", mesh_node_id: "node//a", status: "active" };
  const B = { id: 2, customer_id: 3, hostname: "PC-2", mesh_node_id: "node//b", status: "active" };
  t.mock.method(commandQueue, "enqueue", async (_db, args) => {
    if (args.agent.id === 1) throw new Error("Verbindung zur Datenbank weg");
    return { id: `cmd-${args.agent.id}` };
  });
  const audits = [];
  const pool = resetPool({ agents: [A, B] });
  const r = await remote.resetSessions(pool, [1, 2], { reason: "notaus", logAudit: async (_p, e) => { audits.push(e); } });
  assert.equal(r.queued, 1);
  assert.deepEqual(r.commandIds, ["cmd-2"]);
  assert.match(audits[0].detail, /nicht getrennt.*Datenbank weg/);

  const dedupe = (q) => q.find((x) => /type = 'REMOTE_RESET' AND status IN/.test(x.sql));
  assert.doesNotMatch(dedupe(pool.queries).sql, /'success'/);
  assert.equal(dedupe(pool.queries).params[1], 2, "sonst nur ein laufendes Trennen der letzten 2 Minuten");
  const cleanup = resetPool({ agents: [B] });
  await remote.resetSessions(cleanup, [2], { actor: "Aufräumlauf", reason: "authentik-deaktiviert" });
  assert.match(dedupe(cleanup.queries).sql, /'success'/);
  assert.equal(dedupe(cleanup.queries).params[1], 60);
});

test("Trennen lässt sich nicht abbrechen (auch nicht vom Techniker, dem gerade entzogen wurde)", async () => {
  const lifecycle = require("./rmm/agent-lifecycle");
  const out = await lifecycle.requestCancel({ query: async () => assert.fail("keine Datenbank nötig") },
    { cmd: { id: "x", type: "REMOTE_RESET", status: "queued" }, agent: null, user: "tech" });
  assert.equal(out.status, 409);
  assert.match(out.body.error, /nicht abbrechen/);
});
