// client/service-auth.js: signierte Kurzzeit-Tokens für Dienst-zu-Dienst-Aufrufe (Paket service-auth).
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const express = require("express");
const sa = require("../client/service-auth");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const K = { doku: pair(), tickets: pair(), customers: pair(), rogue: pair() };
const PUBKEYS = `doku:${K.doku.pub},tickets:${K.tickets.pub},customers:${K.customers.pub}`;
// Umgebung eines Containers: eigener privater Schlüssel + alle öffentlichen.
const envOf = (app, extra = {}) => ({ [`SERVICE_KEY_${app.toUpperCase()}`]: K[app].priv, SERVICE_PUBKEYS: PUBKEYS, ...extra });

function quietLog() {
  const lines = [];
  return { lines, warn: (m) => lines.push(String(m)), log: (m) => lines.push(String(m)) };
}
function fakeReq(headers = {}, { path = "/api/internal/x", method = "GET" } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, originalUrl: path, ip: "10.0.0.9", get: (n) => h[n.toLowerCase()], headers: h };
}
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function craft(payload, privB64) {
  const key = crypto.createPrivateKey({ key: Buffer.from(privB64, "base64"), format: "der", type: "pkcs8" });
  const body = b64url(payload);
  return `v1.${body}.${crypto.sign(null, Buffer.from(`v1.${body}`), key).toString("base64url")}`;
}

beforeEach(() => sa._reset());

test("Hin- und Rückweg: Token von doku an tickets wird von tickets angenommen", () => {
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  assert.match(token, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  assert.deepEqual(Object.keys(payload).sort(), ["aud", "exp", "iat", "iss", "jti"]);
  assert.equal(payload.exp - payload.iat, 300);
  assert.equal(Buffer.from(payload.jti, "base64url").length, 16);
  assert.deepEqual(sa.verifyServiceToken(token, { aud: "tickets", env: envOf("tickets") }), { ok: true, iss: "doku" });
});

test("ttlSeconds wird auf höchstens 300 s begrenzt", () => {
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", ttlSeconds: 3600, env: envOf("doku") });
  const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  assert.equal(p.exp - p.iat, 300);
  const short = sa.signServiceToken({ iss: "doku", aud: "tickets", ttlSeconds: 20, env: envOf("doku") });
  const q = JSON.parse(Buffer.from(short.split(".")[1], "base64url").toString());
  assert.equal(q.exp - q.iat, 20);
});

test("abgelaufen: nach exp + 30 s Toleranz abgelehnt, innerhalb der Toleranz angenommen", () => {
  const now = Date.now();
  const env = envOf("tickets");
  const t1 = sa.signServiceToken({ iss: "doku", aud: "tickets", ttlSeconds: 60, now, env: envOf("doku") });
  assert.equal(sa.verifyServiceToken(t1, { aud: "tickets", now: now + 85_000, env }).ok, true);
  const t2 = sa.signServiceToken({ iss: "doku", aud: "tickets", ttlSeconds: 60, now, env: envOf("doku") });
  assert.deepEqual(sa.verifyServiceToken(t2, { aud: "tickets", now: now + 95_000, env }), { ok: false, reason: "expired" });
});

test("aus der Zukunft (iat > jetzt + 30 s) und zu lange Laufzeit werden abgelehnt", () => {
  const nowS = Math.floor(Date.now() / 1000);
  const jti = crypto.randomBytes(16).toString("base64url");
  const env = envOf("tickets");
  const future = craft({ iss: "doku", aud: "tickets", iat: nowS + 120, exp: nowS + 300, jti }, K.doku.priv);
  assert.equal(sa.verifyServiceToken(future, { aud: "tickets", env }).reason, "not-yet-valid");
  const long = craft({ iss: "doku", aud: "tickets", iat: nowS, exp: nowS + 301, jti: crypto.randomBytes(16).toString("base64url") }, K.doku.priv);
  assert.equal(sa.verifyServiceToken(long, { aud: "tickets", env }).reason, "ttl");
});

test("falsche aud wird abgelehnt", () => {
  const token = sa.signServiceToken({ iss: "doku", aud: "customers", env: envOf("doku") });
  assert.deepEqual(sa.verifyServiceToken(token, { aud: "tickets", env: envOf("tickets") }), { ok: false, reason: "wrong-aud" });
});

test("Wiederholung desselben Tokens (jti) wird abgelehnt", () => {
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  const env = envOf("tickets");
  assert.equal(sa.verifyServiceToken(token, { aud: "tickets", env }).ok, true);
  assert.deepEqual(sa.verifyServiceToken(token, { aud: "tickets", env }), { ok: false, reason: "replay" });
});

test("jti-Sperre räumt abgelaufene Einträge bei jedem 100. Aufruf auf", () => {
  const now = Date.now();
  const env = envOf("tickets");
  for (let i = 0; i < 10; i++) {
    const t = sa.signServiceToken({ iss: "doku", aud: "tickets", ttlSeconds: 1, now, env: envOf("doku") });
    assert.equal(sa.verifyServiceToken(t, { aud: "tickets", now, env }).ok, true);
  }
  assert.equal(sa._jtiCount(), 10);
  for (let i = 0; i < 90; i++) sa.verifyServiceToken("kaputt", { aud: "tickets", now: now + 120_000, env });
  assert.equal(sa._jtiCount(), 0);
});

test("unbekannter iss (nicht in SERVICE_PUBKEYS) wird abgelehnt", () => {
  const env = { SERVICE_KEY_ROGUE: K.rogue.priv, SERVICE_PUBKEYS: PUBKEYS };
  const token = sa.signServiceToken({ iss: "rogue", aud: "tickets", env });
  assert.deepEqual(sa.verifyServiceToken(token, { aud: "tickets", env: envOf("tickets") }), { ok: false, reason: "unknown-iss" });
});

test("fremder Schlüssel unter bekanntem Namen, manipulierte Signatur und Nutzlast werden abgelehnt", () => {
  const env = envOf("tickets");
  const forged = sa.signServiceToken({ iss: "doku", aud: "tickets", env: { SERVICE_KEY_DOKU: K.rogue.priv } });
  assert.equal(sa.verifyServiceToken(forged, { aud: "tickets", env }).reason, "bad-signature");
  const good = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  const [v, body, sig] = good.split(".");
  const flipped = sig.slice(0, -2) + (sig.at(-2) === "A" ? "B" : "A") + sig.at(-1);
  assert.equal(sa.verifyServiceToken(`${v}.${body}.${flipped}`, { aud: "tickets", env }).reason, "bad-signature");
  const p = JSON.parse(Buffer.from(body, "base64url").toString());
  const swapped = `${v}.${b64url({ ...p, iss: "customers" })}.${sig}`;
  assert.equal(sa.verifyServiceToken(swapped, { aud: "tickets", env }).reason, "bad-signature");
  for (const bad of ["", "v1", "v2.a.b", "v1.@@.x", `v1.${b64url("x")}.abc`, "x".repeat(3000), null, 42]) {
    assert.equal(sa.verifyServiceToken(bad, { aud: "tickets", env }).ok, false, String(bad).slice(0, 20));
  }
});

test("Rotation: zwei öffentliche Schlüssel für dieselbe App gelten beide", () => {
  const next = pair();
  const env = { SERVICE_KEY_TICKETS: K.tickets.priv, SERVICE_PUBKEYS: `${PUBKEYS},doku:${next.pub}` };
  const oldTok = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  const newTok = sa.signServiceToken({ iss: "doku", aud: "tickets", env: { SERVICE_KEY_DOKU: next.priv } });
  assert.equal(sa.verifyServiceToken(oldTok, { aud: "tickets", env }).ok, true);
  assert.equal(sa.verifyServiceToken(newTok, { aud: "tickets", env }).ok, true);
});

test("fehlender Schlüssel: kein Token, nur die alten Header; ungültiger Schlüssel ebenso", () => {
  assert.equal(sa.signServiceToken({ iss: "doku", aud: "tickets", env: {} }), null);
  const h = sa.serviceHeaders("tickets", { legacySecret: "alt", iss: "doku", env: {}, headers: { accept: "application/json", "x-internal-auth": "vom Aufrufer" } });
  assert.deepEqual(h, { accept: "application/json", "X-Internal-Auth": "alt", "X-Stack-Caller": "doku", "X-Origin-App": "doku" });
  const log = quietLog();
  const orig = console.warn;
  console.warn = log.warn;
  try {
    assert.equal(sa.signServiceToken({ iss: "doku", aud: "tickets", env: { SERVICE_KEY_DOKU: "kein-schluessel" } }), null);
  } finally { console.warn = orig; }
  assert.match(log.lines.join("\n"), /kein gültiger Ed25519-Schlüssel/);
});

test("eigene Identität: configure > SERVICE_APP > einziges SERVICE_KEY_<APP>", () => {
  assert.equal(sa.currentApp({ SERVICE_KEY_SITES_ADMIN: "x" }), "sites-admin");
  assert.equal(sa.currentApp({ SERVICE_KEY_A: "x", SERVICE_KEY_B: "y" }), "");
  assert.equal(sa.currentApp({ SERVICE_APP: "doku", SERVICE_KEY_TICKETS: "x" }), "doku");
  sa.configure({ app: "status", env: {}, log: quietLog() });
  assert.equal(sa.currentApp({ SERVICE_APP: "doku" }), "status");
});

test("authenticateService: gültiges Token → via token, req.serviceCaller gesetzt", () => {
  const log = quietLog();
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  const req = fakeReq({ "X-Service-Token": token });
  const r = sa.authenticateService(req, { app: "tickets", allow: ["doku"], legacy: "alt", env: envOf("tickets"), log });
  assert.deepEqual(r, { ok: true, iss: "doku", via: "token" });
  assert.equal(req.serviceCaller, "doku");
  assert.equal(req.serviceAuthVia, "token");
  assert.equal(log.lines.length, 0);
});

test("Übergang: altes Geheimnis wird angenommen und protokolliert (würde ablehnen)", () => {
  const log = quietLog();
  const req = fakeReq({ "X-Internal-Auth": "alt", "X-Origin-App": "doku" });
  const r = sa.authenticateService(req, { app: "tickets", legacy: ["anderes", "alt"], env: envOf("tickets"), log });
  assert.deepEqual(r, { ok: true, iss: "doku", via: "legacy" });
  assert.match(log.lines[0], /^service-auth: legacy akzeptiert \(würde ablehnen\) 10\.0\.0\.9 \/api\/internal\/x$/);
  // Zweite gleiche Anfrage: kein neuer Logeintrag (höchstens alle 10 Minuten je Pfad).
  sa.authenticateService(fakeReq({ "X-Internal-Auth": "alt" }), { app: "tickets", legacy: "alt", env: envOf("tickets"), log });
  assert.equal(log.lines.length, 1);
});

test("strict: altes Geheimnis → 401 mit Log; Token weiter gültig", () => {
  const log = quietLog();
  const env = envOf("tickets", { SERVICE_AUTH_STRICT: "1" });
  const r = sa.authenticateService(fakeReq({ "X-Internal-Auth": "alt", "X-Stack-Caller": "status" }), { app: "tickets", legacy: "alt", env, log });
  assert.deepEqual(r, { ok: false, status: 401, reason: "legacy" });
  assert.match(log.lines[0], /^service-auth: legacy abgelehnt status \/api\/internal\/x$/);
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  assert.equal(sa.authenticateService(fakeReq({ "X-Service-Token": token, "X-Internal-Auth": "alt" }), { app: "tickets", legacy: "alt", env, log }).via, "token");
});

test("strict ohne eigenen Schlüssel oder ohne SERVICE_PUBKEYS: prüft nur alt", () => {
  const log = quietLog();
  for (const env of [{ SERVICE_AUTH_STRICT: "1", SERVICE_PUBKEYS: PUBKEYS }, { SERVICE_AUTH_STRICT: "1", SERVICE_KEY_TICKETS: K.tickets.priv }]) {
    assert.equal(sa.isStrict("tickets", env), false);
    const r = sa.authenticateService(fakeReq({ "X-Internal-Auth": "alt" }), { app: "tickets", legacy: "alt", env, log });
    assert.equal(r.ok, true);
    assert.equal(r.via, "legacy");
  }
});

test("Allowlist: fremder iss → strict 403, im Übergang Rückfall auf das alte Geheimnis", () => {
  const log = quietLog();
  const mk = () => sa.signServiceToken({ iss: "customers", aud: "tickets", env: envOf("customers") });
  const strictEnv = envOf("tickets", { SERVICE_AUTH_STRICT: "1" });
  assert.deepEqual(sa.authenticateService(fakeReq({ "X-Service-Token": mk(), "X-Internal-Auth": "alt" }), { app: "tickets", allow: ["doku"], legacy: "alt", env: strictEnv, log }),
    { ok: false, status: 403, reason: "not-allowed", iss: "customers" });
  const req = fakeReq({ "X-Service-Token": mk(), "X-Internal-Auth": "alt", "X-Origin-App": "customers" });
  const r = sa.authenticateService(req, { app: "tickets", allow: ["doku"], legacy: "alt", env: envOf("tickets"), log });
  assert.equal(r.ok, true);
  assert.equal(r.via, "legacy");
  assert.equal(req.serviceCaller, null, "nicht erlaubter iss wird nicht als Aufrufer übernommen");
  assert.ok(log.lines.some((l) => /nicht in der Allowlist .*würde ablehnen/.test(l)));
  assert.equal(sa.authenticateService(fakeReq({ "X-Service-Token": mk() }), { app: "tickets", allow: ["doku"], env: envOf("tickets"), log }).status, 403);
});

test("weder Token noch Geheimnis → 401; leeres Geheimnis öffnet nie", () => {
  const log = quietLog();
  assert.deepEqual(sa.authenticateService(fakeReq({}), { app: "tickets", legacy: "alt", env: envOf("tickets"), log }), { ok: false, status: 401, reason: "missing" });
  assert.equal(sa.authenticateService(fakeReq({ "X-Internal-Auth": "" }), { app: "tickets", legacy: "", env: {}, log }).ok, false);
  assert.equal(sa.hasLegacySecret(fakeReq({ "X-Internal-Auth": "" }), [""]), false);
  const bad = sa.authenticateService(fakeReq({ "X-Service-Token": "v1.a.b" }), { app: "tickets", legacy: "alt", env: envOf("tickets"), log });
  assert.equal(bad.status, 401);
  assert.equal(bad.reason, "malformed");
});

test("trustCallerContext: Nutzer-Kopfzeilen nur vom legitimen Absender", () => {
  const log = quietLog();
  assert.equal(sa.trustCallerContext({ serviceAuthVia: "token", serviceCaller: "customers", get: () => "" }, ["customers"], { log }), true);
  const req = fakeReq({ "X-Console-Groups": "admins" });
  Object.assign(req, { serviceAuthVia: "token", serviceCaller: "status" });
  assert.equal(sa.trustCallerContext(req, ["customers"], { log }), false);
  assert.match(log.lines[0], /Nutzer-Kopfzeilen von status ignoriert/);
  assert.equal(sa.trustCallerContext({ serviceAuthVia: "legacy", get: () => "" }, ["customers"], { log }), true);
  assert.equal(sa.trustCallerContext({ get: () => "" }, ["customers"], { log }), false);
});

test("callerApp: per Token bestätigt vor dem alten Namen", () => {
  assert.equal(sa.callerApp({ serviceCaller: "doku", get: () => "tickets" }), "doku");
  assert.equal(sa.callerApp(fakeReq({ "X-Origin-App": "Tickets" })), "tickets");
  assert.equal(sa.callerApp(fakeReq({})), "");
});

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("serviceAuth + serviceFetch Ende zu Ende über HTTP (Token, Übergang, strict, 404-Modus)", async () => {
  const log = quietLog();
  const recvEnv = envOf("tickets");
  const app = express();
  app.get("/api/internal/ping", sa.serviceAuth({ app: "tickets", allow: ["doku"], legacy: () => ["alt"], env: recvEnv, log }), (req, res) => res.json({ caller: req.serviceCaller, via: req.serviceAuthVia }));
  app.get("/api/internal/hidden", sa.serviceAuth({ app: "tickets", allow: ["doku"], legacy: "alt", rejectStatus: 404, env: recvEnv, log }), (req, res) => res.json({ ok: true }));
  app.get("/redirect", (req, res) => res.redirect(302, "/api/internal/ping"));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const viaToken = await sa.serviceFetch("tickets", `${base}/api/internal/ping`, { iss: "doku", legacySecret: "alt", env: envOf("doku") });
    assert.deepEqual(await viaToken.json(), { caller: "doku", via: "token" });
    const viaLegacy = await sa.serviceFetch("tickets", `${base}/api/internal/ping`, { iss: "doku", legacySecret: "alt", env: {} });
    assert.deepEqual(await viaLegacy.json(), { caller: "doku", via: "legacy" });
    const none = await sa.serviceFetch("tickets", `${base}/api/internal/ping`, { iss: "doku", env: {} });
    assert.equal(none.status, 401);
    const hidden = await sa.serviceFetch("tickets", `${base}/api/internal/hidden`, { iss: "doku", env: {} });
    assert.equal(hidden.status, 404);
    const redirected = await sa.serviceFetch("tickets", `${base}/redirect`, { iss: "doku", env: {} });
    assert.equal(redirected.status, 302, "kein Redirect wird verfolgt");
    recvEnv.SERVICE_AUTH_STRICT = "1";
    const strictLegacy = await sa.serviceFetch("tickets", `${base}/api/internal/ping`, { iss: "doku", legacySecret: "alt", env: {} });
    assert.equal(strictLegacy.status, 401);
    const strictToken = await sa.serviceFetch("tickets", `${base}/api/internal/ping`, { iss: "doku", legacySecret: "alt", env: envOf("doku") });
    assert.equal(strictToken.status, 200);
  } finally {
    server.close();
  }
});

test("serviceFetch: URL aus <APP>_URL bzw. http://<app>:3000, Timeout und Verbindungsfehler mit Status", async () => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };
  await sa.serviceFetch("settings", "/api/internal/mail/status", { fetch: f, env: {}, iss: "doku" });
  await sa.serviceFetch("settings", "api/internal/x", { fetch: f, env: { SETTINGS_URL: "http://127.0.0.1:9/" }, iss: "doku" });
  await sa.serviceFetch("sites", "http://sites-gateway:3000/api/internal/search", { fetch: f, env: {}, iss: "customers", headers: new Headers({ Accept: "application/json" }) });
  assert.equal(calls[0].url, "http://settings:3000/api/internal/mail/status");
  assert.equal(calls[1].url, "http://127.0.0.1:9/api/internal/x");
  assert.equal(calls[2].url, "http://sites-gateway:3000/api/internal/search");
  assert.equal(calls[2].init.headers.accept, "application/json");
  assert.equal(calls[0].init.redirect, "manual");
  assert.ok(calls[0].init.signal, "Vorgabe-Timeout gesetzt");
  await assert.rejects(() => sa.serviceFetch("", "/x", { fetch: f }), TypeError);

  const hang = http.createServer(() => {}).listen(0, "127.0.0.1");
  await new Promise((r) => hang.once("listening", r));
  try {
    await assert.rejects(
      () => sa.serviceFetch("tickets", `http://127.0.0.1:${hang.address().port}/api/internal/x`, { timeoutMs: 100, env: {} }),
      (err) => err.status === 504 && err.service === "tickets",
    );
  } finally { hang.closeAllConnections(); hang.close(); }
  const closed = http.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => closed.once("listening", r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  await assert.rejects(() => sa.serviceFetch("tickets", `http://127.0.0.1:${port}/x`, { env: {} }), (err) => err.status === 502);
});

test("startupCheck warnt einmal bei fehlendem Schlüssel bzw. fehlenden SERVICE_PUBKEYS", () => {
  const log = quietLog();
  sa.startupCheck({ app: "doku", env: {}, log });
  sa.startupCheck({ app: "doku", env: {}, log });
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /SERVICE_KEY_DOKU fehlt/);
  sa.startupCheck({ app: "tickets", env: { SERVICE_KEY_TICKETS: K.tickets.priv }, log });
  assert.match(log.lines[1], /SERVICE_PUBKEYS fehlt/);
});

test("dieselbe Anfrage zweimal geprüft (Router + Route): kein Fehlalarm der Wiederholsperre", () => {
  const log = quietLog();
  const token = sa.signServiceToken({ iss: "doku", aud: "tickets", env: envOf("doku") });
  const req = fakeReq({ "X-Service-Token": token });
  const opts = { app: "tickets", allow: ["doku"], env: envOf("tickets", { SERVICE_AUTH_STRICT: "1" }), log };
  assert.equal(sa.authenticateService(req, opts).via, "token");
  assert.equal(sa.authenticateService(req, opts).via, "token");
  // Eine NEUE Anfrage mit demselben Token bleibt eine Wiederholung.
  assert.equal(sa.authenticateService(fakeReq({ "X-Service-Token": token }), opts).ok, false);
});
