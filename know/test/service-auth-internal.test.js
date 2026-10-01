// Paket service-auth: /api/internal/* von know per Dienst-Token mit Absender je Pfad
// (internalCallersFor), Portal-Pfade nur iss portal, Übergang und strict. Ohne Datenbank: die
// Middleware wird wie in server.js vor schlichte Test-Routen gehängt.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const APPS = ["know", "customers", "doku", "tickets", "portal", "status"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));
process.env.SERVICE_KEY_KNOW = KEYS.know.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const sa = require("../lib/service-auth");
const { createInternalAuthMiddleware, internalCallersFor } = require("../lib/customersInternal");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "know", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

let server;
let base;
before(async () => {
  const app = express();
  app.use("/api/internal", createInternalAuthMiddleware("cust-secret", internalCallersFor));
  app.all("/api/internal/*", (req, res) => res.json({ caller: sa.callerApp(req) }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const call = async (method, url, headers) => {
  const r = await fetch(base + url, { method, headers });
  return { status: r.status, data: r.status === 200 ? await r.json() : null };
};
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test("Absender je Pfad: search tickets/doku, assistant doku, Console customers, from-ticket tickets", () => quiet(async () => {
  assert.deepEqual(await call("GET", "/api/internal/search?q=x", T("tickets")), { status: 200, data: { caller: "tickets" } });
  assert.equal((await call("GET", "/api/internal/search?q=x", T("doku"))).status, 200);
  assert.equal((await call("POST", "/api/internal/assistant", T("doku"))).status, 200);
  assert.equal((await call("POST", "/api/internal/assistant", T("tickets"))).status, 403);
  assert.equal((await call("GET", "/api/internal/attention", T("customers"))).status, 200);
  assert.equal((await call("GET", "/api/internal/attention", T("status"))).status, 403);
  assert.equal((await call("POST", "/api/internal/entries/from-ticket", T("tickets"))).status, 200);
  assert.equal((await call("GET", "/api/internal/customers/c-1/summary", T("doku"))).status, 403);
}));

test("Übergang: CUSTOMERS_INTERNAL_SECRET wie bisher; strict lehnt es ab", () => quiet(async () => {
  assert.deepEqual(await call("GET", "/api/internal/attention", { "X-Internal-Auth": "cust-secret", "X-Origin-App": "customers" }), { status: 200, data: { caller: "customers" } });
  assert.equal((await call("GET", "/api/internal/attention", { "X-Internal-Auth": "falsch" })).status, 403);
  process.env.SERVICE_AUTH_STRICT = "1";
  try {
    assert.equal((await call("GET", "/api/internal/attention", { "X-Internal-Auth": "cust-secret" })).status, 403);
    assert.equal((await call("GET", "/api/internal/attention", T("customers"))).status, 200);
  } finally {
    delete process.env.SERVICE_AUTH_STRICT;
  }
}));

test("Absender: Kundenliste an customers und Tickets je Eintrag an tickets mit Token", async () => {
  const { ticketsForEntry } = require("../lib/ticketsInternal");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ tickets: [] }), { status: 200 }); };
  await ticketsForEntry(7, { secret: "cust-secret", fetchImpl });
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "tickets", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "know" });
});
