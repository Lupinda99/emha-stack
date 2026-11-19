"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createStatusLink } = require("../lib/status-link");

async function fakeStatus(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers["x-service-token"], body: body ? JSON.parse(body) : null });
      handler(req, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { server, seen, base: `http://127.0.0.1:${server.address().port}` };
}

test("ohne Geheimnis kein Aufruf", async () => {
  const r = await createStatusLink({ baseUrl: "http://127.0.0.1:1" }).createMonitor({ host: "a.org", type: "ssl" });
  assert.equal(r.ok, false);
});

test("legt an und reicht Host/Typ/Kunde samt Geheimnis weiter", async () => {
  const { server, seen, base } = await fakeStatus((req, res) => {
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ monitor: { id: 7, name: "Zertifikat a.org" }, existing: false }));
  });
  try {
    const r = await createStatusLink({ baseUrl: base, secret: "s" }).createMonitor({ host: "a.org", type: "ssl", customerCentralId: "c1" });
    assert.deepEqual(r, { ok: true, monitor: { id: 7, name: "Zertifikat a.org" }, existing: false });
    assert.equal(seen[0].url, "/api/internal/monitors/from-lookup");
    assert.match(String(seen[0].auth), /^v1\./);
    assert.deepEqual(seen[0].body, { host: "a.org", type: "ssl", customerCentralId: "c1", createTicket: false });
  } finally {
    server.close();
  }
});

test("Fehlerantwort und Netzfehler werden zu ok:false mit Text", async () => {
  const { server, base } = await fakeStatus((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Ungültiger Host" }));
  });
  try {
    const r = await createStatusLink({ baseUrl: base, secret: "s" }).createMonitor({ host: "x", type: "ssl" });
    assert.deepEqual(r, { ok: false, error: "Ungültiger Host" });
  } finally {
    server.close();
  }
  const down = await createStatusLink({ baseUrl: "http://127.0.0.1:1", secret: "s" }).createMonitor({ host: "a.org", type: "ssl" });
  assert.deepEqual(down, { ok: false, error: "status ist nicht erreichbar" });
});
