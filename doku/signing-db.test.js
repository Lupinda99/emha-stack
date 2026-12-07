// Signierte RMM-Befehle (Paket H2) über die ECHTEN Routen und eine Wegwerf-Datenbank: Schlüssel
// registrieren (simulierter Authenticator, P-256), Vertrauensliste exportieren/signieren/hochladen,
// Agent-Route mit ETag, Heartbeat-Felder, Tor je Modus (aus/warnen/erzwingen), Versionsmatrix,
// awaiting_signature → Signatur → Zustellung mit genau der Prüfung des Agenten, Ablauf nach 5 Minuten,
// Abbruch, Skriptversionen, Automatik-Sperre, Attention, Ergebnisfeld des Agenten, Bedenkzeit.
// Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("signing-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  // Geheime Skriptparameter (CMD-Regel, Review Welle H) werden verschlüsselt eingereiht.
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const signing = require("./lib/signing");
  const V = require("./lib/webauthn-verify");
  const commandQueue = require("./rmm/command-queue");
  const rmmHold = require("./lib/rmm-hold");

  const RP = "example.test";
  const ORIGIN = `https://doku.${RP}`;
  const release = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const RELEASE_PEM = release.publicKey.export({ type: "spki", format: "pem" });
  const ALICE = "alice@example.test";
  const BOB = "bob@example.test";

  let db, server, base;
  const audit = [];
  const logAudit = async (_db, entry) => { audit.push(entry); };

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    // Wie server.js: Ablehnungen in async-Routen gehen an die Fehlerbehandlung (sonst hängt die Anfrage).
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) => original(routePath, ...handlers.map((h) =>
        (typeof h === "function" && h.length < 4 ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    const deps = {
      pool: db.pool, logAudit, express,
      currentUser: (req) => req.get("x-user") || ALICE,
      hasPermission: () => true,
      requirePermission: (req, res, perm) => {
        if (String(req.get("x-deny") || "").split(",").includes(perm)) { res.status(403).json({ error: "Recht fehlt", permission: perm }); return false; }
        return true;
      },
      isAdminReq: (req) => req.get("x-admin") === "1",
    };
    agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"), logAudit,
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    require("./rmm/signing-routes").register(app, {
      ...deps,
      commandForClient: async (id) => (await db.pool.query(`SELECT id, status, signed_by, signature_kid FROM rmm_commands WHERE id = $1`, [id])).rows[0],
      waitForCommand: async () => {},
    });
    require("./rmm/scripts-routes").register(app, deps);
    require("./rmm/policy-routes").register(app, deps);
    require("./rmm/agent-lifecycle").register(app, deps);
    signing.configure({ domain: RP, baseUrl: ORIGIN, releasePem: RELEASE_PEM, brandName: "Muster" });
    rmmHold.configure({ logAudit, pool: db.pool, notify: async () => ({ ok: true }) });
    app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
      console.error("Route-Fehler im Test:", err);
      res.status(500).json({ error: `interner Fehler: ${err.message}` });
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  async function call(method, path, body, { user = ALICE, admin = false, deny = "", headers = {} } = {}) {
    const r = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "x-user": user, ...(admin ? { "x-admin": "1" } : {}), ...(deny ? { "x-deny": deny } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: r.status, body: json, headers: r.headers };
  }
  const bearer = (cred, path, { method = "GET", body, headers = {} } = {}) => fetch(base + path, {
    method, headers: { authorization: `Bearer ${cred}`, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined,
  });

  // --- Authenticator (Software, P-256) -------------------------------------------------------------
  const sha = (b) => crypto.createHash("sha256").update(b).digest();
  function head(major, n) {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
  }
  function cbor(v) {
    if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
    if (typeof v === "string") { const b = Buffer.from(v, "utf8"); return Buffer.concat([head(3, b.length), b]); }
    if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
    if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
    throw new Error("cbor");
  }
  function authenticator() {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    return { privateKey, x: Buffer.from(jwk.x, "base64url"), y: Buffer.from(jwk.y, "base64url"), credId: crypto.randomBytes(32), counter: 0 };
  }
  async function registerKey(user, name, auth, { admin = false } = {}) {
    const opt = await call("POST", "/api/rmm/signing-keys/registration", {}, { user, admin });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opt.body.publicKey.challenge, origin: ORIGIN, crossOrigin: false }));
    const credLen = Buffer.alloc(2); credLen.writeUInt16BE(auth.credId.length);
    const authData = Buffer.concat([sha(Buffer.from(RP)), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), credLen, auth.credId,
      cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, auth.x], [-3, auth.y]]))]);
    const att = cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return call("POST", "/api/rmm/signing-keys", {
      name, clientDataJSON: clientData.toString("base64url"), attestationObject: att.toString("base64url"), rawId: auth.credId.toString("base64url"),
    }, { user, admin });
  }
  function sign(auth, payload, o = {}) {
    auth.counter += 1;
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: sha(Buffer.from(payload, "utf8")).toString("base64url"), origin: o.origin ?? ORIGIN, crossOrigin: false }));
    const count = Buffer.alloc(4); count.writeUInt32BE(o.counter ?? auth.counter);
    const authData = Buffer.concat([sha(Buffer.from(o.rpId ?? RP)), Buffer.from([o.flags ?? 0x05]), count]);
    const der = crypto.sign("sha256", Buffer.concat([authData, sha(clientData)]), { key: auth.privateKey, dsaEncoding: "der" });
    return { v: 1, kid: auth.credId.toString("base64url"), payload, client_data: clientData.toString("base64url"), authenticator_data: authData.toString("base64url"), signature: der.toString("base64url") };
  }
  function signList(list, encoding = "der", key = release.privateKey) {
    return { trustlist: list, sig: crypto.sign("sha256", Buffer.from(V.canonicalize(list), "utf8"), { key, dsaEncoding: encoding }).toString("base64"), signed_at: new Date().toISOString() };
  }
  async function exportList() {
    const r = await call("GET", "/api/rmm/signing-keys/trustlist.json", null, { admin: true });
    assert.equal(r.status, 200);
    return r.body;
  }
  async function publishList() {
    const r = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(await exportList()) }, { admin: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }

  // --- Kunden, Agenten, Richtlinien ------------------------------------------------------------------
  let seq = 0;
  async function customer(name) {
    return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
  }
  async function agent(customerId, { version = "2.8.0", os = "Microsoft Windows 11 Pro", role = "" } = {}) {
    seq += 1;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, $2, $3)`, [customerId, `p${seq}`, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: `SIG-${seq}`, machineGuid: `{6c1f2d4e-9a3b-4c5d-8e7f-${String(seq).padStart(12, "0")}}`, smbiosUuid: `uuid-s-${seq}` }),
    });
    const e = await r.json();
    const row = (await q(
      `UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, service_mode = true, agent_version = $2, os = $3, role = $4
        WHERE id = $1 RETURNING *`, [e.agentId, version, os, role])).rows[0];
    return { ...row, credential: e.credential };
  }
  async function setMode(scope, mode, ref = {}) {
    await q(`DELETE FROM rmm_policies WHERE scope = $1 AND COALESCE(customer_id, 0) = $2`, [scope, ref.customerId || 0]);
    if (mode) {
      await q(`INSERT INTO rmm_policies (scope, customer_id, settings, updated_by) VALUES ($1, $2, $3::jsonb, 'test')`,
        [scope, ref.customerId || null, JSON.stringify({ signedCommands: mode })]);
    }
  }
  const ctx = (user = ALICE) => ({ user, capable: true });
  const PS = { command: "Get-Service | Select-Object -First 3", timeoutSeconds: 120 };

  // Gemeinsame Fixtures: zwei Schlüssel bei Alice (Zweitschlüssel), einer bei Bob.
  const aliceMain = authenticator();
  const aliceSpare = authenticator();
  const bobKey = authenticator();

  test("Migration 069: Skriptversion nur in den Signaturspalten änderbar", async () => {
    const s = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ('Trigger-Probe', 'powershell') RETURNING id`)).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'exit 0', 'x') RETURNING id`, [s])).rows[0].id;
    await q(`UPDATE rmm_script_versions SET signature = '{"v":1}'::jsonb, signature_kid = 'k', signed_by = 'u', signed_at = now() WHERE id = $1`, [v]);
    await assert.rejects(q(`UPDATE rmm_script_versions SET body = 'exit 1' WHERE id = $1`, [v]), /unveränderlich/);
    await assert.rejects(q(`UPDATE rmm_script_versions SET note = 'x', signature = NULL WHERE id = $1`, [v]), /unveränderlich/);
  });

  test("Schlüssel registrieren: Challenge einmalig und an den Benutzer gebunden, Name Pflicht, doppelt → 409", async () => {
    const r = await registerKey(ALICE, "Arbeitsplatz (Windows Hello)", aliceMain);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.key.kid, aliceMain.credId.toString("base64url"));
    const row = (await q(`SELECT * FROM rmm_signing_keys WHERE kid = $1`, [r.body.key.kid])).rows[0];
    assert.equal(row.username, ALICE);
    assert.equal(Buffer.from(row.spki, "base64").length, 91);
    assert.ok(audit.some((a) => a.action === "signing-key-added" && !String(a.detail).includes(row.spki)));
    // dieselbe Credential-ID noch einmal
    const twice = await registerKey(ALICE, "Noch einmal", aliceMain);
    assert.equal(twice.status, 409);
    // Challenge von Alice, Abschluss als Bob → abgelehnt; danach ist die Challenge verbraucht
    const opt = await call("POST", "/api/rmm/signing-keys/registration", {}, { user: ALICE });
    const tmp = authenticator();
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opt.body.publicKey.challenge, origin: ORIGIN, crossOrigin: false }));
    const finish = (user) => call("POST", "/api/rmm/signing-keys", { name: "X", clientDataJSON: clientData.toString("base64url"), attestationObject: "AAAA", rawId: tmp.credId.toString("base64url") }, { user });
    assert.match((await finish(BOB)).body.error, /abgelaufen oder unbekannt/);
    assert.match((await finish(ALICE)).body.error, /abgelaufen oder unbekannt/, "einmal genommen, nie wieder");
    assert.equal((await call("POST", "/api/rmm/signing-keys", { name: "", clientDataJSON: "AA", attestationObject: "AA" })).status, 400);
    assert.equal((await registerKey(ALICE, "Ersatzschlüssel im Tresor", aliceSpare)).status, 200);
    assert.equal((await registerKey(BOB, "Notebook", bobKey, { admin: false })).status, 200);
    assert.equal((await call("POST", "/api/rmm/signing-keys/registration", {}, { deny: "rmm.script.run" })).status, 403);
  });

  test("Übersicht: eigene Schlüssel, Admin sieht alle; noch nicht in der Vertrauensliste", async () => {
    const own = await call("GET", "/api/rmm/signing-keys", null, { user: BOB });
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.keys.map((k) => k.username), [BOB]);
    assert.equal(own.body.keys[0].trustlist, "missing");
    assert.equal(own.body.trustlist.present, false);
    assert.equal(own.body.usable, 0);
    assert.equal(own.body.keys[0].spki, undefined, "kein Schlüsselmaterial in der Übersicht");
    const all = await call("GET", "/api/rmm/signing-keys", null, { admin: true });
    assert.equal(all.body.keys.length, 3);
    assert.equal(all.body.trustlist.missing, 3);
  });

  test("Vertrauensliste: Export nur für Admins; Signatur, unbekannte kid, falsche rp_id, Rückspiel werden abgelehnt", async () => {
    assert.equal((await call("GET", "/api/rmm/signing-keys/trustlist.json")).status, 403);
    const list = await exportList();
    assert.equal(list.v, 1);
    assert.equal(list.rp_id, RP);
    assert.equal(list.keys.length, 3);
    assert.ok(list.keys.every((k) => k.alg === "ES256" && k.revoked_at === null));
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list) })).status, 403, "Upload nur Admin");
    const wrongKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list, "der", wrongKey) }, { admin: true })).body.error, /Release-Schlüssel/);
    const foreign = { ...list, keys: [...list.keys, { ...list.keys[0], kid: crypto.randomBytes(32).toString("base64url") }] };
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(foreign) }, { admin: true })).body.error, /unbekannte kid/);
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList({ ...list, rp_id: "andere.test" }) }, { admin: true })).body.error, /rp_id/);
    // gültig (P1363 wie sign-release.mjs geht auch)
    const ok = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list, "ieee-p1363") }, { admin: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.active, 3);
    assert.match(ok.body.etag, /^"[0-9a-f]{32}"$/);
    assert.ok(audit.some((a) => a.action === "trustlist-uploaded"));
    const older = { ...list, generated_at: new Date(Date.parse(list.generated_at) - 60000).toISOString() };
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(older) }, { admin: true })).status, 409);
    // dieselbe Liste noch einmal: unverändert
    const again = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list, "ieee-p1363") }, { admin: true });
    assert.equal(again.status, 200);
    // gespeicherte Zeile ist unveränderlich
    await assert.rejects(q(`UPDATE rmm_trustlist SET sig = 'x'`), /unveränderlich/);
  });

  test("Agent: Vertrauensliste mit ETag (304), Heartbeat nennt agentId, customerId, trustlistEtag", async () => {
    const c = await customer("Signatur Agent GmbH");
    const a = await agent(c);
    const r = await bearer(a.credential, "/api/agent/v1/trustlist");
    assert.equal(r.status, 200);
    const etag = r.headers.get("etag");
    assert.match(etag, /^"[0-9a-f]{32}"$/);
    const body = await r.json();
    assert.equal(V.verifyTrustlist(body, RELEASE_PEM).ok, true, "der Agent prüft die gelieferte Liste selbst");
    assert.equal((await bearer(a.credential, "/api/agent/v1/trustlist", { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await bearer("emha_falsch", "/api/agent/v1/trustlist")).status, 401);
    const hb = await (await bearer(a.credential, "/api/agent/v1/heartbeat", { method: "POST", body: { agentVersion: "2.8.0", serviceMode: true } })).json();
    assert.equal(hb.agentId, a.id);
    assert.equal(hb.customerId, c);
    assert.equal(hb.trustlistEtag, etag);
    assert.equal(hb.policy.signedCommands, "off");
  });

  test("Richtlinie: „erzwingen“ nur mit mindestens zwei aktiven Schlüsseln in der Liste", async () => {
    const c = await customer("Erzwingen Probe");
    // Liste ohne Alices Zweitschlüssel und ohne Bob: nur 1 aktiver
    const list = await exportList();
    const kidSpare = aliceSpare.credId.toString("base64url");
    const kidBob = bobKey.credId.toString("base64url");
    await q(`UPDATE rmm_signing_keys SET revoked_at = now() WHERE kid = ANY($1::text[])`, [[kidSpare, kidBob]]);
    const one = await exportList();
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(one) }, { admin: true })).status, 200);
    const refused = await call("PUT", "/api/rmm/policies", { scope: "customer", customerId: c, settings: { signedCommands: "enforce" } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /mindestens zwei aktive Schlüssel/);
    assert.equal(refused.body.activeKeys, 1);
    // zurück: beide wieder aktiv (nur für den Test — echte Widerrufe sind endgültig), neue Liste
    await q(`UPDATE rmm_signing_keys SET revoked_at = NULL WHERE kid = ANY($1::text[])`, [[kidSpare, kidBob]]);
    const three = { ...list, generated_at: new Date().toISOString() };
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(three) }, { admin: true })).status, 200);
    const ok = await call("PUT", "/api/rmm/policies", { scope: "customer", customerId: c, settings: { signedCommands: "enforce" } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await call("PUT", "/api/rmm/policies", { scope: "customer", customerId: c, settings: { signedCommands: "warn" } })).status, 200);
  });

  test("Modus aus: wie bisher — kein Warten, keine Signatur, Pflicht trotzdem vermerkt", async () => {
    const c = await customer("Modus Aus");
    const a = await agent(c);
    const out = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx() });
    assert.ok(out.id && !out.awaitingSignature, JSON.stringify(out));
    const row = (await q(`SELECT status, signature_required, signature_mode FROM rmm_commands WHERE id = $1`, [out.id])).rows[0];
    assert.deepEqual(row, { status: "queued", signature_required: true, signature_mode: "off" });
  });

  test("Modus warnen: ohne Schlüssel/ohne Signierweg unsigniert mit Hinweis, Automatik still, Agent < 2.8 unsigniert", async () => {
    const c = await customer("Modus Warnen");
    await setMode("customer", "warn", { customerId: c });
    const a = await agent(c);
    const noKey = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: "carol@example.test", signing: ctx("carol@example.test") });
    assert.match(noKey.signatureNotice, /keinen Signierschlüssel/);
    const noWay = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: { user: ALICE, capable: false } });
    assert.match(noWay.signatureNotice, /kann nicht signieren/);
    const auto = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: "system", source: "job" });
    assert.ok(auto.id && !auto.signatureNotice);
    const old = await agent(c, { version: "2.7.4" });
    const o = await commandQueue.enqueue(db.pool, { agent: old, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx() });
    assert.match(o.signatureNotice, /2\.8/);
    // nicht pflichtig: kein Hinweis, keine Pflicht
    const inv = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_INVENTORY", params: {}, createdBy: ALICE, signing: ctx() });
    assert.equal((await q(`SELECT signature_required FROM rmm_commands WHERE id = $1`, [inv.id])).rows[0].signature_required, false);
  });

  let flowCustomer, flowAgent, signedCommandId;
  test("Signieren: awaiting_signature → nicht zustellbar → Signatur geprüft → zugestellt mit Signatur, die der Agent annimmt", async () => {
    flowCustomer = await customer("Signierfluss GmbH");
    await setMode("customer", "warn", { customerId: flowCustomer });
    flowAgent = await agent(flowCustomer);
    const out = await commandQueue.enqueue(db.pool, { agent: flowAgent, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx(), logAudit });
    assert.equal(out.awaitingSignature, true, JSON.stringify(out));
    assert.deepEqual(out.signing.allowCredentials.sort(), [aliceMain.credId.toString("base64url"), aliceSpare.credId.toString("base64url")].sort());
    assert.equal(out.signing.rpId, RP);
    const p = JSON.parse(out.signing.payload);
    assert.equal(p.command_id, out.id);
    assert.equal(p.agent_id, flowAgent.id);
    assert.equal(p.machine_guid, V.normalizeGuid(flowAgent.machine_guid));
    // Startfenster (PowerShell: Zeitlimit 120 s + 10 min) plus 5 min Signierfenster; genau das expires_at des Befehls.
    const dbRow = (await q(`SELECT expires_at FROM rmm_commands WHERE id = $1`, [out.id])).rows[0];
    assert.equal(p.expires_at, new Date(dbRow.expires_at).toISOString());
    assert.ok(Date.parse(p.expires_at) - Date.parse(p.not_before) >= (12 + 5) * 60000 - 2000, "Startfenster + 5 min Signierfenster");
    // nicht zustellbar
    const none = await (await bearer(flowAgent.credential, "/api/agent/v1/commands")).json();
    assert.equal(none.commands.length, 0);
    // Bob darf Alices Befehl nicht signieren
    assert.equal((await call("POST", `/api/commands/${out.id}/signature`, { signature: sign(bobKey, out.signing.payload) }, { user: BOB })).status, 403);
    // Recht des Befehlstyps
    assert.equal((await call("POST", `/api/commands/${out.id}/signature`, { signature: sign(aliceMain, out.signing.payload) }, { deny: "rmm.terminal.powershell" })).status, 403);
    const ok = await call("POST", `/api/commands/${out.id}/signature`, { signature: sign(aliceMain, out.signing.payload) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, "queued");
    assert.equal(ok.body.signed_by, ALICE);
    assert.ok(audit.some((a) => a.action === "command-signed"));
    signedCommandId = out.id;
    const got = await (await bearer(flowAgent.credential, "/api/agent/v1/commands")).json();
    assert.equal(got.commands.length, 1);
    const delivered = got.commands[0];
    assert.equal(delivered.signature.kid, aliceMain.credId.toString("base64url"));
    // Genau die Prüfung des Agenten: Liste vom Agent-Endpunkt, Identität aus dem Heartbeat, Origin = doku-Host.
    const list = await (await bearer(flowAgent.credential, "/api/agent/v1/trustlist")).json();
    const trust = V.verifyTrustlist(list, RELEASE_PEM).list;
    const check = V.verifyCommand(delivered, { agentId: flowAgent.id, customerId: flowCustomer, machineGuid: flowAgent.machine_guid }, trust, new Date(), { originHost: `doku.${RP}` });
    assert.equal(check.cls, "ok", check.reason);
    // zweite Annahme derselben Signatur: Befehl wartet nicht mehr
    assert.equal((await call("POST", `/api/commands/${out.id}/signature`, { signature: sign(aliceMain, out.signing.payload) })).status, 409);
  });

  test("Signatur abgelehnt: falsche Nutzlast, fremder Origin, ohne UV, falscher Schlüssel — Verlauf ohne Schlüsselmaterial", async () => {
    const make = () => commandQueue.enqueue(db.pool, { agent: flowAgent, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: ALICE, signing: ctx() });
    const a1 = await make();
    const bad = async (sig, cls) => {
      const r = await call("POST", `/api/commands/${a1.id}/signature`, { signature: sig });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.cls, cls);
    };
    await bad(sign(aliceMain, a1.signing.payload.replace('"v":1', '"v":1 ')), "mismatch");
    await bad(sign(aliceMain, a1.signing.payload, { origin: `https://kunde.sites.${RP}` }), "invalid");
    await bad(sign(aliceMain, a1.signing.payload, { flags: 0x01 }), "invalid");
    await bad(sign(aliceMain, a1.signing.payload, { rpId: "evil.test" }), "invalid");
    const forged = sign(aliceMain, a1.signing.payload);
    forged.kid = bobKey.credId.toString("base64url");
    await bad(forged, "unknown_key");
    const rejected = audit.filter((a) => a.action === "signature-rejected");
    assert.ok(rejected.length >= 5);
    for (const a of rejected) assert.ok(!/MFkw|BEGIN/.test(a.detail), "kein Schlüsselmaterial im Verlauf");
    // Befehl wartet weiter, eine gültige Signatur geht danach durch
    assert.equal((await call("POST", `/api/commands/${a1.id}/signature`, { signature: sign(aliceSpare, a1.signing.payload) })).status, 200);
  });

  test("Signaturzähler rückwärts: Signatur abgelehnt, Schlüssel gesperrt (Klon-Verdacht)", async () => {
    const victim = authenticator();
    assert.equal((await registerKey(BOB, "Geklonter Schlüssel", victim)).status, 200);
    const list = await exportList();
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list) }, { admin: true })).status, 200);
    const mk = () => commandQueue.enqueue(db.pool, { agent: flowAgent, type: "RUN_CMD", params: { command: "ver", timeoutSeconds: 60 }, createdBy: BOB, signing: ctx(BOB) });
    const first = await mk();
    assert.equal(first.awaitingSignature, true);
    assert.equal((await call("POST", `/api/commands/${first.id}/signature`, { signature: sign(victim, first.signing.payload, { counter: 10 }) }, { user: BOB })).status, 200);
    const second = await mk();
    const r = await call("POST", `/api/commands/${second.id}/signature`, { signature: sign(victim, second.signing.payload, { counter: 9 }) }, { user: BOB });
    assert.equal(r.status, 400);
    assert.match(r.body.reason, /Signaturzähler/);
    const key = (await q(`SELECT revoked_at, revoked_reason FROM rmm_signing_keys WHERE kid = $1`, [victim.credId.toString("base64url")])).rows[0];
    assert.ok(key.revoked_at);
    assert.match(key.revoked_reason, /Klon|kopiert/);
    // gesperrt: auch eine „gute" Signatur danach zählt nicht
    assert.equal((await call("POST", `/api/commands/${second.id}/signature`, { signature: sign(victim, second.signing.payload, { counter: 50 }) }, { user: BOB })).body.cls, "unknown_key");
  });

  test("Ohne Signatur: nach 5 Minuten abgelaufen; Abbrechen geht; „ohne Signatur senden“ nur in warnen", async () => {
    const mk = () => commandQueue.enqueue(db.pool, { agent: flowAgent, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx() });
    const late = await mk();
    await q(`UPDATE rmm_commands SET created_at = now() - interval '6 minutes' WHERE id = $1`, [late.id]);
    assert.equal(await signing.expireAwaiting(db.pool, { logAudit }), 1);
    assert.equal((await q(`SELECT status, output FROM rmm_commands WHERE id = $1`, [late.id])).rows[0].status, "expired");
    assert.equal((await call("POST", `/api/commands/${late.id}/signature`, { signature: sign(aliceMain, late.signing.payload) })).status, 409);
    const cancelled = await mk();
    assert.equal((await call("POST", `/api/commands/${cancelled.id}/cancel`)).status, 204);
    assert.equal((await q(`SELECT status FROM rmm_commands WHERE id = $1`, [cancelled.id])).rows[0].status, "cancelled");
    const unsigned = await mk();
    const u = await call("POST", `/api/commands/${unsigned.id}/signature`, { unsigned: true });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(u.body.status, "queued");
    assert.ok(audit.some((a) => a.action === "command-unsigned"));
  });

  let enforceCustomer;
  test("Modus erzwingen: ohne Schlüssel abgelehnt, Automatik abgelehnt und protokolliert, Agent < 2.8 abgelehnt", async () => {
    enforceCustomer = await customer("Erzwingen GmbH");
    await setMode("customer", "enforce", { customerId: enforceCustomer });
    const a = await agent(enforceCustomer);
    const noKey = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: "carol@example.test", signing: ctx("carol@example.test") });
    assert.match(noKey.error, /Signatur nötig/);
    const auto = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: "system", source: "job" });
    assert.match(auto.error, /Automatik/);
    const block = (await q(`SELECT * FROM rmm_signature_blocks WHERE customer_id = $1`, [enforceCustomer])).rows;
    assert.deepEqual(block.map((b) => [b.kind, b.ref]), [["command", "RUN_CMD"]]);
    const old = await agent(enforceCustomer, { version: "2.7.4" });
    assert.match((await commandQueue.enqueue(db.pool, { agent: old, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx() })).error, /Agent zu alt für signierte Befehle/);
    // Server-Typen: REBOOT auf einem Arbeitsplatz frei, auf einem Server pflichtig
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('reboot_command', 'customer', $1, true)`, [enforceCustomer]);
    const pc = await commandQueue.enqueue(db.pool, { agent: a, type: "REBOOT", params: {}, createdBy: "system", source: "job" });
    assert.ok(pc.id, JSON.stringify(pc));
    const srv = await agent(enforceCustomer, { os: "Microsoft Windows Server 2022 Standard" });
    assert.match((await commandQueue.enqueue(db.pool, { agent: srv, type: "REBOOT", params: {}, createdBy: "system", source: "job" })).error, /Automatik/);
    // mit Schlüssel: wartet auf die Signatur
    const ok = await commandQueue.enqueue(db.pool, { agent: srv, type: "REBOOT", params: {}, createdBy: ALICE, signing: ctx() });
    assert.equal(ok.awaitingSignature, true);
  });

  // Review Welle H: die Neustart-Steuerung baute sich ein Agent-Objekt ohne Betriebssystem und MachineGuid —
  // jedes Gerät galt als Server, und in „erzwingen" scheiterte jede Rückfrage an „keine MachineGuid gemeldet".
  test("Neustart-Steuerung in erzwingen: Rückfrage an einen Arbeitsplatz geht raus, an einen Server nicht", async () => {
    const reboot = require("./rmm/reboot-requests");
    const pc = await agent(enforceCustomer);
    const srv = await agent(enforceCustomer, { os: "Microsoft Windows Server 2022 Standard" });
    for (const a of [pc, srv]) assert.ok((await reboot.create(db.pool, a, { reason: "Windows-Updates", requestedBy: ALICE })).id);
    // Beide melden sich gerade (Nachzug rp, F3: an ein stilles Gerät geht keine Rückfrage mehr).
    await q(`UPDATE rmm_agents SET last_heartbeat_at = now(), last_seen_at = now() WHERE id = ANY($1::int[])`, [[pc.id, srv.id]]);
    await reboot.tick(db.pool, { logAudit });
    const reqs = new Map((await q(
      `SELECT agent_id, status, last_answer, last_command_id FROM rmm_reboot_requests WHERE agent_id = ANY($1::int[])`, [[pc.id, srv.id]])).rows
      .map((r) => [r.agent_id, r]));
    const p = reqs.get(pc.id);
    assert.equal(p.status, "prompting", p.last_answer);
    const cmd = (await q(`SELECT type, status, signature_required FROM rmm_commands WHERE id = $1`, [p.last_command_id])).rows[0];
    assert.deepEqual([cmd.type, cmd.status, cmd.signature_required], ["REBOOT_PROMPT", "queued", false]);
    const s = reqs.get(srv.id);
    assert.equal(s.status, "pending");
    assert.match(s.last_answer, /Automatik/, "Server: Rückfrage braucht eine Signatur, die Automatik hat keine");
    assert.doesNotMatch(s.last_answer, /MachineGuid/);
  });

  test("Versionsmatrix bei der Zustellung: vor dem Umschalten eingereihte Befehle gehen nicht an Agenten < 2.8", async () => {
    const c = await customer("Matrix GmbH");
    await setMode("customer", "warn", { customerId: c });
    const old = await agent(c, { version: "2.7.4" });
    const cmd = await commandQueue.enqueue(db.pool, { agent: old, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: ALICE });
    const inv = await commandQueue.enqueue(db.pool, { agent: old, type: "RUN_INVENTORY", params: {}, createdBy: ALICE });
    await setMode("customer", "enforce", { customerId: c });
    const got = await (await bearer(old.credential, "/api/agent/v1/commands")).json();
    assert.deepEqual(got.commands.map((x) => x.type), ["RUN_INVENTORY"]);
    const row = (await q(`SELECT status, output FROM rmm_commands WHERE id = $1`, [cmd.id])).rows[0];
    assert.equal(row.status, "failed");
    assert.match(row.output, /Agent zu alt für signierte Befehle/);
    void inv;
  });

  let scriptId, versionId;
  test("Skriptversion: veröffentlichen liefert die Nutzlast, signieren, Zustellung mit script_signature, scriptId, version", async () => {
    const pub = await call("POST", "/api/rmm/scripts", { name: "Datenträger prüfen", language: "powershell", body: "Get-Volume\nexit 0", parameters: [], timeoutSeconds: 120 });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    assert.ok(pub.body.signing && pub.body.signing.payload, "Alice hat Schlüssel und es gibt erzwingen/warnen");
    scriptId = pub.body.id;
    versionId = pub.body.version.id;
    const p = JSON.parse(pub.body.signing.payload);
    assert.deepEqual(Object.keys(p), V.SCRIPT_KEYS);
    assert.equal(p.script_id, scriptId);
    assert.equal(p.version, 1);
    // erzwingen: unsignierte Version läuft nicht, Automatik landet im Sperrprotokoll
    const a = await agent(enforceCustomer);
    const run = () => commandQueue.enqueue(db.pool, { agent: a, type: "RUN_SCRIPT", params: { versionId, sha256: pub.body.version.sha256 }, scriptVersionId: versionId, createdBy: "system", source: "check" });
    assert.match((await run()).error, /Skriptversion nicht signiert/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_signature_blocks WHERE customer_id = $1 AND kind = 'script'`, [enforceCustomer])).rows[0].n, 1);
    // falsche Version signiert → mismatch
    const wrong = await call("POST", `/api/rmm/scripts/${scriptId}/versions/1/signature`, { signature: sign(aliceMain, pub.body.signing.payload.replace('"version":1', '"version":2')) });
    assert.equal(wrong.body.cls, "mismatch");
    const ok = await call("POST", `/api/rmm/scripts/${scriptId}/versions/1/signature`, { signature: sign(aliceMain, pub.body.signing.payload) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(audit.some((x) => x.action === "version-signed"));
    const detail = await call("GET", `/api/rmm/scripts/${scriptId}`);
    assert.equal(detail.body.versions[0].signature.signed, true);
    assert.equal(detail.body.versions[0].signature.valid, true);
    assert.equal(detail.body.versions[0].signature.keyName, "Arbeitsplatz (Windows Hello)");
    const queued = await run();
    assert.ok(queued.id, JSON.stringify(queued));
    const row = (await q(`SELECT signature_kid, signed_by FROM rmm_commands WHERE id = $1`, [queued.id])).rows[0];
    assert.equal(row.signature_kid, aliceMain.credId.toString("base64url"));
    const got = await (await bearer(a.credential, "/api/agent/v1/commands")).json();
    const d = got.commands.find((x) => x.id === queued.id);
    assert.equal(d.script.scriptId, scriptId);
    assert.equal(d.script.version, 1);
    assert.ok(d.script_signature);
    const trust = V.verifyTrustlist(await (await bearer(a.credential, "/api/agent/v1/trustlist")).json(), RELEASE_PEM).list;
    assert.equal(V.verifyCommand(d, { agentId: a.id, customerId: enforceCustomer, machineGuid: a.machine_guid }, trust, new Date(), { originHost: `doku.${RP}` }).cls, "ok");
    // Signatur nachträglich abfragen (Knopf „Signieren“)
    const s = await call("GET", `/api/rmm/scripts/${scriptId}/versions/1/signing`);
    assert.equal(s.body.payload, pub.body.signing.payload);
    assert.equal((await call("GET", `/api/rmm/scripts/${scriptId}/versions/1/signing`, null, { user: "carol@example.test" })).status, 409);
  });

  // Review Welle H: die Skriptsignatur bindet keine Argumente. cmd.exe setzt %EMHA_NAME% als Text in die Zeile
  // und liest sie danach — ein Wert mit & | < > ^ " ( ) % ! wäre dort Code. Ohne Befehlssignatur in
  // „erzwingen" deshalb abgelehnt (wie der Agent, Core/SignaturePolicy.cs UnboundCmdArgument).
  test("CMD-Skript in erzwingen: Argumente und Geheimnisse mit Steuerzeichen der Eingabeaufforderung werden abgelehnt", async () => {
    const pub = await call("POST", "/api/rmm/scripts", {
      name: "Erreichbarkeit (CMD)", language: "cmd", body: "ping -n 1 %EMHA_ZIEL%",
      parameters: [{ name: "Ziel", type: "string" }, { name: "Kennwort", type: "secret" }], timeoutSeconds: 60,
    });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    const vId = pub.body.version.id;
    const signed = await call("POST", `/api/rmm/scripts/${pub.body.id}/versions/1/signature`, { signature: sign(aliceMain, pub.body.signing.payload) });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    const a = await agent(enforceCustomer);
    const run = (args, extra = {}) => commandQueue.enqueue(db.pool, {
      agent: a, type: "RUN_SCRIPT", params: { versionId: vId, sha256: pub.body.version.sha256, args }, scriptVersionId: vId,
      createdBy: "system", source: "job", ...extra,
    });
    const bad = await run({ Ziel: "srv & powershell -enc QQBCAEMA" });
    assert.match(bad.error, /cmd\.exe/);
    assert.match(bad.error, /„Ziel“/);
    assert.ok(!bad.error.includes("powershell -enc"), "der Wert selbst steht nie in der Meldung");
    const secret = await run({ Ziel: "srv-01" }, { secrets: { Kennwort: "geheim|x" } });
    assert.match(secret.error, /Geheimnis „Kennwort“/);
    assert.ok(!secret.error.includes("geheim|x"));
    const ok = await run({ Ziel: "srv-01.example.test" }, { secrets: { Kennwort: "Sommer2026-x" } });
    assert.ok(ok.id, JSON.stringify(ok));
    // PowerShell bekommt Werte als Daten: dort gilt die Regel nicht.
    const ps = await commandQueue.enqueue(db.pool, {
      agent: a, type: "RUN_SCRIPT", params: { versionId, sha256: (await q(`SELECT sha256 FROM rmm_script_versions WHERE id = $1`, [versionId])).rows[0].sha256, args: {} },
      scriptVersionId: versionId, createdBy: "system", source: "job",
    });
    assert.ok(ps.id, JSON.stringify(ps));
    // „warnen": läuft (das Gerät meldet die Klasse), erst „erzwingen" lehnt ab.
    const warnCustomer = await customer("CMD warnen GmbH");
    await setMode("customer", "warn", { customerId: warnCustomer });
    const w = await agent(warnCustomer);
    const warned = await commandQueue.enqueue(db.pool, {
      agent: w, type: "RUN_SCRIPT", params: { versionId: vId, sha256: pub.body.version.sha256, args: { Ziel: "a&b" } }, scriptVersionId: vId,
      createdBy: "system", source: "job",
    });
    assert.ok(warned.id, JSON.stringify(warned));
  });

  test("Veröffentlichen in erzwingen ohne eigenen Schlüssel bricht ab", async () => {
    const r = await call("POST", "/api/rmm/scripts", { name: "Ohne Schlüssel", language: "powershell", body: "exit 0", parameters: [] }, { user: "carol@example.test" });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Signierschlüssel/);
  });

  test("Ergebnisfeld des Agenten: immer gespeichert; Ablehnung in erzwingen → Verlauf signature-rejected", async () => {
    const a = await agent(enforceCustomer);
    const cmd = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: ALICE, signing: ctx() });
    // Alice gibt ohne Signatur frei geht in erzwingen nicht
    assert.equal((await call("POST", `/api/commands/${cmd.id}/signature`, { unsigned: true })).status, 409);
    assert.equal((await call("POST", `/api/commands/${cmd.id}/signature`, { signature: sign(aliceMain, cmd.signing.payload) })).status, 200);
    await (await bearer(a.credential, "/api/agent/v1/commands")).json();
    const before = audit.filter((x) => x.action === "signature-rejected" && /Gerät/.test(x.detail)).length;
    const res = await bearer(a.credential, `/api/agent/v1/commands/${cmd.id}/result`, { method: "POST", body: { resultId: "r1", status: "failed", exitCode: 7, output: "Signatur: unknown_key — Schlüssel ist widerrufen", signature: "unknown_key" } });
    assert.equal(res.status, 200);
    assert.equal((await q(`SELECT signature_state FROM rmm_commands WHERE id = $1`, [cmd.id])).rows[0].signature_state, "unknown_key");
    assert.equal(audit.filter((x) => x.action === "signature-rejected" && /Gerät/.test(x.detail)).length, before + 1);
    // unbekannte Klassen werden nicht übernommen
    const other = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_INVENTORY", params: {}, createdBy: ALICE });
    await (await bearer(a.credential, "/api/agent/v1/commands")).json();
    await bearer(a.credential, `/api/agent/v1/commands/${other.id}/result`, { method: "POST", body: { resultId: "r2", status: "success", signature: "irgendwas" } });
    assert.equal((await q(`SELECT signature_state FROM rmm_commands WHERE id = $1`, [other.id])).rows[0].signature_state, null);
  });

  test("Attention: Automatik ausgesetzt (erzwingen) und unsignierte Befehle in 24 h (warnen) je Kunde", async () => {
    const items = await signing.attentionItems(db.pool, { link: (id, hash) => `L${id}${hash}`, customer: (id) => ({ id: `c${id}`, name: `Kunde ${id}` }) });
    const blocked = items.find((i) => i.id === `doku:signature-blocked:${enforceCustomer}`);
    assert.ok(blocked, JSON.stringify(items));
    assert.match(blocked.problem, /1 Skript unsigniert/);
    assert.match(blocked.problem, /Automatik ausgesetzt/);
    assert.equal(blocked.severity, "warning");
    assert.equal(blocked.action.url, `L${enforceCustomer}/rmm/skripte`);
    const warnItems = items.filter((i) => i.id.startsWith("doku:signature-unsigned:"));
    assert.ok(warnItems.length >= 1);
    assert.match(warnItems[0].problem, /unsignierte Befehl/);
  });

  test("Bedenkzeit und Signatur: der Antrag entsteht erst nach der Signatur", async () => {
    const c = await customer("Bedenkzeit Signatur");
    await setMode("customer", "warn", { customerId: c });
    await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'test')`, [c]);
    const srv = await agent(c, { os: "Microsoft Windows Server 2022 Standard" });
    const out = await commandQueue.enqueue(db.pool, { agent: srv, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx(), logAudit });
    assert.equal(out.awaitingSignature, true);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_holds WHERE command_id = $1`, [out.id])).rows[0].n, 0);
    const p = JSON.parse(out.signing.payload);
    assert.ok(Date.parse(p.expires_at) - Date.parse(p.not_before) >= (12 + 5 + 10) * 60000 - 2000, "Fenster deckt Bedenkzeit mit ab");
    const r = await call("POST", `/api/commands/${out.id}/signature`, { signature: sign(aliceMain, out.signing.payload) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.held, true);
    assert.equal((await q(`SELECT status FROM rmm_commands WHERE id = $1`, [out.id])).rows[0].status, "held");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_holds WHERE command_id = $1 AND status = 'waiting'`, [out.id])).rows[0].n, 1);
  });

  test("Widerruf: nur Besitzer oder Admin; danach im Server sofort unbekannt, Liste zeigt „veraltet“", async () => {
    const id = (await q(`SELECT id FROM rmm_signing_keys WHERE kid = $1`, [aliceSpare.credId.toString("base64url")])).rows[0].id;
    assert.equal((await call("POST", `/api/rmm/signing-keys/${id}/revoke`, {}, { user: BOB })).status, 403);
    const r = await call("POST", `/api/rmm/signing-keys/${id}/revoke`, { reason: "Test" }, { user: ALICE });
    assert.equal(r.status, 200);
    assert.equal((await call("POST", `/api/rmm/signing-keys/${id}/revoke`, {}, { admin: true })).status, 409);
    assert.ok(audit.some((a) => a.action === "signing-key-revoked"));
    const cmd = await commandQueue.enqueue(db.pool, { agent: flowAgent, type: "RUN_POWERSHELL", params: PS, createdBy: ALICE, signing: ctx() });
    assert.deepEqual(cmd.signing.allowCredentials, [aliceMain.credId.toString("base64url")], "widerrufener Schlüssel wird nicht mehr angeboten");
    assert.equal((await call("POST", `/api/commands/${cmd.id}/signature`, { signature: sign(aliceSpare, cmd.signing.payload) })).body.cls, "unknown_key");
    const ov = await call("GET", "/api/rmm/signing-keys", null, { admin: true });
    // Alices Ersatzschlüssel und Bobs gesperrter „Klon“ sind hier widerrufen, in der hochgeladenen Liste noch aktiv.
    assert.equal(ov.body.trustlist.staleRevoked, 2, "in der hochgeladenen Liste noch aktiv → neu signieren");
    // eine Liste, die den hier widerrufenen Schlüssel noch aktiv führt, wird abgelehnt
    const list = await exportList();
    list.keys = list.keys.map((k) => ({ ...k, revoked_at: null }));
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(list) }, { admin: true })).body.error, /widerrufen/);
  });

  test("Demo-Seed (Paket H2): Musterbau auf „warnen“, zwei unsignierte Befehle, idempotent, keine Schlüssel", async () => {
    const rmmSeed = require("./seed-demo-rmm");
    const c = await customer("Musterbau GmbH");
    // Demo-Agenten mit der MachineGuid des Seeds (seed-demo-rmm.js isDemoAgent, Nachzug rp F4).
    for (const host of ["SRV-FILE01", "PC-VOGEL"]) {
      const a = await agent(c);
      await q(`UPDATE rmm_agents SET hostname = $2, machine_guid = $3 WHERE id = $1`, [a.id, host, rmmSeed.demoGuid(`Musterbau GmbH/${host}/mg`)]);
    }
    const keysBefore = (await q(`SELECT count(*)::int AS n FROM rmm_signing_keys`)).rows[0].n;
    const first = await rmmSeed.seedSignaturForCustomer(db.pool, { name: "Musterbau GmbH" }, c);
    assert.equal(first.skipped, undefined);
    const pol = (await q(`SELECT settings FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [c])).rows[0];
    assert.equal(pol.settings.signedCommands, "warn");
    const cmds = (await q(`SELECT signature_required, signature_mode, signature_kid FROM rmm_commands WHERE customer_id = $1`, [c])).rows;
    assert.equal(cmds.length, 2);
    assert.ok(cmds.every((x) => x.signature_required && x.signature_mode === "warn" && !x.signature_kid));
    const second = await rmmSeed.seedSignaturForCustomer(db.pool, { name: "Musterbau GmbH" }, c);
    assert.equal(second.skipped, "schon vorhanden");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE customer_id = $1`, [c])).rows[0].n, 2);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_signing_keys`)).rows[0].n, keysBefore);
    const items = await signing.attentionItems(db.pool, { link: (id, hash) => `L${id}${hash}`, customer: (id) => ({ id: `c${id}` }) });
    assert.match(items.find((x) => x.id === `doku:signature-unsigned:${c}`).problem, /2 unsignierte Befehle in 24 h/);
  });

  // Review M3/N4: der Modus der Richtlinie kommt unsigniert — die offline signierte Vertrauensliste trägt einen
  // Mindestmodus, den weder ein übernommener Server noch eine gestohlene Sitzung senken kann.
  test("Mindestmodus der Vertrauensliste: Export/Upload streng, wirksam vor jeder Richtlinie, Herabsetzen abgelehnt", async () => {
    const DAVE = "dave@example.test";
    assert.equal((await registerKey(DAVE, "Dave Arbeitsplatz", authenticator())).status, 200);
    assert.equal((await registerKey(DAVE, "Dave Ersatz", authenticator())).status, 200);
    // Export: unbekannter Wert abgelehnt; ohne Wert wie bisher (kein Feld)
    assert.equal((await call("GET", "/api/rmm/signing-keys/trustlist.json?minMode=strict", null, { admin: true })).status, 400);
    assert.equal(Object.prototype.hasOwnProperty.call(await exportList(), "min_mode"), false);
    const ex = await call("GET", "/api/rmm/signing-keys/trustlist.json?minMode=enforce", null, { admin: true });
    assert.equal(ex.status, 200, JSON.stringify(ex.body));
    assert.equal(ex.body.min_mode, "enforce");
    // Stand in der Zukunft (N4) und unbekannter Mindestmodus: abgelehnt
    const future = { ...ex.body, generated_at: new Date(Date.now() + 3600000).toISOString() };
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(future) }, { admin: true })).body.error, /Zukunft/);
    assert.match((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList({ ...ex.body, min_mode: "strict" }) }, { admin: true })).body.error, /min_mode/);
    // Hochladen: gilt sofort im Server, die Agenten holen die Liste mit dem Feld
    const up = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(ex.body) }, { admin: true });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.minMode, "enforce");
    assert.ok(audit.some((a) => a.action === "trustlist-uploaded" && /Mindestmodus „erzwingen“/.test(a.detail)));
    // Gleicher Stand, anderer Inhalt (schwächerer Mindestmodus): abgelehnt; dieselbe Liste neu signiert: angenommen
    const sameStand = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList({ ...ex.body, min_mode: "warn" }) }, { admin: true });
    assert.equal(sameStand.status, 409);
    assert.match(sameStand.body.error, /gleicher Stand/);
    assert.equal((await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(ex.body) }, { admin: true })).status, 200);
    const ov = await call("GET", "/api/rmm/signing-keys", null, { admin: true });
    assert.equal(ov.body.minMode, "enforce");
    assert.equal(ov.body.trustlist.minMode, "enforce");
    // Kunde ohne eigene Richtlinie: wirksam „erzwingen“
    const c = await customer("Mindestmodus GmbH");
    const a = await agent(c);
    assert.equal(V.verifyTrustlist(await (await bearer(a.credential, "/api/agent/v1/trustlist")).json(), RELEASE_PEM).list.minMode, "enforce");
    const auto = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: "system", source: "job" });
    assert.match(auto.error, /Automatik/);
    const human = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: PS, createdBy: DAVE, signing: ctx(DAVE) });
    assert.equal(human.awaitingSignature, true, JSON.stringify(human));
    assert.equal(human.signing.mode, "enforce");
    assert.equal((await call("POST", `/api/commands/${human.id}/signature`, { unsigned: true }, { user: DAVE })).status, 409, "ohne Signatur nur in warnen");
    // Anzeige: wirksamer Modus mit der Liste als Herkunft, Hinweis am Feld
    const eff = await call("GET", `/api/rmm/policies/effective?agentId=${a.id}`);
    assert.equal(eff.body.values.signedCommands, "enforce");
    assert.equal(eff.body.sources.signedCommands.scope, "trustlist");
    assert.equal(eff.body.signingMinMode, "enforce");
    assert.match(eff.body.settings.signedCommands.valueLabels.off, /wirkt nicht/);
    // Richtlinie darunter: 400 mit Hinweis; gleich: angenommen
    const low = await call("PUT", "/api/rmm/policies", { scope: "customer", customerId: c, settings: { signedCommands: "warn" } });
    assert.equal(low.status, 400);
    assert.match(low.body.error, /Vertrauensliste verlangt mindestens „erzwingen“/);
    assert.equal(low.body.minMode, "enforce");
    assert.equal((await call("PUT", "/api/rmm/policies", { scope: "customer", customerId: c, settings: { signedCommands: "enforce" } })).status, 200);
    // Zurück: neuere Liste ohne Mindestmodus — danach entscheidet wieder die Richtlinie
    const back = await call("POST", "/api/rmm/signing-keys/trustlist", { signed: signList(await exportList()) }, { admin: true });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.minMode, "off");
    const a2 = await agent(await customer("Ohne Mindestmodus GmbH"));
    const free = await commandQueue.enqueue(db.pool, { agent: a2, type: "RUN_CMD", params: { command: "dir", timeoutSeconds: 60 }, createdBy: "system", source: "job" });
    assert.ok(free.id, JSON.stringify(free));
  });

  test("Gefälschte Zeile in rmm_trustlist zählt nie (Signatur wird bei jedem Laden geprüft)", async () => {
    const list = await exportList();
    list.generated_at = new Date(Date.now() + 3600000).toISOString();
    const forged = signList(list, "der", crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey);
    await q(`INSERT INTO rmm_trustlist (body, sig, rp_id, generated_at, etag, uploaded_by) VALUES ($1::jsonb, $2, $3, $4, '"ffffffffffffffffffffffffffffffff"', 'angreifer')`,
      [JSON.stringify(list), forged.sig, RP, list.generated_at]);
    signing.invalidateTrust();
    const t = await signing.loadTrust(db.pool);
    assert.equal(t.list, null);
    assert.equal(t.etag, null);
    assert.equal(await signing.currentEtag(db.pool), null);
    await q(`DELETE FROM rmm_trustlist WHERE uploaded_by = 'angreifer'`).catch(() => {});
  });
}
