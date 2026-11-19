// client/customers-caller.js: stempelt Aufrufe an den Kundenstamm auf das eigene Geheimnis um.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { install, wrapFetch } = require("@emha/stack-core/customers-caller");

function recorder() {
  const calls = [];
  const f = async (input, init) => { calls.push({ input, init }); return { ok: true }; };
  return { f, calls };
}
const OPTS = { app: "tickets", secret: "own", baseUrl: "http://customers:3000" };

test("Aufruf an customers /api/internal/* mit gemeinsamem Geheimnis → eigenes + X-Stack-Caller", async () => {
  const { f, calls } = recorder();
  const w = wrapFetch(f, OPTS);
  await w("http://customers:3000/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "shared", "X-Origin-App": "tickets", accept: "application/json" } });
  const h = calls[0].init.headers;
  assert.equal(h["X-Internal-Auth"], "own");
  assert.equal(h["X-Stack-Caller"], "tickets");
  assert.equal(h["X-Origin-App"], "tickets");
  assert.equal(h.accept, "application/json");
});

test("Headers-Objekt und kleingeschriebene Schlüssel werden ebenso umgestempelt", async () => {
  const { f, calls } = recorder();
  const w = wrapFetch(f, OPTS);
  await w("http://customers:3000/api/internal/tags", { headers: new Headers({ "x-internal-auth": "shared" }) });
  assert.equal(calls[0].init.headers.get("x-internal-auth"), "own");
  await w(new URL("http://customers:3000/api/internal/tags"), { headers: { "x-internal-auth": "shared" } });
  assert.equal(calls[1].init.headers["X-Internal-Auth"], "own");
  assert.equal(calls[1].init.headers["x-internal-auth"], undefined);
});

test("andere Dienste, Portal-Pfade und Oberfläche bleiben unverändert", async () => {
  const { f, calls } = recorder();
  const w = wrapFetch(f, OPTS);
  const same = { headers: { "X-Internal-Auth": "shared" } };
  await w("http://runbooks:3000/api/internal/customers/1/summary", same);
  await w("http://customers:3000/api/internal/portal/contacts/1", same);
  await w("http://customers:3000/api/customers", same);
  for (const c of calls) assert.equal(c.init.headers["X-Internal-Auth"], "shared");
});

test("an customers wird nach URL gestempelt, egal welches oder ob ein Geheimnis gesetzt war", async () => {
  const { f, calls } = recorder();
  const w = wrapFetch(f, OPTS);
  await w("http://customers:3000/api/internal/customers", { headers: { "X-Internal-Auth": "other" } });
  await w("http://customers:3000/api/internal/customers");
  await w("http://customers:3000/api/internal/events", { method: "POST", headers: [["x-stack-caller", "fake"]] });
  for (const c of calls) {
    assert.equal(c.init.headers["X-Internal-Auth"], "own");
    assert.equal(c.init.headers["X-Stack-Caller"], "tickets");
    assert.equal(c.init.headers["x-stack-caller"], undefined);
  }
  assert.equal(calls[2].init.method, "POST");
});

test("install(): ohne eigenes Geheimnis oder gleich dem gemeinsamen → nichts geändert", () => {
  const f = async () => {};
  const t1 = { fetch: f };
  assert.equal(install({ app: "go", env: { CUSTOMERS_INTERNAL_SECRET: "shared" }, target: t1 }), false);
  // ohne gemeinsames Geheimnis reicht das eigene (Vorbereitung auf dessen Entfernung)
  const t3 = { fetch: f };
  assert.equal(install({ app: "go", env: { CUSTOMERS_CALLER_SECRET: "own" }, target: t3 }), true);
  assert.equal(t1.fetch, f);
  const t2 = { fetch: f };
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(install({ app: "go", env: { CUSTOMERS_INTERNAL_SECRET: "x", CUSTOMERS_CALLER_SECRET: "x" }, target: t2 }), false); }
  finally { console.warn = warn; }
  assert.equal(t2.fetch, f);
});

test("install(): mit eigenem Geheimnis genau einmal gewickelt", async () => {
  const { f, calls } = recorder();
  const t = { fetch: f };
  const env = { CUSTOMERS_INTERNAL_SECRET: "shared", CUSTOMERS_CALLER_SECRET: "own", CUSTOMERS_URL: "http://customers:3000/" };
  assert.equal(install({ app: "go", env, target: t }), true);
  assert.equal(install({ app: "go", env, target: t }), false);
  await t.fetch("http://customers:3000/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "shared" } });
  assert.equal(calls[0].init.headers["X-Internal-Auth"], "own");
  assert.equal(calls[0].init.headers["X-Stack-Caller"], "go");
});

// Paket service-auth: der Wrapper setzt zusätzlich das Dienst-Token (aud customers), wenn die
// Aufrufstelle keins mitgibt, und legt die Identität für service-auth.js fest.
const crypto = require("node:crypto");
const sa = require("@emha/stack-core/service-auth");
function keyEnv(app) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    [`SERVICE_KEY_${app.toUpperCase()}`]: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    SERVICE_PUBKEYS: `${app}:${publicKey.export({ format: "der", type: "spki" }).toString("base64")}`,
  };
}

test("Dienst-Token: fehlt es, setzt der Wrapper eins für customers; vorhandenes bleibt", async () => {
  const env = keyEnv("tickets");
  const { f, calls } = recorder();
  const w = wrapFetch(f, { ...OPTS, env });
  await w("http://customers:3000/api/internal/customers", { headers: { accept: "application/json" } });
  await w("http://customers:3000/api/internal/customers", { headers: { "X-Service-Token": "vom-aufrufer" } });
  await w("http://customers:3000/api/internal/tags", { headers: new Headers() });
  const t = calls[0].init.headers["X-Service-Token"];
  assert.deepEqual(sa.verifyServiceToken(t, { aud: "customers", env }), { ok: true, iss: "tickets" });
  assert.equal(calls[1].init.headers["X-Service-Token"], "vom-aufrufer");
  assert.ok(calls[2].init.headers.get("x-service-token"));
});

test("install(): legt die Identität fest; nur mit Dienstschlüssel (ohne Geheimnis) wird für das Token gewickelt", async () => {
  sa._reset();
  const env = { ...keyEnv("labels"), CUSTOMERS_URL: "http://customers:3000" };
  const { f, calls } = recorder();
  const t = { fetch: f };
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(install({ app: "labels", env, target: t }), true); } finally { console.warn = warn; }
  assert.equal(sa.currentApp({}), "labels");
  await t.fetch("http://customers:3000/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "shared" } });
  assert.equal(calls[0].init.headers["X-Internal-Auth"], undefined, "mit Token geht kein altes Geheimnis mehr mit (strikt ist Standard)");
  assert.equal(calls[0].init.headers["X-Stack-Caller"], undefined);
  assert.ok(calls[0].init.headers["X-Service-Token"]);
});
