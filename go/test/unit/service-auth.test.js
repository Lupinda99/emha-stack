// Paket service-auth: /api/internal/* von go nur per Dienst-Token vom Kundenstamm (im Übergang
// CUSTOMERS_INTERNAL_SECRET), Kundenliste an customers mit Token. Ohne Datenbank: hinter die
// Sperre aus routes/internal.js wird eine Testroute gehängt.
require("@emha/stack-core/service-auth-testkit").install("go"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const K = { go: pair(), customers: pair(), tickets: pair() };
process.env.SERVICE_KEY_GO = K.go.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");
require("@emha/stack-core/service-auth-testkit").install("go");

const express = require("express");
const sa = require("@emha/stack-core/service-auth");
const internal = require("../../routes/internal");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "go", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: K[iss].priv } }) });

test("Sperre: customers per Token ja, andere Dienste nein, altes Geheimnis nicht mehr (strikt ist Standard)", async () => {
  const app = express();
  internal.mount(app);
  app.get("/api/internal/__probe", (req, res) => res.json({ caller: req.serviceCaller }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (headers) => (await fetch(`${base}/api/internal/__probe`, { headers })).status;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await get(T("customers")), 200);
    assert.equal(await get(T("tickets")), 404);
    assert.equal(await get({ "X-Internal-Auth": "cust" }), 404, "strikt ist Standard");
    assert.equal(await get(T("customers")), 200);
  } finally {
    console.warn = warn;
    server.close();
  }
});

test("Kundenliste an customers mit Token (iss go)", async () => {
  const { createCustomersProxy } = require("../../lib/customers");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ customers: [] }), { status: 200 }); };
  await createCustomersProxy({ secret: "cust", fetchImpl, app: "go" }).list();
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "customers", env: process.env }), { ok: true, iss: "go" });
});
