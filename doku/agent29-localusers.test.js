// Agent 2.9, Abgleich Nr. 32: lokale Benutzer — Katalog, Regeln (gleich mit agent/Emha.Collector.Tests/
// LocalUserRulesTests.cs), Kennwort als Geheimnis (nie in params/Audit/Antwort, nach der Zustellung verworfen),
// eigenes Recht, Kundenkreis, Oberfläche. Ohne Datenbank.
"use strict";
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "e".repeat(64);
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const cs = require("./rmm/command-state");
const commandQueue = require("./rmm/command-queue");
const routes = require("./rmm/localusers-routes");
const { encryptField } = require("./crypto-fields");

const M = "S-1-5-21-1111111111-2222222222-3333333333";
const TYPES = ["LOCALUSER_LIST", "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP"];
const CHANGES = TYPES.slice(1);
const ok = (type, params) => assert.equal(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)}`);
const bad = (type, params) => assert.notEqual(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)} müsste abgelehnt werden`);

test("Katalog: ab Agent 2.9, eigenes Recht, nur über die eigene Route", () => {
  for (const t of TYPES) {
    const d = cs.commandDef(t);
    assert.equal(d.minAgent, "2.9.0", t);
    assert.equal(cs.agentKnows("2.8.9", t), false, t);
    assert.equal(d.permission, "rmm.localusers.manage", t);
    assert.equal(d.dedicatedRoute, true, t);
    assert.equal(d.lane, "interactive", t);
  }
  assert.equal(cs.commandDef("LOCALUSER_LIST").capability, "toolsEnabled");
  assert.equal(cs.commandDef("LOCALUSER_LIST").audit, "read");
  for (const t of CHANGES) assert.equal(cs.commandDef(t).capability, "scriptsEnabled", t);
});

test("Signaturpflicht: jede Änderung ja, Ansehen nein", () => {
  for (const t of CHANGES) {
    assert.equal(cs.commandDef(t).signed, true, t);
    assert.ok(cs.SIGNED_ALWAYS.includes(t), t);
  }
  assert.equal(cs.commandDef("LOCALUSER_LIST").signed, false);
});

test("Kennwort nur einmal zustellen: CREATE und PASSWORD, sonst nichts", () => {
  assert.equal(cs.secretsDiscardedOnDelivery("LOCALUSER_CREATE"), true);
  assert.equal(cs.secretsDiscardedOnDelivery("LOCALUSER_PASSWORD"), true);
  for (const t of ["LOCALUSER_LIST", "LOCALUSER_ENABLE", "LOCALUSER_GROUP", "RUN_SCRIPT", "NETWORK_SCAN", "NOPE"]) assert.equal(cs.secretsDiscardedOnDelivery(t), false, t);
  // Kein Typ hat ein Kennwort-Feld in params.
  for (const t of TYPES) assert.equal(Object.keys(cs.commandDef(t).params).some((k) => /pass|kennwort/i.test(k)), false, t);
  bad("LOCALUSER_CREATE", { name: "neu", password: "Sommer2026!" });
});

// Dieselben Fälle wie LocalUserRulesTests.Names_follow_the_narrow_form.
test("Anmeldename: enge Form, bis 20 Zeichen, kein Punkt am Ende", () => {
  for (const n of ["max", "Max.Müller", "a", "x_y-z", "abcdefghijklmnopqrst"]) ok("LOCALUSER_CREATE", { name: n });
  for (const n of ["abcdefghijklmnopqrstu", "max.", ".max", "max mustermann", "a/b", "a\\b", "a@b"]) bad("LOCALUSER_CREATE", { name: n });
  bad("LOCALUSER_CREATE", {});
  ok("LOCALUSER_CREATE", { name: "neu", fullName: "Neu Nutzer", groups: ["S-1-5-32-544", `${M}-1010`], mustChange: true });
  bad("LOCALUSER_CREATE", { name: "neu", fullName: "mit \"Zitat\"" });
  bad("LOCALUSER_CREATE", { name: "neu", groups: ["Administratoren"] });
  bad("LOCALUSER_CREATE", { name: "neu", groups: Array.from({ length: 11 }, () => "S-1-5-32-544") });
});

// Dieselben Fälle wie LocalUserRulesTests.Builtin_accounts_by_rid / User_sid_form / Group_sid_form.
test("Eingebaute Konten nach RID, SID-Formen für Benutzer und Gruppen", () => {
  assert.match(cs.localUserProtection("S-1-5-21-1-2-3-500"), /Administratorkonto/);
  assert.match(cs.localUserProtection("S-1-5-21-1-2-3-501"), /Gastkonto/);
  assert.match(cs.localUserProtection("S-1-5-21-1-2-3-503"), /DefaultAccount/);
  assert.match(cs.localUserProtection("S-1-5-21-1-2-3-504"), /WDAGUtilityAccount/);
  assert.equal(cs.localUserProtection("S-1-5-21-1-2-3-1001"), null);
  assert.equal(cs.localUserProtection("S-1-5-21-1-2-3-5000"), null);
  for (const t of ["LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP"]) {
    const extra = t === "LOCALUSER_ENABLE" ? { enabled: false } : t === "LOCALUSER_GROUP" ? { group: "S-1-5-32-555", member: true } : {};
    ok(t, { sid: "S-1-5-21-1-2-3-1001", ...extra });
    for (const rid of [500, 501, 503, 504]) bad(t, { sid: `S-1-5-21-1-2-3-${rid}`, ...extra });
    for (const sid of ["S-1-5-32-544", "S-1-5-21-1-2-3", "S-1-5-21-1-2-3-1001;x"]) bad(t, { sid, ...extra });
  }
  for (const g of ["S-1-5-32-544", "S-1-5-21-1-2-3-1010"]) ok("LOCALUSER_GROUP", { sid: `${M}-1001`, group: g, member: false });
  for (const g of ["S-1-5-32-54", "S-1-1-0"]) bad("LOCALUSER_GROUP", { sid: `${M}-1001`, group: g, member: false });
  bad("LOCALUSER_ENABLE", { sid: `${M}-1001` });
  bad("LOCALUSER_GROUP", { sid: `${M}-1001`, group: "S-1-5-32-544" });
});

// Dieselben Fälle wie LocalUserRulesTests.Password_form/_limits.
test("Kennwort: 8 bis 127 Zeichen, keine Steuerzeichen, Meldung ohne Wert", () => {
  assert.notEqual(cs.localPasswordError("1234567"), null);
  assert.equal(cs.localPasswordError("12345678"), null);
  assert.equal(cs.localPasswordError("Sommer 2026!"), null);
  assert.notEqual(cs.localPasswordError("tab\there1"), null);
  assert.equal(cs.localPasswordError("x".repeat(127)), null);
  assert.notEqual(cs.localPasswordError("x".repeat(128)), null);
  assert.notEqual(cs.localPasswordError(undefined), null);
  assert.notEqual(cs.localPasswordError(12345678), null);
  assert.ok(!cs.localPasswordError("Geheim1").includes("Geheim1"));
});

test("Rumpf → Befehl: Kennwort nur als Geheimnis mit Salz, nie in params", () => {
  const c = routes.buildCommand({ action: "create", name: " neu ", password: "Sommer2026!", groups: ["S-1-5-32-544"], mustChange: true, sid: "x", foo: 1 });
  assert.equal(c.type, "LOCALUSER_CREATE");
  assert.deepEqual(c.params, { name: "neu", groups: ["S-1-5-32-544"], mustChange: true });
  assert.equal(c.secrets.password, "Sommer2026!");
  assert.match(c.secrets.salt, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(routes.buildCommand({ action: "create", name: "neu", password: "Sommer2026!" }).secrets.salt, c.secrets.salt);
  assert.equal(JSON.stringify(c.params).includes("Sommer"), false);
  const p = routes.buildCommand({ action: "password", sid: `${M}-1001`, password: "Winter2026!" });
  assert.equal(p.type, "LOCALUSER_PASSWORD");
  assert.deepEqual(p.params, { sid: `${M}-1001` });
  // Fehler nennen das Kennwort nie.
  for (const body of [{ action: "password", sid: `${M}-1001`, password: "kurz7" }, { action: "password", sid: `${M}-1001`, password: "Zeile\nzwei!!" },
    { action: "enable", sid: `${M}-1001`, enabled: true, password: "Sommer2026!" }, { action: "create", name: "neu.", password: "Sommer2026!" },
    { action: "password", sid: `${M}-500`, password: "Sommer2026!" }]) {
    const r = routes.buildCommand(body);
    assert.ok(r.error, JSON.stringify(body));
    assert.equal(r.error.includes(body.password), false, r.error);
  }
  assert.equal(routes.buildCommand({ action: "create", name: "neu" }).error, cs.localPasswordError(undefined));
  assert.match(routes.buildCommand({ action: "drop" }).error, /Unbekannte Aktion/);
  assert.match(routes.buildCommand(null).error, /Unbekannte Aktion/);
  assert.deepEqual(routes.buildCommand({ action: "list" }), { type: "LOCALUSER_LIST", params: {}, secrets: null });
  assert.deepEqual(routes.buildCommand({ action: "group", sid: `${M}-1001`, group: "S-1-5-32-544", member: false }).params,
    { sid: `${M}-1001`, group: "S-1-5-32-544", member: false });
});

test("Verlaufstext nennt Konto und Aktion, nie ein Kennwort", () => {
  const c = routes.buildCommand({ action: "create", name: "neu", fullName: "Neu N", password: "Sommer2026!", groups: ["S-1-5-32-544"] });
  const t = routes.auditText(c.type, c.params);
  assert.match(t, /Lokalen Benutzer anlegen: neu \(Neu N\), Gruppen S-1-5-32-544/);
  assert.equal(t.includes("Sommer"), false);
  assert.match(routes.auditText("LOCALUSER_ENABLE", { sid: "S-1", enabled: false }), /^Sperren: S-1/);
  assert.match(routes.auditText("LOCALUSER_GROUP", { sid: "S-1", group: "S-1-5-32-544", member: false }), /Aus Gruppe entfernen/);
});

// Route mit Platzhaltern: Recht zuerst, Kennwort sofort aus dem Rumpf, nichts Geheimes in der Antwort.
function harness({ allowed = true, agentRow = null } = {}) {
  const handlers = {};
  const app = { post(p, ...h) { handlers[p] = h[h.length - 1]; } };
  const queries = [];
  const pool = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: /FROM rmm_agents/.test(sql) && agentRow ? [agentRow] : [] }; } };
  routes.register(app, {
    pool, logAudit: async () => {}, currentUser: () => "t@x",
    requirePermission: (req, res, perm) => { if (allowed && perm === "rmm.localusers.manage") return true; res.status(403).json({ error: "Keine Berechtigung" }); return false; },
  });
  const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, set() { return r; }, setHeader() {} }; return r; };
  return { handler: handlers["/api/agents/:id/localusers"], queries, res };
}
const req = (body) => ({ params: { id: "7" }, body, get: () => "", ip: "127.0.0.1", headers: {} });

test("POST /api/agents/:id/localusers: ohne Recht 403, nichts gelesen; Kennwort danach nicht mehr im Rumpf", async () => {
  const h = harness({ allowed: false });
  assert.equal(typeof h.handler, "function");
  const r = h.res();
  const q = req({ action: "password", sid: `${M}-1001`, password: "Sommer2026!" });
  await h.handler(q, r);
  assert.equal(r.code, 403);
  assert.deepEqual(h.queries, []);
  assert.equal("password" in q.body, false);
});

test("POST /api/agents/:id/localusers: ungültig 400 ohne Kennwort im Text; unbekanntes Gerät 404", async () => {
  const h = harness();
  let r = h.res();
  await h.handler(req({ action: "password", sid: `${M}-1001`, password: "kurz7" }), r);
  assert.equal(r.code, 400);
  assert.equal(JSON.stringify(r.body).includes("kurz7"), false);
  r = h.res();
  await h.handler(req({ action: "password", sid: `${M}-501`, password: "Sommer2026!" }), r);
  assert.equal(r.code, 400);
  assert.match(r.body.error, /Gastkonto/);
  assert.equal(JSON.stringify(r.body).includes("Sommer"), false);
  assert.deepEqual(h.queries, []);
  r = h.res();
  await h.handler(req({ action: "list" }), r);
  assert.equal(r.code, 404);
  assert.ok(h.queries.every((x) => !/INSERT|UPDATE/.test(x.sql)));
});

test("Zustellung: Kennwort geht als secrets mit, nie in params; danach verworfen", async () => {
  const secrets = { password: "Sommer2026!", salt: "abc" };
  const row = { id: "11111111-1111-4111-8111-111111111111", type: "LOCALUSER_PASSWORD", params: { sid: `${M}-1001` }, expires_at: new Date(),
    customer_id: 5, secret_params: encryptField(JSON.stringify(secrets), commandQueue.secretAad(5)) };
  const out = await commandQueue.deliveryForm({ query: async () => ({ rows: [] }) }, row);
  assert.deepEqual(out.secrets, secrets);
  assert.deepEqual(out.params, { sid: `${M}-1001` });
  const enable = await commandQueue.deliveryForm({ query: async () => ({ rows: [] }) }, { ...row, type: "LOCALUSER_ENABLE" });
  assert.equal(enable.secrets, undefined);
  const api = fs.readFileSync(path.join(__dirname, "rmm", "agent-api.js"), "utf8");
  assert.match(api, /const DISCARD_SECRETS_SQL = `UPDATE rmm_commands SET secret_params = '' WHERE id = ANY\(\$1::uuid\[\]\)/);
  assert.match(api, /secretsDiscardedOnDelivery\(c\.type\)\)\.map\(\(c\) => c\.id\);\n\s+if \(once\.length\) await pool\.query\(DISCARD_SECRETS_SQL, \[once\]\);\n\s+res\.json\(\{ commands \}\);/);
  // Abgelaufene Befehle verlieren ihre Geheimnisse (Abfrage beim Abruf und Minutenlauf).
  const { POLL_EXPIRE_SQL } = require("./rmm/agent-api");
  for (const sql of POLL_EXPIRE_SQL) assert.match(sql, /secret_params = ''/);
  assert.match(fs.readFileSync(path.join(__dirname, "rmm", "rmm-monitor.js"), "utf8"), /SET status = 'expired', finished_at = now\(\), secret_params = ''/);
});

test("Recht rmm.localusers.manage: im Katalog, nur Admins, in keiner rmm-*-Gruppe", () => {
  const catalog = fs.readFileSync(require.resolve("@emha/stack-core/stack-perms"), "utf8");
  assert.match(catalog, /key: "rmm\.localusers\.manage", label: "Lokale Benutzer verwalten"[^}]*standard: false/);
  const perms = require("./permissions");
  assert.equal(perms.permissionsFor(["admins"]).has("rmm.localusers.manage"), true);
  assert.equal(perms.permissionsFor(["rmm-admin"]).has("rmm.localusers.manage"), false);
  assert.equal(perms.permissionsFor(["rmm-operator"]).has("rmm.localusers.manage"), false);
  assert.ok(perms.ALL_PERMISSIONS.includes("rmm.localusers.manage"));
  // Vorlagen in settings: settings/test/roles-localusers.test.js.
});

test("Kundenkreis: Route nur für Unbeschränkte, vor der Pfad-Regel", () => {
  const { createScopeMap, REF_PATH } = require("./lib/scope-map");
  const rules = createScopeMap({ pool: { query: async () => ({ rows: [] }) } });
  const i = rules.findIndex((r) => r.path === "/api/agents/:id/localusers");
  assert.ok(i >= 0);
  assert.equal(rules[i].class, "nur-unbeschraenkt");
  assert.ok(i < rules.findIndex((r) => r.path === REF_PATH), "vor REF_PATH");
});

test("Unlesbarer JSON-Rumpf landet nicht im Protokoll", () => {
  const src = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  assert.match(src, /if \(err && err\.type === "entity\.parse\.failed"\) console\.error\("Unlesbarer Anfrage-Rumpf:", req\.method, req\.path\);/);
});

const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
test("Oberfläche: Werkzeug „Lokale Benutzer“ mit eigenem Recht, Kennwortfeld mit Auge/Kopieren, Rückfragen", () => {
  const ui = pub("rmm-localusers-ui.js");
  assert.match(ui, /RMM_TOOLS\.push\(\{ key: "lokale-benutzer", label: "Lokale Benutzer", group: "Zugriff", perm: "rmm\.localusers\.manage"/);
  assert.match(ui, /\/api\/agents\/\$\{agentId\}\/localusers/);
  assert.match(ui, /passwordInputHtml\(id, "password", ""\)/);
  assert.match(ui, /wirePasswordInputs\(form\)/);
  assert.match(ui, /stackDialog\.confirm/);
  assert.match(ui, /Ab Agent 2\.9/);
  assert.doesNotMatch(ui, /(?<!\.)\b(?:alert|confirm|prompt)\(|onclick=/);
  for (const a of ["list", "create", "password", "enable", "group"]) assert.ok(ui.includes(`action: "${a}"`), a);
  assert.match(pub("device-page-ui.js"), /\{ key: "lokale-benutzer", label: "Lokale Benutzer", group: "Zugriff" \}/);
  const html = pub("index.html");
  assert.match(html, /<script src="\/rmm-localusers-ui\.js\?v=__BUILD__"><\/script>/);
  assert.ok(html.indexOf("/rmm-tools-ui.js") < html.indexOf("/rmm-localusers-ui.js"), "nach rmm-tools-ui.js");
  // Benutzer-/Gruppenwerte vom Gerät laufen durch escapeHtml.
  // (In Rückfragen von stackDialog stehen Namen als Text, nicht als HTML.)
  assert.doesNotMatch(ui, /[>"]\s*\$\{(?:u|g)\.(?:name|fullName|sid)\}/);
});
