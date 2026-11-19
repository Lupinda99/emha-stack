// API-Schlüssel (Welle 4, Migration 44): Format, Hash, zeitkonstanter Vergleich, IP-Freigaben,
// Prüfung der Eingaben, Rate-Limit, Idempotenz-Speicher, Besitzerprüfung (fail-closed) und die
// Geräte-Route mit Positivliste (Seriennummer/IP nur mit devices:details, nie Zugangsdaten).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-apikeys-"));
for (const k of ["SETTINGS_INTERNAL_SECRET", "SETTINGS_PERMS_SECRET", "STACK_PERMS_STRICT", "NODE_ENV", "STACK_ENV"]) delete process.env[k];

const express = require("express");
const K = require("../lib/api-keys");
const { getDb } = require("../lib/db");
const VIS = require("../lib/visibility");
const PERMISSIONS = require("../lib/permissions");
const PUBLIC_API = require("../lib/public-api");

let db;
before(() => {
  db = getDb();
});

test("Schlüsselformat, Hash, Hinweis; Klartext steht nie in der Datenbank", () => {
  const store = K.createStore(db);
  const r = store.create({ name: "Test", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt", name: "Anna" });
  assert.match(r.apiKey, K.KEY_RE);
  const row = db.prepare("SELECT * FROM api_keys WHERE id = ?").get(r.id);
  assert.equal(row.key_hash, K.hashKey(r.apiKey));
  assert.ok(!JSON.stringify(row).includes(r.apiKey.slice(17)));
  assert.ok(row.key_hint.endsWith(r.apiKey.slice(-4)));
  assert.equal(store.lookup(r.apiKey).row.id, r.id);
  assert.equal(store.lookup(`${r.apiKey.slice(0, -1)}${r.apiKey.endsWith("A") ? "B" : "A"}`).code, "unauthorized");
  assert.equal(store.lookup("sdk_000000000000_" + "a".repeat(43)).code, "unauthorized");
  assert.equal(store.lookup("Bearer quatsch").code, "unauthorized");
  store.revoke(r.id, "a.schmidt");
  assert.equal(store.lookup(r.apiKey).code, "revoked");
  const e = store.create({ name: "Alt", scopes: ["tickets:read"], expiresAt: Date.now() - 1, ipAllowlist: [] }, { username: "a.schmidt" });
  assert.equal(store.lookup(e.apiKey).code, "expired");
});

test("sameHash vergleicht zeitkonstant und nur gleich lange Werte", () => {
  assert.equal(K.sameHash("ab", "ab"), true);
  assert.equal(K.sameHash("ab", "ac"), false);
  assert.equal(K.sameHash("ab", "abc"), false);
  assert.equal(K.sameHash("", ""), false);
});

test("IP-Freigaben: IPv4, IPv6, CIDR, IPv4-mapped; leer = überall", () => {
  assert.equal(K.ipAllowed([], "203.0.113.5"), true);
  assert.equal(K.ipAllowed(["203.0.113.0/24"], "203.0.113.200"), true);
  assert.equal(K.ipAllowed(["203.0.113.0/24"], "203.0.114.1"), false);
  assert.equal(K.ipAllowed(["203.0.113.7"], "::ffff:203.0.113.7"), true);
  assert.equal(K.ipAllowed(["2001:db8::/32"], "2001:db8:1::5"), true);
  assert.equal(K.ipAllowed(["2001:db8::/32"], "2001:db9::5"), false);
  assert.equal(K.ipAllowed(["2001:db8::/32"], "203.0.113.7"), false);
  assert.equal(K.ipAllowed(["203.0.113.7"], "kaputt"), false);
  assert.equal(K.ipAllowed(["0.0.0.0/0"], "198.51.100.1"), true);
});

test("Eingaben: Name, Bereiche, Ablauf, IP-Liste werden vorab geprüft", () => {
  const now = Date.UTC(2026, 8, 30);
  assert.match(K.validateKeyInput({ scopes: ["tickets:read"] }, now).error, /Name/);
  assert.match(K.validateKeyInput({ name: "x", scopes: [] }, now).error, /Bereiche/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["root"] }, now).error, /unbekannter/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["devices:details"] }, now).error, /Geräte lesen/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["tickets:read"], expiresAt: "2026-01-01" }, now).error, /Zukunft/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["tickets:read"], expiresAt: "2035-01-01" }, now).error, /drei Jahre/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["tickets:read"], expiresAt: "morgen" }, now).error, /JJJJ/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["tickets:read"], ipAllowlist: "10.0.0.0/33" }, now).error, /IP-Freigaben/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["tickets:read"], ipAllowlist: "irgendwas" }, now).error, /IP-Freigaben/);
  const ok = K.validateKeyInput({ name: "  n8n  Import ", scopes: ["tickets:read", "tickets:read", "devices:read"], expiresAt: "2027-01-31", ipAllowlist: "203.0.113.7, 2001:db8::/32\n203.0.113.7" }, now);
  assert.deepEqual(ok.value.scopes, ["tickets:read", "devices:read"]);
  assert.equal(ok.value.name, "n8n Import");
  assert.deepEqual(ok.value.ipAllowlist, ["203.0.113.7", "2001:db8::/32"]);
  assert.ok(ok.value.expiresAt > now);
});

test("Rate-Limit: Festfenster mit verbleibender Zahl und Retry-After", () => {
  let t = 0;
  const l = K.createLimiter({ max: 2, windowMs: 60000, now: () => t });
  assert.equal(l.hit("k").ok, true);
  assert.equal(l.hit("k").remaining, 0);
  const third = l.hit("k");
  assert.equal(third.ok, false);
  assert.equal(third.retryAfter, 60);
  t = 30000;
  assert.equal(l.hit("k").retryAfter, 30);
  t = 60001;
  assert.equal(l.hit("k").ok, true);
});

test("Idempotenz-Speicher: frisch, Wiederholung, Abweichung, laufend; 5xx wird nicht gemerkt", () => {
  const store = K.createStore(db);
  const { id } = store.create({ name: "Idem", scopes: ["tickets:write"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt" });
  assert.deepEqual(store.idemBegin(id, "k1", "h1"), { fresh: true });
  assert.deepEqual(store.idemBegin(id, "k1", "h1"), { conflict: "in_progress" });
  store.idemFinish(id, "k1", 201, { data: { id: 5 } });
  assert.deepEqual(store.idemBegin(id, "k1", "h1"), { replay: { status: 201, body: { data: { id: 5 } } } });
  assert.deepEqual(store.idemBegin(id, "k1", "h2"), { conflict: "mismatch" });
  assert.deepEqual(store.idemBegin(id, "k2", "h1"), { fresh: true });
  store.idemFinish(id, "k2", 500, { error: {} });
  assert.deepEqual(store.idemBegin(id, "k2", "h1"), { fresh: true });
});

test("Besitzer aktiv? settings-Antworten, Zwischenspeicher, fail-closed", async () => {
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = "http://settings.test";
  let t = 0;
  let mode = "ok";
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (mode === "down") throw new Error("ECONNREFUSED");
    if (url.includes("user=weg")) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ active: !url.includes("user=inaktiv") }) };
  };
  const check = K.createOwnerCheck({ fetchImpl, now: () => t });
  assert.equal(await check("a.schmidt"), true);
  assert.equal(await check("inaktiv"), false);
  assert.equal(await check("weg"), false);
  assert.equal(await check(""), false);
  assert.match(calls[0], /\/api\/internal\/user-security\?user=a\.schmidt$/);
  mode = "down";
  assert.equal(await check("a.schmidt"), true); // frisch (60 s)
  t = 2 * 60 * 1000;
  assert.equal(await check("a.schmidt"), true); // zuletzt bekannt (bis 8 h)
  assert.equal(await check("neu"), null); // nie gesehen → unbekannt
  t = 9 * 3600 * 1000;
  assert.equal(await check("a.schmidt"), null);
  require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  process.env.STACK_PERMS_STRICT = "1";
  assert.equal(await K.createOwnerCheck({ fetchImpl })("a.schmidt"), null);
  delete process.env.STACK_PERMS_STRICT;
  assert.equal(await K.createOwnerCheck({ fetchImpl })("a.schmidt"), true);
});

// Kleine App nur mit der öffentlichen API: Geräte aus doku (Attrappe) und Rate-Limit.
function miniApp(fetchImpl, rateMax = 100) {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  const api = PUBLIC_API.install(app, {
    db, VIS, PERMISSIONS, sync: null, baseUrl: "https://tickets.example.test", internalSecret: "x",
    customersSecret: "cs", dokuUrl: "http://doku.test", fetchImpl, rateMax, failMax: 50, ownerActive: async () => true,
  });
  return { app, api };
}
async function serve(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test("Geräte: Positivliste; Seriennummer/IP nur mit devices:details; doku weg → 503", async () => {
  // Geräte kommen von doku: die Anbindung tickets → doku ist für diesen Test an (früher genügte das Kundenstamm-Geheimnis).
  const kit = require("@emha/stack-core/service-auth-testkit");
  kit.on("tickets", "doku");
  const cid = db.prepare("INSERT INTO customers (name, central_id, created_at) VALUES ('Geräte GmbH', 'c-geraete', 1)").run().lastInsertRowid;
  let down = false;
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, auth: opts.headers["X-Service-Token"] });
    if (down) throw new Error("down");
    return {
      ok: true, status: 200,
      json: async () => ({ devices: [{ id: 1, key: "g1", source: "general", name: "SRV01", kind: "Server", location: "Keller", ip: "10.0.0.2", serial: "SN-123", password: "geheim", username: "admin", url: "https://doku.example.test/x" }] }),
    };
  };
  const { app, api } = miniApp(fetchImpl);
  const basic = api.store.create({ name: "Basis", scopes: ["devices:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt" });
  const detail = api.store.create({ name: "Details", scopes: ["devices:read", "devices:details"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt" });
  await serve(app, async (base) => {
    const get = (k) => fetch(`${base}/api/public/v1/customers/${cid}/devices`, { headers: { Authorization: `Bearer ${k}` } }).then(async (r) => ({ status: r.status, data: await r.json() }));
    const a = await get(basic.apiKey);
    assert.equal(a.status, 200);
    assert.deepEqual(Object.keys(a.data.data[0]).sort(), ["key", "kind", "location", "name", "source", "url"]);
    const b = await get(detail.apiKey);
    assert.equal(b.data.data[0].serial, "SN-123");
    assert.equal(b.data.data[0].ip, "10.0.0.2");
    assert.ok(!JSON.stringify(b.data).includes("geheim"));
    assert.ok(!("username" in b.data.data[0]));
    assert.equal(seen[0].url, "http://doku.test/api/internal/customers/c-geraete/devices");
    assert.match(String(seen[0].auth), /^v1\./);
    down = true;
    const c = await get(detail.apiKey);
    assert.equal(c.status, 503);
    assert.equal(c.data.error.code, "upstream_unavailable");
  });
  api.dispatcher.close();
  kit.off("tickets", "doku");
});

test("Rate-Limit je Schlüssel: 429 mit Retry-After, anderer Schlüssel unberührt", async () => {
  const { app, api } = miniApp(async () => ({ ok: true, status: 200, json: async () => ({}) }), 3);
  const k1 = api.store.create({ name: "R1", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt" });
  const k2 = api.store.create({ name: "R2", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt" });
  await serve(app, async (base) => {
    const me = (k) => fetch(`${base}/api/public/v1/me`, { headers: { Authorization: `Bearer ${k}` } });
    for (let i = 0; i < 3; i++) assert.equal((await me(k1.apiKey)).status, 200);
    const r = await me(k1.apiKey);
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get("retry-after")) > 0);
    assert.equal((await r.json()).error.code, "rate_limited");
    assert.equal((await me(k2.apiKey)).status, 200);
  });
  api.dispatcher.close();
});

test("Fehlanmeldungen je IP werden gedrosselt", async () => {
  const express2 = express();
  express2.set("trust proxy", true);
  const api = PUBLIC_API.install(express2, {
    db, VIS, PERMISSIONS, sync: null, baseUrl: "https://t.example.test", internalSecret: "x", rateMax: 100, failMax: 2, ownerActive: async () => true,
  });
  await serve(express2, async (base) => {
    const bad = () => fetch(`${base}/api/public/v1/me`, { headers: { Authorization: "Bearer sdk_000000000000_" + "b".repeat(43) } });
    assert.equal((await bad()).status, 401);
    assert.equal((await bad()).status, 401);
    const r = await bad();
    assert.equal(r.status, 429);
    assert.ok(r.headers.get("retry-after"));
  });
  api.dispatcher.close();
});

test("routeOf macht aus Zahlen :id und nimmt keine Query mit", () => {
  assert.equal(PUBLIC_API.routeOf("/tickets/123/comments"), "/tickets/:id/comments");
  assert.equal(PUBLIC_API.routeOf("/tickets"), "/tickets");
});
