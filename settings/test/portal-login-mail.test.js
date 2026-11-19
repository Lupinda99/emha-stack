// Review 2026-09-24, Befund 3: der einzige Pfad, über den das Kundenportal Mail verschicken darf.
// Eigenes, enges Geheimnis (PORTAL_API_SECRET, NICHT SETTINGS_INTERNAL_SECRET), Rumpf nur
// {to, link}, Betreff/Text baut settings selbst, `link` wird streng geprüft, eigene Mengenbremse.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-mail-");
require("@emha/stack-core/service-auth-testkit").on("settings", "customers", "tickets", "know", "runbooks", "emergency", "share", "status");
const { createApp } = require("../server");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const nm = H.fakeNodemailer();
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "settings"); // Dienst-Token (vf-w3b-auth)
const VALID_TOKEN = "a".repeat(43);
const VALID_LINK = `https://portal.example.test/anmelden#t=${VALID_TOKEN}`;

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm } });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  // SMTP konfigurieren, sonst gibt es nichts zu versenden (wie settings/test/api.test.js).
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password: "Sehr-Geheim-123", from: "it@firma.de" } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
after(() => server && server.close());

test("PORTAL_API_SECRET öffnet NUR seine zwei engen Pfade, nicht die allgemeine interne API; ohne/mit falschem Geheimnis -> 403", async () => {
  const withPortal = await call("POST", "/api/internal/mail/send", { headers: PORTAL, body: { app: "x", to: ["a@b.de"], subject: "x", text: "y" } });
  assert.equal(withPortal.status, 403, "PORTAL_API_SECRET öffnet den allgemeinen Mailversand NICHT");
  const withPortalNotify = await call("POST", "/api/internal/notify", { headers: PORTAL, body: {} });
  assert.equal(withPortalNotify.status, 403, "PORTAL_API_SECRET öffnet /api/internal/notify NICHT");
  const noAuth = await call("POST", "/api/internal/portal/login-mail", { headers: {}, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(noAuth.status, 403);
  const wrongAuth = await call("POST", "/api/internal/portal/login-mail", { headers: { "X-Internal-Auth": "falsch" }, body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(wrongAuth.status, 403);
  // Seit vf-w3b-auth: login-mail nur per Token von portal (lib/internal-callers.js) — ein anderer Dienst
  // (früher mit dem allgemeinen SETTINGS_INTERNAL_SECRET) kommt hier nicht mehr durch.
  const withGeneral = await call("POST", "/api/internal/portal/login-mail", { headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "settings"), body: { to: "kunde@example.com", link: VALID_LINK } });
  assert.equal(withGeneral.status, 403);
});

test("gültige Anfrage: fester Betreff/Text, Link unverändert im Text, kein anderes Feld einschleusbar", async () => {
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/login-mail", {
    headers: PORTAL,
    // subject/text/html sollen NIE aus der Anfrage übernommen werden, selbst wenn sie mitgeschickt werden.
    body: { to: "kunde@example.com", link: VALID_LINK, subject: "Eingeschleuster Betreff", text: "Eingeschleuster Text", html: "<script>alert(1)</script>" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(nm.sent.length, before + 1);
  const m = nm.sent.at(-1);
  assert.deepEqual(m.to, ["kunde@example.com"]);
  assert.ok(!m.subject.includes("Eingeschleuster"));
  assert.ok(!m.text.includes("Eingeschleuster"));
  assert.ok(m.text.includes(VALID_LINK), "der geprüfte Link muss im Text stehen");
  assert.match(m.subject, /Anmeldelink/);
  assert.ok(!/Code ein/.test(m.text), "ohne Code kein Code-Absatz");
});

test("Nahtstellen R3: optionaler 6-stelliger Code steht im Text; alles andere als genau 6 Ziffern → 400, keine Mail", async () => {
  const before = nm.sent.length;
  const r = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: "code@example.com", link: VALID_LINK, code: "042917" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(nm.sent.at(-1).text, /anderen Gerät[\s\S]*042 917/);
  assert.match(nm.sent.at(-1).text, /diesen Link und diesen Code niemals weiter/);
  for (const [i, code] of ["42917", "0429170", "04291a", 42917, "<a href=x>"].entries()) {
    const bad = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: `code${i}@example.com`, link: VALID_LINK, code } });
    assert.equal(bad.status, 400, String(code));
  }
  assert.equal(nm.sent.length, before + 1);
});

test("link wird streng geprüft: falscher Host, falscher Pfad, zweites Fragment, kein Token -> 400, keine Mail", async () => {
  const bad = [
    "https://boese-seite.example/anmelden#t=" + VALID_TOKEN,
    "https://portal.example.test/andere-seite#t=" + VALID_TOKEN,
    "https://portal.example.test/anmelden#t=" + VALID_TOKEN + "&x=1",
    "https://portal.example.test/anmelden#t=zu-kurz",
    "https://portal.example.test/anmelden",
    "javascript:alert(1)",
    "",
    null,
  ];
  // Je Versuch eine andere Adresse -- die Mengenbremse ist je Empfänger (5/h, eigener Test unten)
  // und soll hier nicht dazwischenfunken.
  let n = 0;
  for (const link of bad) {
    n += 1;
    const before = nm.sent.length;
    const r = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: `bad-link-${n}@example.com`, link } });
    assert.equal(r.status, 400, `link sollte abgelehnt werden: ${link}`);
    assert.equal(nm.sent.length, before, "bei abgelehntem Link darf keine Mail rausgehen");
  }
});

test("ungültige Empfängeradresse -> 400", async () => {
  const r = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: "keine-adresse", link: VALID_LINK } });
  assert.equal(r.status, 400);
});

test("Mengenbremse: 5 je Empfänger pro Stunde, danach 429 (unabhängig von anderen Empfängern)", async () => {
  const to = "bremse@example.com";
  for (let i = 0; i < 5; i += 1) {
    const r = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to, link: VALID_LINK } });
    assert.equal(r.status, 200, `Versuch ${i + 1} sollte noch durchgehen`);
  }
  const sixth = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to, link: VALID_LINK } });
  assert.equal(sixth.status, 429);
  // Ein anderer Empfänger ist von der Bremse des ersten unberührt.
  const other = await call("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: "andere@example.com", link: VALID_LINK } });
  assert.equal(other.status, 200);
});

test("ein Fehlschlag beim Versand loggt nur eine Fehlerklasse, nie den rohen Text der Gegenstelle (Befund 11)", async () => {
  const failing = H.fakeNodemailer({ fail: "535 Authentication failed for user it@firma.de password Sehr-Geheim-123" });
  const failApp = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: failing } });
  const failServer = await H.listen(failApp);
  const failBase = `http://127.0.0.1:${failServer.address().port}`;
  const failCall = H.caller(() => failBase);
  try {
    await failCall("PUT", "/api/mail", { body: { kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password: "Sehr-Geheim-123", from: "it@firma.de" } } });
    const captured = [];
    const orig = console.error;
    console.error = (...args) => captured.push(args.map(String).join(" "));
    try {
      const r = await failCall("POST", "/api/internal/portal/login-mail", { headers: PORTAL, body: { to: "kunde@example.com", link: VALID_LINK } });
      assert.equal(r.status, 502);
      assert.equal(r.data.error, "Versand fehlgeschlagen.", "die Antwort trägt nur eine feste, unverfängliche Meldung");
      const joined = captured.join("\n");
      assert.ok(!joined.includes("Sehr-Geheim-123"), "das Passwort aus dem SMTP-Fehler darf nie geloggt werden");
      assert.ok(!joined.includes("Authentication failed"), "der rohe SMTP-Fehlertext darf nie geloggt werden");
    } finally {
      console.error = orig;
    }
  } finally {
    await new Promise((r) => failServer.close(r));
  }
});
