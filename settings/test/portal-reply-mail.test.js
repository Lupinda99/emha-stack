// Kundenportal Schritt 3: der enge Pfad, über den TICKETS einen Portal-Kontakt über eine neue
// Techniker-Antwort informiert (fester Text, ohne Inhalt der Antwort).
//
// Review 2026-09-24, Befund 6: Auth EIGENES Geheimnis PORTAL_NOTIFY_SECRET -- NICHT mehr
// PORTAL_API_SECRET (das kennt auch das Portal selbst für login-mail; mit PORTAL_API_SECRET hätte
// ein kompromittiertes Portal diesen Pfad also selbst erreichen können), NICHT
// SETTINGS_INTERNAL_SECRET, NICHT CUSTOMERS_INTERNAL_SECRET.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-reply-");
require("@emha/stack-core/service-auth-testkit").install("settings");
const { createApp } = require("../server");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const nm = H.fakeNodemailer();
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("tickets", "settings"); // Dienst-Token (vf-w3b-auth)
const PORTAL_LOGIN = require("@emha/stack-core/service-auth-testkit").headers("portal", "settings"); // Dienst-Token (vf-w3b-auth)
const CUSTOMERS = require("@emha/stack-core/service-auth-testkit").headers("customers", "settings"); // Dienst-Token (vf-w3b-auth)
const VALID_REF = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const VALID_LINK = `https://portal.example.test/ticket.html?ref=${VALID_REF}`;

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm } });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password: "Sehr-Geheim-123", from: "it@firma.de" } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
after(() => server && server.close());

test("PORTAL_NOTIFY_SECRET öffnet reply-notify; PORTAL_API_SECRET/CUSTOMERS_INTERNAL_SECRET NICHT; ohne/falsches Geheimnis -> 403", async () => {
  const noAuth = await call("POST", "/api/internal/portal/reply-notify", { headers: {}, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(noAuth.status, 403);
  const wrongAuth = await call("POST", "/api/internal/portal/reply-notify", { headers: { "X-Internal-Auth": "falsch" }, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(wrongAuth.status, 403);
  const withCustomers = await call("POST", "/api/internal/portal/reply-notify", { headers: CUSTOMERS, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(withCustomers.status, 403, "CUSTOMERS_INTERNAL_SECRET darf reply-notify nicht öffnen -- nur tickets soll diesen Pfad erreichen");
  // Befund 6: das Portal kennt PORTAL_API_SECRET (für login-mail) -- dieses Geheimnis darf
  // reply-notify seit der Trennung NICHT mehr öffnen, sonst könnte das Portal sich selbst
  // Benachrichtigungsmails an jede hinterlegte Adresse schicken lassen.
  const withPortalLogin = await call("POST", "/api/internal/portal/reply-notify", { headers: PORTAL_LOGIN, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(withPortalLogin.status, 403, "PORTAL_API_SECRET darf reply-notify nicht mehr öffnen -- das kennt auch das Portal selbst");
  const ok = await call("POST", "/api/internal/portal/reply-notify", { headers: PORTAL, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
});

test("fester Text ohne Inhalt, Link unverändert im Text, kein anderes Feld einschleusbar", async () => {
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/reply-notify", {
    headers: PORTAL,
    body: { to: "kunde@example.com", link: VALID_LINK, subject: "Eingeschleuster Betreff", text: "Der Techniker schrieb: geheime Antwort" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(nm.sent.length, before + 1);
  const m = nm.sent.at(-1);
  assert.ok(!m.subject.includes("Eingeschleuster"));
  assert.ok(!m.text.includes("geheime Antwort"), "der Inhalt der Antwort darf nie in der Benachrichtigung stehen");
  assert.ok(m.text.includes(VALID_LINK));
});

test("link wird streng geprüft: falscher Host/Pfad, keine UUID, fremder Anmeldelink -> 400, keine Mail", async () => {
  const bad = [
    "https://boese-seite.example/ticket.html?ref=" + VALID_REF,
    "https://portal.example.test/anmelden#t=" + "a".repeat(43),
    "https://portal.example.test/ticket.html?ref=nicht-uuid",
    "https://portal.example.test/ticket.html?ref=" + VALID_REF + "&x=1",
    "",
  ];
  let n = 0;
  for (const link of bad) {
    n += 1;
    const before = nm.sent.length;
    const r = await call("POST", "/api/internal/portal/reply-notify", { headers: PORTAL, body: { to: `bad-${n}@example.com`, link } });
    assert.equal(r.status, 400, `link sollte abgelehnt werden: ${link}`);
    assert.equal(nm.sent.length, before);
  }
});
