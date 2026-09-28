// Fernsteuerung (remote-routes.js): Login-Token für MeshCentral, Schranke /api/remote/gate vor der
// MeshCentral-Oberfläche, Sitzungsstart mit Recht, Richtlinie und Protokoll (Paket remote-sicher).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const KEY_HEX = crypto.randomBytes(80).toString("hex");
process.env.REMOTE_HOST = "remote.example.test";
process.env.REMOTE_LOGIN_KEY = KEY_HEX;
process.env.REMOTE_MESH_UNATTENDED = "mesh-u";
process.env.REMOTE_MESH_CONSENT = "mesh-c";

const policyStore = require("./policy-store");
const remote = require("./remote-routes");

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
  const eff = require("./policies").effectivePolicy([]);
  assert.equal(remote.wantedGroup(eff, server), "unattended");
  const set = require("./policies").effectivePolicy([{ scope: "customer", label: "K", settings: { remoteConsent: "user-consent-if-logged-in" } }]);
  assert.equal(remote.wantedGroup(set, server), "consent");
});

test("forwardedPath schneidet die Query (mit dem Token) ab", () => {
  const req = (v) => ({ header: (n) => (n === "X-Forwarded-Uri" ? v : undefined) });
  assert.equal(remote.forwardedPath(req("/?login=abc&gotonode=x")), "/");
  assert.equal(remote.forwardedPath(req("/scripts/x.js?v=1")), "/scripts/x.js");
  assert.equal(remote.forwardedPath(req(undefined)), "/");
});

// ---- Routen mit Attrappen ----------------------------------------------------------------------

function harness({ perms = [], agent = null, grantError = null, admin = false, flags = [], incidentOpen = false } = {}) {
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
      return { rows: [] };
    },
  };
  // Attrappe für lib/mesh-users.js: die echte Logik prüft mesh-users-db.test.js gegen Postgres.
  const realUsers = require("./lib/mesh-users");
  const meshUsers = {
    identityOf: realUsers.identityOf,
    GRANT_MINUTES: realUsers.GRANT_MINUTES,
    async revokeGrants(_pool, _mesh, args) { grants.push({ revoke: args }); return { revoked: 1, requested: 1, pairs: 1, errors: [] }; },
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
  remote.register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, isAdminReq: () => admin, mesh: {}, meshUsers });
  return { routes, queries, audits, grants };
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
