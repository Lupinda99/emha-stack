// client/customers-caller.js: stempelt Aufrufe an den Kundenstamm auf das eigene Geheimnis um.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { install, wrapFetch } = require("../client/customers-caller");

function recorder() {
  const calls = [];
  const f = async (input, init) => { calls.push({ input, init }); return { ok: true }; };
  return { f, calls };
}
const OPTS = { app: "tickets", secret: "own", legacy: "shared", baseUrl: "http://customers:3000" };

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

test("andere Dienste, Portal-Pfade, fremde Geheimnisse und Oberfläche bleiben unverändert", async () => {
  const { f, calls } = recorder();
  const w = wrapFetch(f, OPTS);
  const same = { headers: { "X-Internal-Auth": "shared" } };
  await w("http://runbooks:3000/api/internal/customers/1/summary", same);
  await w("http://customers:3000/api/internal/portal/contacts/1", same);
  await w("http://customers:3000/api/internal/customers", { headers: { "X-Internal-Auth": "other" } });
  await w("http://customers:3000/api/customers", same);
  await w("http://customers:3000/api/internal/customers");
  for (const c of calls.slice(0, 4)) assert.ok(c.init.headers["X-Internal-Auth"] !== "own");
  assert.equal(calls[4].init, undefined);
});

test("install(): ohne eigenes Geheimnis oder gleich dem gemeinsamen → nichts geändert", () => {
  const f = async () => {};
  const t1 = { fetch: f };
  assert.equal(install({ app: "go", env: { CUSTOMERS_INTERNAL_SECRET: "shared" }, target: t1 }), false);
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
