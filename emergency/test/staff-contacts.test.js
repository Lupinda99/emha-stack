// „Aus Mitarbeiterprofil übernehmen" (Re-Audit S4): emergency liest die freigegebenen
// Kolleg:innen aus profile (nur lesend, CUSTOMERS_INTERNAL_SECRET) — gegen einen HTTP-Stub.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-staff-"));
process.env.INTERNAL_SECRET = "test";
const SECRET = "kundenstamm-test-secret";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

let stub;
let stubDown = false;
let seenAuth = null;
function createStub() {
  return http.createServer((req, res) => {
    const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(404, { error: "Nicht gefunden" });
    const u = new URL(req.url, "http://stub");
    if (u.pathname === "/api/internal/customers") return send(200, { version: 0, customers: [], contacts: [] });
    if (u.pathname === "/api/internal/staff-contacts") {
      seenAuth = req.headers["x-service-token"];
      if (stubDown) return send(500, { error: "kaputt" });
      return send(200, { contacts: [
        { username: "anna", name: "Anna Keller", email: "anna@example.test", telefon: "0731 1", mobil: "0171 2" },
        { username: "leer", name: "Ohne Nummer", email: "", telefon: "", mobil: "" },
      ] });
    }
    send(404, { error: "Nicht gefunden" });
  });
}

let app;
let server;
let base;
before(async () => {
  stub = createStub();
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${stub.address().port}`;
  process.env.CUSTOMERS_URL = url;
  process.env.PROFILE_URL = url;
  const { createApp } = require("../server");
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
  stub.close();
});

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "tester", "X-Authentik-Groups": "tool-emergency" };

test("GET /api/staff-contacts: freigegebene Kolleg:innen mit Nummer, über das Kundenstamm-Geheimnis", async () => {
  const r = await fetch(base + "/api/staff-contacts", { headers: AUTH });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.available, true);
  assert.deepEqual(data.contacts, [{ username: "anna", name: "Anna Keller", email: "anna@example.test", telefon: "0731 1", mobil: "0171 2" }]);
  assert.match(String(seenAuth), /^v1./, "Dienst-Token statt Geheimnis");
});

test("GET /api/staff-contacts: profile gestört → available false, leere Liste (kein Fehler)", async () => {
  stubDown = true;
  try {
    const data = await (await fetch(base + "/api/staff-contacts", { headers: AUTH })).json();
    assert.deepEqual(data, { available: false, contacts: [] });
  } finally {
    stubDown = false;
  }
});
