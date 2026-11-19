// Kundenportal Schritt 4: der enge Pfad, über den CUSTOMERS einen Kontakt zum Kundenportal
// einlädt.
//
// Review 2026-09-24, Befund 6: Auth EIGENES Geheimnis PORTAL_INVITE_SECRET -- NICHT mehr
// CUSTOMERS_INTERNAL_SECRET (das kennen mehrere Apps fürs Firmenlogo bei settings, unnötig breit
// für einen Mailversand-Pfad) und NICHT PORTAL_API_SECRET (das Portal selbst darf diesen Pfad nie
// erreichen: es kennt weder die Klartext-Adresse noch soll es eigenmächtig Einladungen verschicken).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-invite-");
require("@emha/stack-core/service-auth-testkit").install("settings");
const { createApp } = require("../server");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const nm = H.fakeNodemailer();
const CUSTOMERS = require("@emha/stack-core/service-auth-testkit").headers("doku", "settings"); // Dienst-Token einer anderen App (früher: das breite CUSTOMERS_INTERNAL_SECRET)
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "settings"); // Dienst-Token (vf-w3b-auth)
const INVITE = require("@emha/stack-core/service-auth-testkit").headers("customers", "settings"); // Dienst-Token (vf-w3b-auth)
const VALID_TOKEN = "a".repeat(43);
const VALID_LINK = `https://portal.example.test/anmelden#t=${VALID_TOKEN}`;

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

test("PORTAL_INVITE_SECRET öffnet invite-mail; CUSTOMERS_INTERNAL_SECRET/PORTAL_API_SECRET NICHT; ohne/falsches Geheimnis -> 403", async () => {
  const noAuth = await call("POST", "/api/internal/portal/invite-mail", { headers: {}, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(noAuth.status, 403);
  const withPortal = await call("POST", "/api/internal/portal/invite-mail", { headers: PORTAL, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(withPortal.status, 403, "das Portal selbst darf Einladungen nie auslösen können");
  // Befund 6: CUSTOMERS_INTERNAL_SECRET öffnete diesen Pfad vorher (dasselbe Geheimnis wie fürs
  // Firmenlogo) -- das ist unnötig breit (mehrere Apps kennen es) und wird seit der Trennung
  // abgelehnt.
  const withCustomersInternal = await call("POST", "/api/internal/portal/invite-mail", { headers: CUSTOMERS, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(withCustomersInternal.status, 403, "CUSTOMERS_INTERNAL_SECRET darf invite-mail nicht mehr öffnen");
  const ok = await call("POST", "/api/internal/portal/invite-mail", { headers: INVITE, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
});

test("fester Einladungstext, Link unverändert im Text, kein anderes Feld einschleusbar", async () => {
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/invite-mail", {
    headers: INVITE, body: { to: "kunde@example.com", link: VALID_LINK, subject: "Eingeschleuster Betreff" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(nm.sent.length, before + 1);
  const m = nm.sent.at(-1);
  assert.ok(!m.subject.includes("Eingeschleuster"));
  assert.ok(m.text.includes(VALID_LINK));
  assert.match(m.subject, /Kundenportal/);
});

test("link wird streng geprüft wie bei der Anmeldemail -> 400 bei falschem Host/Pfad/Token", async () => {
  const bad = ["https://boese-seite.example/anmelden#t=" + VALID_TOKEN, "https://portal.example.test/anmelden#t=zu-kurz", ""];
  let n = 0;
  for (const link of bad) {
    n += 1;
    const r = await call("POST", "/api/internal/portal/invite-mail", { headers: INVITE, body: { to: `bad-${n}@example.com`, link } });
    assert.equal(r.status, 400);
  }
});

// Tiefe-Audit A4 (customers, Befund 2): Hinweis an die bisherige Adresse eines Portal-Kontakts.
test("address-changed-mail: nur mit PORTAL_INVITE_SECRET, fester Text ohne Link, Rumpf nur {to}", async () => {
  const withPortal = await call("POST", "/api/internal/portal/address-changed-mail", { headers: PORTAL, body: { to: "alt@example.com" } });
  assert.equal(withPortal.status, 403, "das Portal selbst darf diesen Hinweis nie auslösen");
  const withCustomersInternal = await call("POST", "/api/internal/portal/address-changed-mail", { headers: CUSTOMERS, body: { to: "alt@example.com" } });
  assert.equal(withCustomersInternal.status, 403);
  const bad = await call("POST", "/api/internal/portal/address-changed-mail", { headers: INVITE, body: { to: "keine-adresse" } });
  assert.equal(bad.status, 400);
  const before = nm.sent.length;
  const ok = await call("POST", "/api/internal/portal/address-changed-mail", {
    headers: INVITE, body: { to: "alt@example.com", subject: "Eingeschleust", text: "https://boese.example" },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(nm.sent.length, before + 1);
  const m = nm.sent.at(-1);
  assert.match(m.subject, /Kundenportal/);
  assert.ok(!m.subject.includes("Eingeschleust"));
  assert.ok(!/https?:\/\//.test(m.text), "der Hinweis enthält keinen Link");
  assert.match(m.text, /nicht veranlasst/);
});
