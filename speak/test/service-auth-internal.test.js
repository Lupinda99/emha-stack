// Paket service-auth: Kachel und Suche von speak nur per Dienst-Token vom Kundenstamm (im
// CUSTOMERS_INTERNAL_SECRET öffnet nichts mehr), App-Sperre am Caddy-Geheimnis.
require("@emha/stack-core/service-auth-testkit").install("speak", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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
const K = { speak: pair(), customers: pair(), tickets: pair() };
process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-service-auth-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.SERVICE_KEY_SPEAK = K.speak.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");

const { app } = require("../server");
const sa = require("@emha/stack-core/service-auth");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "speak", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: K[iss].priv } }) });

let server;
let base;
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const get = async (url, headers) => (await fetch(base + url, { headers })).status;

test("Suche: customers per Token ja, andere nein; altes Geheimnis nicht (strikt ist Standard)", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await get("/api/internal/search?q=ansage", T("customers")), 200);
    assert.equal(await get("/api/internal/search?q=ansage", T("tickets")), 404);
    assert.equal(await get("/api/internal/search?q=ansage", { "X-Internal-Auth": "cust" }), 404);
    assert.equal(await get("/api/internal/search?q=ansage", T("customers")), 200);
    assert.equal(await get("/api/customers", { ...T("customers"), "X-Authentik-Username": "a" }), 403, "Token öffnet die App-Sperre nicht");
  } finally {
    console.warn = warn;
  }
});
