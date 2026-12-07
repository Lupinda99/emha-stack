"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// GET /api/internal/users (Paket rmm-p1-offboarding): doku fragt, wer in Authentik aktiv ist —
// nur mit dem internen Geheimnis, nur Kennung/Name/Mail/aktiv, keine Dienstkonten.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-internal-users-");
require("@emha/stack-core/service-auth-testkit").on("settings", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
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
  assert.deepEqual(Object.keys(clara).sort(), ["active", "email", "name", "superuser", "uid", "username"]);
  // Superuser-Merkmal (aus Authentik, nur aktive Konten): doku rechnet damit den Kundenkreis im
  // Hintergrund (Job-Besitzer, Regel-Anleger, Fernsteuerung) — Review W4 doku Nr. 2.
  assert.equal(r.data.users.find((u) => u.username === "a.schmidt").superuser, true);
  assert.equal(r.data.users.find((u) => u.username === "b.keller").superuser, false);
  assert.equal(clara.superuser, false);
});

test("interne Nutzerliste: ohne oder mit Proxy-Geheimnis gesperrt", async () => {
  assert.equal((await call("GET", "/api/internal/users", { headers: {} })).status, 403);
  assert.equal((await call("GET", "/api/internal/users", { headers: H.ADMIN })).status, 403);
});

test("interne Nutzerliste: Kundenstamm-Geheimnis bekommt nur Kennung und Namen aktiver Konten", async () => {
  const r = await call("GET", "/api/internal/users", { headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "settings") });
  assert.equal(r.status, 200);
  assert.ok(r.data.users.length > 0);
  assert.ok(!r.data.users.some((u) => u.username === "c.wagner"), "deaktiviertes Konto fehlt");
  // Alle aktiven Mitarbeiterkonten, unabhängig von Gruppen.
  assert.ok(r.data.users.some((u) => u.username === "a.schmidt"));
  assert.ok(r.data.users.some((u) => u.username === "b.keller"));
  for (const u of r.data.users) assert.deepEqual(Object.keys(u).sort(), ["name", "username"]);
  // Nur lesend und nur dieser Pfad.
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "settings") })).status, 403);
});
