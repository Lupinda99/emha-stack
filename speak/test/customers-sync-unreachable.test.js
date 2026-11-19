// CUSTOMERS_INTERNAL_SECRET ist gesetzt, aber CUSTOMERS_URL zeigt auf einen geschlossenen Port
// (ECONNREFUSED statt Timeout — hält den Test schnell). Anlegen muss dann 503 liefern statt
// irgendeinen anderen Fehler oder gar zu hängen.
require("@emha/stack-core/service-auth-testkit").install("speak", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const assert = require("node:assert/strict");

process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-unreachable-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");

let server;
let base;

before(async () => {
  // Einen Port kurz belegen und sofort wieder freigeben: garantiert unerreichbar (ECONNREFUSED),
  // ohne einen fest verdrahteten Port zu raten.
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const deadPort = blocker.address().port;
  await new Promise((resolve) => blocker.close(resolve));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${deadPort}`;

  const { app } = require("../server");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("503 bei nicht erreichbarem Kundenstamm", async () => {
  const res = await fetch(base + "/api/customers", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Internal-Auth": "test" },
    body: JSON.stringify({ name: "Unerreichbar GmbH" }),
  });
  assert.equal(res.status, 503);
  const data = await res.json();
  assert.equal(data.error, "Kundenstamm nicht erreichbar");
});
