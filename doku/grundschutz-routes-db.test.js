// Grundschutz (Paket G2) über die ECHTEN Routen gegen eine Wegwerf-Datenbank: Soll-Vorgaben speichern
// (PUT /api/rmm/policies mit `rules`: Rechte, ablehnende Prüfung, Audit, Ebene bleibt mit Vorgaben,
// Entfernen), Lesen mit rmm.view und Kundenbindung (404 für den fremden Kunden), Nachweis-PDF und das
// Inventar mit Sicherheitsblock (Agent 2.8) über die Agent-API.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("grundschutz-routes-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const PDFDocument = require("pdfkit");
  const agentApi = require("./rmm/agent-api");
  const store = require("./lib/compliance-store");
  let db, server, base;
  const audit = [];
  const rulesChanged = [];
  const inventoried = [];
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);

  // Rechte wie server.js requirePermission: fehlt das Recht, 403. Die Rechte kommen im Test als Kopf.
  const perms = (req) => new Set(String(req.headers["x-test-perms"] || "").split(",").filter(Boolean));
  const requirePermission = (req, res, name) => {
    if (perms(req).has(name)) return true;
    res.status(403).json({ error: "Keine Berechtigung." });
    return false;
  };
  // Echte PDF-Erzeugung mit pdfkit, Standardschrift statt DejaVu (die liegt nur im Image).
  const pdf = {
    newDoc: () => {
      const doc = new PDFDocument({ size: "A4", margin: 40 });
      doc.registerFont("Body", "Helvetica");
      doc.registerFont("Body-Bold", "Helvetica-Bold");
      return doc;
    },
    headerBand: (doc, title, subtitle) => { doc.font("Body-Bold").fontSize(16).text(title); doc.font("Body").fontSize(9).text(subtitle); },
    footer: () => {},
    toBuffer: (doc) => new Promise((resolve) => { const chunks = []; doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); }),
    table: (doc, t) => { for (const r of t.rows) doc.font("Body").fontSize(8).text(r.cells.join(" | ")); },
    sectionHeading: (doc, h) => doc.font("Body-Bold").fontSize(12).text(h),
    margin: 40,
    colors: { text: "#111111", muted: "#666666", accent: "#333333", border: "#cccccc" },
  };

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (rq, rs, n) => Promise.resolve(h(rq, rs, n)).catch(n) : h)));
    });
    app.use(express.json());
    const deps = { pool: db.pool, requirePermission, logAudit: async (_db, entry) => { audit.push(entry); }, currentUser: () => "alice" };
    agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"), logAudit: deps.logAudit,
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
      onInventory: (agent) => inventoried.push(agent.id),
    });
    require("./rmm/policy-routes").register(app, { ...deps, onRulesChanged: (info) => rulesChanged.push(info) });
    require("./lib/compliance-routes").register(app, { ...deps, pdf });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    ids.A = (await q(`INSERT INTO customers (name) VALUES ('Alpha GmbH') RETURNING id`)).rows[0].id;
    ids.B = (await q(`INSERT INTO customers (name) VALUES ('Beta AG') RETURNING id`)).rows[0].id;
    ids.gA = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, 'PC-ALPHA', 'PC') RETURNING id`, [ids.A])).rows[0].id;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const call = async (method, path, { body, perm = "rmm.view,rmm.policies.edit", raw = false } = {}) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-test-perms": perm }, body: body ? JSON.stringify(body) : undefined });
    if (raw) return { status: r.status, headers: r.headers, buffer: Buffer.from(await r.arrayBuffer()) };
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const rulesOf = async (scope, col, value) => (await q(
    `SELECT r.kind, r.active, r.severity, r.config FROM rmm_policy_rules r JOIN rmm_policies p ON p.id = r.policy_id
      WHERE p.scope = $1 ${col ? `AND p.${col} = $2` : ""} ORDER BY r.kind`, col ? [scope, value] : [scope])).rows;

  async function enrolledAgent(customerId, gid) {
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [customerId, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: "PC-ALPHA", machineGuid: "guid-gs-1", smbiosUuid: "uuid-gs-1" }),
    });
    const e = await r.json();
    await q(`UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, general_device_id = $2 WHERE id = $1`, [e.agentId, gid]);
    return e;
  }

  test("Soll-Vorgaben speichern: nur mit Richtlinien-Schreibrecht, ablehnend geprüft, im Verlauf, Abgleich angestoßen", async () => {
    const rules = { forbidden_software: { active: true, severity: "high", config: { patterns: ["AnyDesk*"] } }, smb1_disabled: { active: true, severity: "high", config: {} } };
    assert.equal((await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules }, perm: "rmm.view" })).status, 403);
    const bad = await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules: { forbidden_software: { active: true, severity: "high", config: { patterns: ["x".repeat(201)] } } } } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /200 Zeichen/);
    assert.equal((await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules: { gibtsnicht: null } } })).status, 400);
    assert.equal((await rulesOf("customer", "customer_id", ids.A)).length, 0, "nichts gespeichert");

    const ok = await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.changed, 2);
    assert.deepEqual((await rulesOf("customer", "customer_id", ids.A)).map((r) => [r.kind, r.active, r.severity, r.config.patterns || null]),
      [["forbidden_software", true, "high", ["AnyDesk*"]], ["smb1_disabled", true, "high", null]]);
    const entry = audit[audit.length - 1];
    assert.equal(entry.customerId, ids.A);
    assert.match(entry.detail, /Soll-Vorgabe Verbotene Software: geerbt → an, hoch \(Verbotene Software: AnyDesk\*\)/);
    assert.deepEqual(rulesChanged[rulesChanged.length - 1], { scope: "customer", customerId: ids.A, actor: "alice" });

    // Gleich noch einmal: nichts geändert, kein Verlauf, kein Abgleich.
    const n = rulesChanged.length;
    assert.equal((await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules } })).body.changed, 0);
    assert.equal(rulesChanged.length, n);
  });

  test("Ebene mit Vorgaben bleibt ohne Einstellungen stehen; ohne `rules` bleiben die Vorgaben; Entfernen räumt beides", async () => {
    assert.equal((await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {} } })).status, 200);
    assert.equal((await rulesOf("customer", "customer_id", ids.A)).length, 2, "ohne rules unberührt, Zeile bleibt");
    const list = await call("GET", `/api/rmm/policies?customerId=${ids.A}`);
    const row = list.body.items.find((p) => p.scope === "customer");
    assert.equal(row.rules.length, 2);
    assert.ok(list.body.ruleKinds.forbidden_software.fields.patterns);
    assert.ok(list.body.ruleTemplates.grundschutz.rules.forbidden_software);
    assert.equal(list.body.severityLabels.high, "hoch");
    const off = await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: ids.A, settings: {}, rules: {} } });
    assert.equal(off.status, 200);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [ids.A])).rows[0].n, 0);
    assert.match(audit[audit.length - 1].detail, /Soll-Vorgabe SMBv1 aus: an, hoch \(SMBv1 aus\) → geerbt/);
    // Global: Vorgaben an der globalen Ebene, die Zeile bleibt immer.
    const g = await call("PUT", "/api/rmm/policies", { body: { scope: "global", settings: {}, rules: { disk_encryption: { active: true, severity: "high", config: {} } } } });
    assert.equal(g.status, 200);
    assert.equal((await rulesOf("global")).length, 1);
    assert.equal((await call("PUT", "/api/rmm/policies", { body: { scope: "customer", customerId: 999999, settings: {}, rules: {} } })).status, 404);
  });

  test("Lesen: rmm.view nötig, Kundenbindung in SQL (404 für den fremden Kunden), Kennungen geprüft", async () => {
    const e = await enrolledAgent(ids.A, ids.gA);
    ids.aA = e.agentId;
    await store.evaluate(db.pool, { log: null });
    assert.equal((await call("GET", `/api/rmm/customers/${ids.A}/grundschutz`, { perm: "" })).status, 403);
    const c = await call("GET", `/api/rmm/customers/${ids.A}/grundschutz`);
    assert.equal(c.status, 200);
    assert.equal(c.body.customer.name, "Alpha GmbH");
    assert.equal(c.body.available, true);
    assert.equal((await call("GET", `/api/rmm/customers/abc/grundschutz`)).status, 400);
    assert.equal((await call("GET", `/api/rmm/customers/999999/grundschutz`)).status, 404);
    const d = await call("GET", `/api/rmm/customers/${ids.A}/grundschutz/agents/${ids.aA}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.items[0].kind, "disk_encryption");
    assert.equal((await call("GET", `/api/rmm/customers/${ids.B}/grundschutz/agents/${ids.aA}`)).status, 404, "Agent eines anderen Kunden");
    assert.equal((await call("GET", `/api/rmm/customers/${ids.A}/grundschutz/agents/${ids.aA}`, { perm: "" })).status, 403);
    assert.equal((await call("GET", "/api/rmm/grundschutz/overview")).status, 200);
    assert.equal((await call("GET", "/api/rmm/grundschutz/overview", { perm: "" })).status, 403);
  });

  test("Nachweis-PDF: echte PDF-Datei mit Dateiname, im Verlauf; ohne Recht 403, fremder/leerer Kunde 404/409", async () => {
    assert.equal((await call("GET", `/api/rmm/customers/${ids.A}/grundschutz.pdf`, { perm: "", raw: true })).status, 403);
    const r = await call("GET", `/api/rmm/customers/${ids.A}/grundschutz.pdf`, { raw: true });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    assert.match(r.headers.get("content-disposition"), /Grundschutz_Alpha_GmbH_\d{4}-\d{2}-\d{2}\.pdf/);
    assert.equal(r.buffer.subarray(0, 5).toString(), "%PDF-");
    assert.ok(r.buffer.length > 1000);
    assert.equal(audit[audit.length - 1].action, "export");
    assert.match(audit[audit.length - 1].detail, /^Grundschutz-Nachweis PDF/);
    assert.equal((await call("GET", `/api/rmm/customers/999999/grundschutz.pdf`, { raw: true })).status, 404);
    assert.equal((await call("GET", `/api/rmm/customers/${ids.B}/grundschutz.pdf`, { raw: true })).status, 409, "ohne Gerät mit Vorgabe nichts nachzuweisen");
  });

  test("Inventar mit Sicherheitsblock: bereinigt gespeichert, Abgleich angestoßen, ohne Block bleibt der Stand", async () => {
    const e = await q(`SELECT credential_hash FROM rmm_agents WHERE id = $1`, [ids.aA]);
    assert.ok(e.rows.length);
    // Das Credential kennt nur der Agent selbst — hier über eine neue Anmeldung desselben Rechners.
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p2', $2)`, [ids.A, agentApi.sha256(token)]);
    const en = await (await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: "PC-SEC", machineGuid: "guid-gs-2", smbiosUuid: "uuid-gs-2" }),
    })).json();
    await q(`UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL WHERE id = $1`, [en.agentId]);
    const send = (body) => fetch(`${base}/api/agent/v1/inventory`, { method: "POST", headers: { authorization: `Bearer ${en.credential}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const before = inventoried.length;
    const r = await send({ scriptVersion: 3, server: { hostname: "PC-SEC", os: "Windows 11 Pro" }, security: {
      local_admins: ["PC-SEC\\Administrator", "PC-SEC\\max"], rdp_enabled: true, rdp_nla: false, smb1_enabled: false,
      defender_tamper_protection: true, firewall_profiles: { domain: true, private: true, public: true }, screen_lock_minutes: 10,
      collected_at: new Date(Date.now() - 60000).toISOString(), password: "nie speichern",
    } });
    assert.equal(r.status, 200);
    const row = (await q(`SELECT data, collected_at FROM rmm_device_security WHERE agent_id = $1`, [en.agentId])).rows[0];
    assert.deepEqual(row.data.local_admins, ["PC-SEC\\Administrator", "PC-SEC\\max"]);
    assert.equal(row.data.rdp_nla, false);
    assert.equal(row.data.password, undefined);
    assert.ok(row.collected_at);
    assert.equal(inventoried.length, before + 1);
    assert.equal(inventoried[inventoried.length - 1], en.agentId);
    // Ein Inventar ohne Block (alter Agent) lässt den Stand stehen; ein kaputter Block kostet das Inventar nicht.
    assert.equal((await send({ scriptVersion: 3, server: { hostname: "PC-SEC" } })).status, 200);
    assert.equal((await send({ scriptVersion: 3, server: { hostname: "PC-SEC" }, security: "kaputt" })).status, 200);
    assert.equal((await q(`SELECT data FROM rmm_device_security WHERE agent_id = $1`, [en.agentId])).rows[0].data.rdp_enabled, true);
  });

  // Paket H4: der gebaute Agent 2.8 (agent/README.md §2.8 „Grundschutz-Felder“, SecurityParseTests) schickt das
  // Vollinventar (ExportRoot) mit dem Block `security` — Feldnamen identisch, null je Feld, Zeit mit Millisekunden.
  test("Agent 2.8: Beispiel-Upload nach der Feldtabelle des Agenten wird bewertet — Abweichungen, null je Feld, dann alles erfüllt", async () => {
    const compliance = require("./lib/compliance");
    const C28 = (await q(`INSERT INTO customers (name) VALUES ('Agent28 KG') RETURNING id`)).rows[0].id;
    const g28 = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, 'PC-28', 'PC') RETURNING id`, [C28])).rows[0].id;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p28', $2)`, [C28, agentApi.sha256(token)]);
    const en = await (await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: "PC-28", machineGuid: "guid-28", smbiosUuid: "uuid-28" }),
    })).json();
    await q(`UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, general_device_id = $2, agent_version = '2.8.0' WHERE id = $1`, [en.agentId, g28]);
    const v = compliance.validateRules({
      smb1_disabled: { active: true, severity: "high", config: { applies_to: "all" } },
      rdp_disabled_or_nla: { active: true, severity: "high", config: { applies_to: "all" } },
      local_admins_allowlist: { active: true, severity: "high", config: { allowed: ["Administrator", "MUSTER\\Domänen-Admins"], applies_to: "all" } },
      screen_lock_max_minutes: { active: true, severity: "medium", config: { minutes: 15, applies_to: "all" } },
      defender_tamper_protection: { active: true, severity: "medium", config: { applies_to: "all" } },
      firewall_all_profiles: { active: true, severity: "high", config: { applies_to: "all" } },
    });
    assert.equal(v.error, undefined);
    const pid = (await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{}'::jsonb) RETURNING id`, [C28])).rows[0].id;
    for (const [kind, r] of Object.entries(v.rules)) {
      await q(`INSERT INTO rmm_policy_rules (policy_id, kind, config, severity, active) VALUES ($1, $2, $3, $4, $5)`, [pid, kind, JSON.stringify(r.config), r.severity, r.active]);
    }
    // Zeitformat des Agenten: yyyy-MM-ddTHH:mm:ss.fffZ (SecurityCollector.cs).
    const at = new Date(Date.now() - 5 * 60000).toISOString();
    const exportRoot = (security) => ({
      scriptVersion: 3,
      collector: { version: "2.8.0", collectedAt: at, ranAsAdmin: true, modules: [{ name: "Grundschutz", status: "ok", detail: "", items: 7 }] },
      server: { hostname: "PC-28", domain: "MUSTER", os: "Windows 11 Pro", ipAddresses: [], macAddresses: [], manufacturer: "", model: "", serialNumber: "", roles: [], deviceType: "Desktop", machineGuid: "guid-28", smbiosUuid: "uuid-28", adObjectGuid: "" },
      network: { dns: "", gateway: "", ipRangeHint: "" }, users: [], computers: [], vms: [], printers: [], dhcpReservations: [], dnsRecords: [],
      security,
    });
    const upload = async (security) => {
      const r = await fetch(`${base}/api/agent/v1/inventory`, { method: "POST", headers: { authorization: `Bearer ${en.credential}`, "content-type": "application/json" }, body: JSON.stringify(exportRoot(security)) });
      assert.equal(r.status, 200);
      await store.evaluate(db.pool, { agentIds: [en.agentId], emit: false, log: null });
      const d = await store.deviceCompliance(db.pool, { agentId: en.agentId, customerId: C28 });
      return Object.fromEntries(d.items.map((it) => [it.kind, it]));
    };

    // 1. Lücken: RDP an ohne NLA, Firewall Öffentlich aus, Bildschirmsperre 30 min, ein gelöschtes Konto (SID) bei den Admins.
    let s = await upload({
      local_admins: ["Administrator", "MUSTER\\Domänen-Admins", "S-1-5-21-1-2-3-1107"], rdp_enabled: true, rdp_nla: false, smb1_enabled: false,
      defender_tamper_protection: true, firewall_profiles: { domain: true, private: true, public: false }, screen_lock_minutes: 30, collected_at: at,
    });
    assert.equal(s.smb1_disabled.state, "ok");
    assert.equal(s.rdp_disabled_or_nla.state, "deviation");
    assert.equal(s.local_admins_allowlist.state, "deviation");
    assert.match(s.local_admins_allowlist.detail.text, /S-1-5-21-1-2-3-1107/);
    assert.equal(s.screen_lock_max_minutes.state, "deviation");
    assert.match(s.screen_lock_max_minutes.detail.text, /nach 30 Minuten \(erlaubt: 15\)/);
    assert.equal(s.firewall_all_profiles.state, "deviation");
    assert.match(s.firewall_all_profiles.detail.text, /Öffentlich/);
    assert.equal(s.defender_tamper_protection.state, "ok");
    for (const it of Object.values(s)) assert.notEqual(it.detail && it.detail.hint, "agent28", `${it.kind}: kein „ab Agent 2.8“ mehr`);

    // 2. Null je Feld: Bildschirmsperre null = keine Vorgabe (Abweichung); SMBv1 null = nicht ermittelbar;
    //    Manipulationsschutz null = kein Defender (unbekannt); Firewall-Objekt null = Ersatzquelle oder unbekannt.
    s = await upload({
      local_admins: ["Administrator"], rdp_enabled: false, rdp_nla: null, smb1_enabled: null, defender_tamper_protection: null,
      firewall_profiles: null, screen_lock_minutes: null, collected_at: at,
    });
    assert.equal(s.screen_lock_max_minutes.state, "deviation");
    assert.match(s.screen_lock_max_minutes.detail.text, /Keine Bildschirmsperre vorgegeben/);
    assert.equal(s.smb1_disabled.state, "unknown");
    assert.match(s.smb1_disabled.detail.text, /nicht ermitteln/);
    assert.equal(s.defender_tamper_protection.state, "unknown");
    assert.equal(s.rdp_disabled_or_nla.state, "ok", "RDP aus — NLA egal");
    assert.equal(s.local_admins_allowlist.state, "ok");

    // 3. Genau der Block aus dem Test des Agenten (Security_block_serializes_with_the_agreed_field_names), nur mit Sperre.
    s = await upload({
      local_admins: ["Administrator"], rdp_enabled: false, rdp_nla: true, smb1_enabled: false, defender_tamper_protection: null,
      firewall_profiles: { domain: true, private: true, public: true }, screen_lock_minutes: 10, collected_at: at,
    });
    for (const kind of ["smb1_disabled", "rdp_disabled_or_nla", "local_admins_allowlist", "screen_lock_max_minutes", "firewall_all_profiles"]) {
      assert.equal(s[kind].state, "ok", kind);
    }
    const row = (await q(`SELECT data, collected_at FROM rmm_device_security WHERE agent_id = $1`, [en.agentId])).rows[0];
    assert.deepEqual(Object.keys(row.data).sort(), ["defender_tamper_protection", "firewall_profiles", "local_admins", "rdp_enabled", "rdp_nla", "screen_lock_minutes", "smb1_enabled"]);
    assert.equal(new Date(row.collected_at).toISOString(), at, "Erhebungszeit des Agenten in eigener Spalte");
  });
}
