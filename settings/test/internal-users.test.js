"use strict";
// GET /api/internal/users (Paket rmm-p1-offboarding): doku fragt, wer in Authentik aktiv ist —
// nur mit dem internen Geheimnis, nur Kennung/Name/Mail/aktiv, keine Dienstkonten.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-internal-users-");
process.env.CUSTOMERS_INTERNAL_SECRET = "customers-test";
const { createApp } = require("../server");
const { createClient, createDirectory } = require("../lib/authentik");
const { createFakeAuthentik } = require("../lib/authentik/fake");

let server;
let base;
let fake;
const call = H.caller(() => base);

before(async () => {
  fake = createFakeAuthentik({ token: "t-int" });
  await fake.listen(3531);
  const usersDirectory = createDirectory({
    client: createClient({ baseUrl: "http://127.0.0.1:3531", token: "t-int", publicHost: "auth.example.test" }),
    cacheMs: 0,
  });
  server = await H.listen(createApp({ directory: H.fakeDirectory(), usersDirectory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) server.close();
  if (fake) await fake.close();
});

test("interne Nutzerliste: UID, aktiv/deaktiviert, ohne Dienstkonten und ohne Gruppen", async () => {
  const r = await call("GET", "/api/internal/users", { headers: H.INTERNAL });
  assert.equal(r.status, 200);
  const names = r.data.users.map((u) => u.username);
  assert.ok(names.includes("b.keller"));
  assert.ok(!names.includes("svc-settings"), "Dienstkonto fehlt");
  const clara = r.data.users.find((u) => u.username === "c.wagner");
  assert.equal(clara.active, false);
  assert.match(clara.uid, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(clara).sort(), ["active", "email", "name", "uid", "username"]);
});

test("interne Nutzerliste: ohne oder mit Proxy-Geheimnis gesperrt", async () => {
  assert.equal((await call("GET", "/api/internal/users", { headers: {} })).status, 403);
  assert.equal((await call("GET", "/api/internal/users", { headers: H.ADMIN })).status, 403);
});

test("interne Nutzerliste: Kundenstamm-Geheimnis bekommt nur Kennung und Namen aktiver Konten", async () => {
  const r = await call("GET", "/api/internal/users", { headers: { "X-Internal-Auth": "customers-test" } });
  assert.equal(r.status, 200);
  assert.ok(r.data.users.length > 0);
  assert.ok(!r.data.users.some((u) => u.username === "c.wagner"), "deaktiviertes Konto fehlt");
  // Nur wer den Kundenstamm öffnen darf (tool-customers, Admin-Gruppe, Superuser).
  assert.ok(r.data.users.some((u) => u.username === "a.schmidt"), "Admin ist Zuständiger");
  assert.ok(!r.data.users.some((u) => u.username === "b.keller"), "ohne tool-customers kein Zuständiger");
  for (const u of r.data.users) assert.deepEqual(Object.keys(u).sort(), ["name", "username"]);
  // Nur lesend und nur dieser Pfad.
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: { "X-Internal-Auth": "customers-test" } })).status, 403);
});
