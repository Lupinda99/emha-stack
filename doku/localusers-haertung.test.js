// Nachzug Welle 4, Review Agent-Paket B (Auftrag D1–D3), Serverseite. Ohne Datenbank.
//   D1  keine lokalen Konten auf einem Domänencontroller: kennt der Server die Rolle, lehnt die Route ab
//       (alle LOCALUSER_*); kennt er sie nicht (Server ohne Rollenangabe), entscheidet der Agent und die
//       Antwort weist darauf hin. krbtgt (RID 502) ist nie Ziel.
//   D2  Kontonamen und voller Name nur mit Zeichen, die Windows erlaubt — keine typografischen Anführungszeichen.
//   D3  LOCALUSER_* außer LIST nur signiert: bei „Signierte Befehle: aus" stellt der Server sie nicht aus,
//       bei „warnen" gilt für sie „erzwingen" (kein unsignierter Versand).
"use strict";
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "e".repeat(64);
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const cs = require("./rmm/command-state");
const commandQueue = require("./rmm/command-queue");
const routes = require("./rmm/localusers-routes");

const M = "S-1-5-21-1111111111-2222222222-3333333333";
const CHANGES = ["LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP"];

function harness(agentRow) {
  const handlers = {};
  const app = { post(p, ...h) { handlers[p] = h[h.length - 1]; } };
  const queries = [];
  const pool = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: /FROM rmm_agents/.test(sql) && agentRow ? [agentRow] : [] }; } };
  routes.register(app, { pool, logAudit: async () => {}, currentUser: () => "t@x", requirePermission: () => true });
  const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, set() { return r; }, setHeader() {} }; return r; };
  return { handler: handlers["/api/agents/:id/localusers"], queries, res };
}
const req = (body) => ({ params: { id: "7" }, body, get: () => "", ip: "127.0.0.1", headers: {} });
const BODIES = {
  list: { action: "list" },
  create: { action: "create", name: "helpdesk", password: "Sommer2026!" },
  password: { action: "password", sid: `${M}-1001`, password: "Sommer2026!" },
  enable: { action: "enable", sid: `${M}-1001`, enabled: false },
  group: { action: "group", sid: `${M}-1001`, group: "S-1-5-32-544", member: true },
};

test("D1: Rolle Domänencontroller bekannt → jede LOCALUSER-Aktion abgelehnt, nichts eingereiht", async () => {
  for (const agent of [
    { id: 7, customer_id: 1, os: "Windows Server 2022", role: "domain-controller" },
    { id: 7, customer_id: 1, os: "Windows Server 2022", detected_role: "domain-controller" },
    { id: 7, customer_id: 1, os: "Windows Server 2022", device_type: "Domain Controller" },
  ]) {
    for (const [action, body] of Object.entries(BODIES)) {
      const h = harness(agent);
      const r = h.res();
      await h.handler(req({ ...body }), r);
      assert.equal(r.code, 409, `${action} ${JSON.stringify(agent)}`);
      assert.match(r.body.error, /Domänencontroller/);
      assert.ok(h.queries.every((x) => !/INSERT|UPDATE/.test(x.sql)), "nichts eingereiht");
    }
  }
});

test("D1: Rolle unbekannt (Server ohne Rollenangabe) → Hinweis, der Agent entscheidet; Arbeitsplatz ohne Hinweis", () => {
  assert.match(routes.dcNotice({ os: "Windows Server 2019" }), /Domänencontroller/);
  assert.equal(routes.dcNotice({ os: "Windows Server 2019", detected_role: "windows-server" }), "");
  assert.equal(routes.dcNotice({ os: "Windows 11 Pro" }), "");
  assert.equal(routes.dcRefusal({ os: "Windows Server 2019" }), "", "unbekannt: nicht ablehnen");
  assert.match(routes.dcRefusal({ os: "Windows Server 2019", role: "domain-controller" }), /Domänencontroller/);
});

test("D1: krbtgt (RID 502) ist geschützt wie die eingebauten Konten", () => {
  assert.match(cs.localUserProtection(`${M}-502`), /krbtgt/);
  for (const t of ["LOCALUSER_PASSWORD", "LOCALUSER_ENABLE"]) {
    const p = t === "LOCALUSER_PASSWORD" ? { sid: `${M}-502` } : { sid: `${M}-502`, enabled: false };
    assert.notEqual(cs.validateParams(t, p), null, t);
  }
});

test("D2: Kontoname und voller Name ohne typografische Anführungszeichen und Steuerzeichen", () => {
  for (const name of ["a’b", "a‘b", "a‚b", "a‛b", "a“b", "a”b", "a'b", "a`b"]) {
    assert.notEqual(cs.validateParams("LOCALUSER_CREATE", { name }), null, name);
  }
  for (const fullName of ["Anna ’Admin’", "x‘y", "x“y", "x”y", "x„y", "a\u0007b", "a`b"]) {
    assert.notEqual(cs.validateParams("LOCALUSER_CREATE", { name: "anna", fullName }), null, JSON.stringify(fullName));
  }
  assert.equal(cs.validateParams("LOCALUSER_CREATE", { name: "anna", fullName: "Anna Müller-Lüdenscheidt (IT)" }), null);
});

test("D3: LOCALUSER_* außer LIST nur signiert — bei „aus\" nicht ausgestellt, bei „warnen\" wie „erzwingen\"", () => {
  for (const t of CHANGES) {
    assert.equal(cs.commandDef(t).signedAlways, true, t);
    const off = commandQueue.alwaysSignedMode(t, { required: true, kind: "command", mode: "off" });
    assert.match(off.error, /Signierte Befehle/);
    assert.deepEqual(commandQueue.alwaysSignedMode(t, { required: true, kind: "command", mode: "warn" }), { mode: "enforce" });
    assert.deepEqual(commandQueue.alwaysSignedMode(t, { required: true, kind: "command", mode: "enforce" }), { mode: "enforce" });
  }
  assert.equal(cs.commandDef("LOCALUSER_LIST").signedAlways, undefined);
  assert.deepEqual(commandQueue.alwaysSignedMode("LOCALUSER_LIST", { required: false, kind: "command", mode: "off" }), { mode: "off" });
  assert.deepEqual(commandQueue.alwaysSignedMode("RUN_POWERSHELL", { required: true, kind: "command", mode: "warn" }), { mode: "warn" }, "andere Typen unverändert");
  // enqueue nutzt die Regel vor der Signatur-Entscheidung.
  const src = fs.readFileSync(path.join(__dirname, "rmm/command-queue.js"), "utf8");
  assert.match(src, /alwaysSignedMode\(type, gate\)[\s\S]{0,600}decideCommand\(\{ mode: signMode/);
});
