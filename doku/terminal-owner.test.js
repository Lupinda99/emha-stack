// Audit C8: Ein Live-Terminal gehört dem Konto, das es geöffnet hat — gebunden an die Authentik-Kennung
// (X-Authentik-Uid), nicht nur an Mail/Name; jede Ein-/Ausgabe verlangt weiter das Recht der Shell.
// Ohne Datenbank: echte rmm/terminal-routes.js + lib/terminal-hub.js, Pool als Stub.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const express = require("express");
const hub = require("./lib/terminal-hub");

let server, base;
let perms = new Set(["rmm.terminal.powershell"]);

before(async () => {
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  require("./rmm/terminal-routes").register(app, {
    pool: { query: async () => ({ rows: [], rowCount: 1 }) }, express, logAudit: async () => {},
    currentUser: (req) => String(req.get("X-Authentik-Email") || req.get("X-Authentik-Username") || ""),
    requirePermission: (_req, res, p) => (perms.has(p) ? true : (res.status(403).json({ error: "Dafür fehlt das Recht.", permission: p }), false)),
    requireAgent: () => (_req, res) => res.status(401).end(),
  });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const input = (sid, headers) => fetch(`${base}/api/terminal/${sid}/input`, {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ text: "whoami" }),
});
const alice = { "X-Authentik-Uid": "uid-alice", "X-Authentik-Username": "alice", "X-Authentik-Email": "it@example.test" };

test("gleiche Mail, anderes Konto (andere Uid) → 404, keine Eingabe", async () => {
  perms = new Set(["rmm.terminal.powershell"]);
  const sid = crypto.randomUUID();
  const s = hub.create(sid, { agentId: 1, openedBy: "it@example.test", openedByUid: "uid-alice", shell: "powershell" });
  const res = await input(sid, { "X-Authentik-Uid": "uid-mallory", "X-Authentik-Username": "mallory", "X-Authentik-Email": "it@example.test" });
  assert.equal(res.status, 404);
  assert.equal(s.input.length, 0);
  const ok = await input(sid, alice);
  assert.equal(ok.status, 200, "der Eröffner selbst wie bisher");
  assert.equal(s.input.length, 1);
});

test("Eröffner ohne das Shell-Recht (entzogen) → 403, keine Eingabe", async () => {
  const sid = crypto.randomUUID();
  const s = hub.create(sid, { agentId: 1, openedBy: "it@example.test", openedByUid: "uid-alice", shell: "powershell" });
  perms = new Set(["rmm.view"]);
  try {
    const res = await input(sid, alice);
    assert.equal(res.status, 403);
    assert.equal(s.input.length, 0);
  } finally {
    perms = new Set(["rmm.terminal.powershell"]);
  }
});
