// Audit F4: Die Agent-Route für Dateiblöcke (PUT /api/agent/v1/transfers/:id/chunk) las bis zu 16 MB
// (per gzip aus wenigen KB aufgeblasen) BEVOR das Credential geprüft war. Jetzt: erst anmelden, dann
// lesen, und nie entpacken. Ohne Datenbank: echte files-routes.js, requireAgent als Stub mit dem
// Verhalten von agent-api.js (401 ohne Bearer, 413 über maxBytes per Content-Length).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const os = require("os");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const express = require("express");

let server, port;
const seen = [];

before(async () => {
  const app = express();
  const requireAgent = (handler, opts = {}) => async (req, res) => {
    seen.push(opts);
    if (req.get("authorization") !== "Bearer gut") return res.status(401).json({ error: "Ungültiges oder gesperrtes Credential." });
    const length = Number(req.get("content-length"));
    if (opts.maxBytes && Number.isFinite(length) && length > opts.maxBytes) return res.status(413).json({ error: "zu groß" });
    return handler(req, res, { id: 1, customer_id: 1 });
  };
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
  require("../files-routes").register(app, {
    pool, express, requirePermission: () => true, hasPermission: () => true, logAudit: async () => {},
    currentUser: () => "t", requireAgent, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), "f4-")),
  });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  port = server.address().port;
});
after(() => new Promise((r) => server.close(r)));

// Kopf mit großer Content-Length, aber nur wenige Bytes Körper: kommt die Antwort trotzdem, wurde
// vor der Anmeldung nichts gelesen (sonst wartete der Parser auf die fehlenden 16 MB).
function partialPut(headers, bodyBytes, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let data = "";
    const timer = setTimeout(() => { sock.destroy(); reject(new Error("keine Antwort — der Körper wurde vor der Anmeldung gelesen")); }, timeoutMs);
    sock.on("data", (d) => {
      data += d.toString("latin1");
      if (/\r\n\r\n/.test(data)) { clearTimeout(timer); sock.destroy(); resolve(Number(data.split(" ")[1])); }
    });
    sock.on("error", (err) => { clearTimeout(timer); reject(err); });
    const head = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n");
    sock.write(`PUT /api/agent/v1/transfers/00000000-0000-4000-8000-000000000000/chunk?offset=0 HTTP/1.1\r\nHost: x\r\n${head}\r\n\r\n`);
    sock.write(bodyBytes);
  });
}

test("ohne Credential: 401 sofort, ohne den angekündigten Körper zu lesen", async () => {
  const status = await partialPut({ "Content-Type": "application/octet-stream", "Content-Length": 16000000 }, Buffer.alloc(16));
  assert.equal(status, 401);
});

test("gzip-Körper ohne Credential: 401, nichts entpackt", async () => {
  const gz = zlib.gzipSync(Buffer.alloc(1024 * 1024));
  const status = await partialPut({ "Content-Type": "application/octet-stream", "Content-Encoding": "gzip", "Content-Length": gz.length }, gz);
  assert.equal(status, 401);
});

test("angemeldet, aber gzip: 415 statt Entpacken", async () => {
  const gz = zlib.gzipSync(Buffer.alloc(1024 * 1024));
  const status = await partialPut({ "Authorization": "Bearer gut", "Content-Type": "application/octet-stream", "Content-Encoding": "gzip", "Content-Length": gz.length }, gz);
  assert.equal(status, 415);
});

test("angemeldet, angekündigt über 16 MB: 413 aus der Anmeldeprüfung (maxBytes), vor dem Lesen", async () => {
  const status = await partialPut({ "Authorization": "Bearer gut", "Content-Type": "application/octet-stream", "Content-Length": 17 * 1024 * 1024 }, Buffer.alloc(16));
  assert.equal(status, 413);
  assert.ok(seen.some((o) => o.bucket === "transfer" && o.limit === 600 && o.maxBytes === 16 * 1024 * 1024), "Takt und Grenze wie bisher");
});

test("server.js: der globale JSON-Parser entpackt auf Agent-Pfaden nicht", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /const agentJson = express\.json\(\{ limit: "1mb", inflate: false \}\)/);
  assert.match(src, /if \(req\.path\.startsWith\("\/api\/agent\/v1\/"\)\) return agentJson\(req, res, next\);/);
});
