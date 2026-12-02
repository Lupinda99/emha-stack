"use strict";
// „Mein Konto" in profile (Re-Audit S4): Benachrichtigungs-Vorlieben und Sicherheitsstand eines
// Nutzers über die interne API — nur mit dem internen Geheimnis.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-internal-account-");
const { createApp } = require("../server");
const { createClient, createDirectory } = require("../lib/authentik");
const { createFakeAuthentik } = require("../lib/authentik/fake");

let server;
let base;
let fake;
const call = H.caller(() => base);

before(async () => {
  fake = createFakeAuthentik({ token: "t-acc" });
  await fake.listen(3532);
  const usersDirectory = createDirectory({
    client: createClient({ baseUrl: "http://127.0.0.1:3532", token: "t-acc", publicHost: "auth.example.test" }),
    cacheMs: 0,
  });
  server = await H.listen(createApp({ directory: H.fakeDirectory(), usersDirectory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) server.close();
  if (fake) await fake.close();
});

test("user-notifications: lesen, eigene Wahl setzen und zurücksetzen, getrennt je Nutzer", async () => {
  let r = await call("GET", "/api/internal/user-notifications?user=b.keller", { headers: H.INTERNAL });
  assert.equal(r.status, 200);
  const ev = r.data.events.find((e) => e.event === "tickets.assigned");
  assert.ok(ev);
  assert.equal(ev.own, null);
  r = await call("PUT", "/api/internal/user-notifications?user=b.keller", { headers: H.INTERNAL, body: { "tickets.assigned": false, "inapp:tickets.assigned": false } });
  assert.equal(r.status, 200);
  const changed = r.data.events.find((e) => e.event === "tickets.assigned");
  assert.equal(changed.mail, false);
  assert.equal(changed.inapp, false);
  r = await call("GET", "/api/internal/user-notifications?user=a.other", { headers: H.INTERNAL });
  assert.equal(r.data.events.find((e) => e.event === "tickets.assigned").own, null, "anderer Nutzer unberührt");
  r = await call("PUT", "/api/internal/user-notifications?user=b.keller", { headers: H.INTERNAL, body: { "tickets.assigned": null } });
  assert.equal(r.data.events.find((e) => e.event === "tickets.assigned").own, null);
  r = await call("PUT", "/api/internal/user-notifications?user=b.keller", { headers: H.INTERNAL, body: { "gibt.es.nicht": true } });
  assert.equal(r.status, 400);
  r = await call("GET", "/api/internal/user-notifications", { headers: H.INTERNAL });
  assert.equal(r.status, 400);
});

test("user-security: letzte Anmeldung und aktiv, MFA als unbekannt (null)", async () => {
  const r = await call("GET", "/api/internal/user-security?user=b.keller", { headers: H.INTERNAL });
  assert.equal(r.status, 200);
  assert.equal(r.data.username, "b.keller");
  assert.equal(r.data.mfa, null);
  assert.ok("lastLogin" in r.data);
  assert.equal((await call("GET", "/api/internal/user-security?user=niemand", { headers: H.INTERNAL })).status, 404);
});

test("user-security: liefert die Authentik-uid des Kontos (C21, tickets bindet API-Schlüssel daran)", async () => {
  const ben = await call("GET", "/api/internal/user-security?user=b.keller", { headers: H.INTERNAL });
  const anna = await call("GET", "/api/internal/user-security?user=a.schmidt", { headers: H.INTERNAL });
  assert.match(ben.data.uid, /^[0-9a-f]{64}$/);
  assert.notEqual(ben.data.uid, anna.data.uid);
  // Benutzername neu vergeben (altes Konto weg, neues mit demselben Namen) → andere uid.
  const old = fake.state.users.find((u) => u.username === "b.keller");
  const saved = { ...old };
  try {
    old.pk = 777;
    const again = await call("GET", "/api/internal/user-security?user=b.keller", { headers: H.INTERNAL });
    assert.equal(again.data.username, "b.keller");
    assert.notEqual(again.data.uid, ben.data.uid);
  } finally {
    Object.assign(old, saved);
  }
});

test("beide Pfade ohne internes Geheimnis gesperrt (auch mit Proxy-Geheimnis)", async () => {
  for (const p of ["/api/internal/user-notifications?user=b.keller", "/api/internal/user-security?user=b.keller"]) {
    assert.equal((await call("GET", p, { headers: {} })).status, 403);
    assert.equal((await call("GET", p, { headers: H.ADMIN })).status, 403);
  }
});
