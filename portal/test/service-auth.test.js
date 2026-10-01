"use strict";
// Paket service-auth: Verwaltungs-Endpunkte des Portals (/api/internal/contacts/*) nur per
// Dienst-Token von customers (im Übergang PORTAL_ADMIN_SECRET), App-Sperre am Caddy-Geheimnis;
// das Portal schickt seine Aufrufe an customers/tickets/know … mit Token für das jeweilige Ziel.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const K = { portal: pair(), customers: pair(), tickets: pair() };
process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-service-auth-"));
process.env.INTERNAL_SECRET = "test";
process.env.PORTAL_API_SECRET = "portal-api-secret";
process.env.PORTAL_ADMIN_SECRET = "portal-admin-secret";
process.env.SERVICE_KEY_PORTAL = K.portal.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");

const sa = require("../lib/service-auth");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "portal", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: K[iss].priv } }) });
let server;
let base;
before(async () => {
  const { createApp } = require("../server");
  const { getDb } = require("../lib/db");
  server = createApp({ db: getDb() }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
const get = async (url, headers) => (await fetch(base + url, { headers })).status;

test("Verwaltung: Token von customers ja, von tickets nein; Übergang; strict", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const url = "/api/internal/contacts/unbekannt/activity";
    assert.notEqual(await get(url, T("customers")), 404, "customers kommt durch die Sperre");
    assert.equal(await get(url, T("tickets")), 404);
    assert.notEqual(await get(url, { "X-Internal-Auth": "portal-admin-secret" }), 404, "Übergang");
    process.env.SERVICE_AUTH_STRICT = "1";
    try {
      assert.equal(await get(url, { "X-Internal-Auth": "portal-admin-secret" }), 404);
      assert.notEqual(await get(url, T("customers")), 404);
      assert.equal(await get("/api/me", T("customers")), 403, "Token öffnet die App-Sperre nicht");
    } finally {
      delete process.env.SERVICE_AUTH_STRICT;
    }
  } finally {
    console.warn = warn;
  }
});

test("Absender: Inhalte an know mit Token (iss portal, aud know), Kontext und Geheimnis reisen mit", async () => {
  const content = require("../lib/content-client");
  const orig = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, headers: init.headers }; return new Response("{}", { status: 200 }); };
  try {
    await content.getJson("know", { context: "ctx-123" }, "/anleitungen");
  } finally {
    globalThis.fetch = orig;
  }
  assert.match(seen.url, /\/api\/internal\/portal\/anleitungen$/);
  assert.deepEqual(sa.verifyServiceToken(seen.headers["X-Service-Token"], { aud: "know", env: process.env }), { ok: true, iss: "portal" });
  assert.equal(seen.headers["X-Portal-Context"], "ctx-123");
  assert.equal(seen.headers["X-Internal-Auth"], "portal-api-secret");
});
