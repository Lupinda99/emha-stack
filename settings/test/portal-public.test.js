// Audit TK-02: Der Fuß des Kundenportals zeigt den Absender (Firmenname, Telefon, Impressum,
// Datenschutz); seit Design-Welle 4 liest der Ausweg der Abrufseiten von share und pass (TX-10) dieselbe
// Antwort und zeigt zusätzlich die E-Mail der Firma. settings liefert GET /api/internal/company/portal-public
// nur an portal, share und pass und AUSSCHLIESSLICH diese fünf Felder, nie Adresse, USt-ID, Absendername,
// Signatur oder Geschäftszeiten.
"use strict";
const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-public-");
const { createApp } = require("../server");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const PORTAL = kit.headers("portal", "settings");
const PATH = "/api/internal/company/portal-public";

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("nur portal, share, pass: ohne Token, mit altem Geheimnis oder als andere App -> 403", async () => {
  assert.equal((await call("GET", PATH, { headers: {} })).status, 403);
  assert.equal((await call("GET", PATH, { headers: { "X-Internal-Auth": "falsch" } })).status, 403);
  for (const other of ["tickets", "customers", "status", "doku"]) {
    const r = await call("GET", PATH, { headers: kit.headers(other, "settings") });
    assert.equal(r.status, 403, `${other} darf den Portal-Fuß nicht lesen`);
  }
  // share und pass (Ausweg der Abrufseiten) lesen dieselbe schmale Antwort.
  for (const app of ["share", "pass"]) assert.equal((await call("GET", PATH, { headers: kit.headers(app, "settings") })).status, 200, app);
  // Der Portal-Token öffnet weiter nicht die ganze Firma.
  assert.equal((await call("GET", "/api/internal/company", { headers: PORTAL })).status, 403);
});

test("leere Firmendaten: fünf leere Werte, kein Fehler", async () => {
  const r = await call("GET", PATH, { headers: PORTAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { name: null, phone: null, email: null, imprintUrl: null, privacyUrl: null });
});

test("gefüllte Firmendaten: genau Name, Telefon, E-Mail, Impressum und Datenschutz -- sonst nichts", async () => {
  const saved = await call("PUT", "/api/company", {
    body: {
      name: "Muster IT GmbH", street: "Hauptstraße 1", zip: "89073", city: "Ulm", phone: "+49 731 123456",
      email: "info@muster.example", website: "www.muster.de", vatId: "DE123456789",
      senderName: "Muster IT Service", signature: "Geheime Signatur",
      imprintUrl: "www.muster.de/impressum", privacyUrl: "www.muster.de/datenschutz",
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.company.imprintUrl, "https://www.muster.de/impressum");

  const r = await call("GET", PATH, { headers: PORTAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, {
    name: "Muster IT GmbH",
    phone: "+49 731 123456",
    email: "info@muster.example",
    imprintUrl: "https://www.muster.de/impressum",
    privacyUrl: "https://www.muster.de/datenschutz",
  });
  const raw = JSON.stringify(r.data);
  for (const secret of ["Hauptstraße", "89073", "DE123456789", "Muster IT Service", "Geheime Signatur", "hours"]) {
    assert.ok(!raw.includes(secret), `${secret} darf nicht in der öffentlichen Antwort landen`);
  }
});

test("ungültige Impressum-Adresse wird vor dem Speichern abgelehnt", async () => {
  const bad = await call("PUT", "/api/company", { body: { name: "Muster IT GmbH", imprintUrl: "javascript:alert(1)" } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields && bad.data.fields.imprintUrl);
  const r = await call("GET", PATH, { headers: PORTAL });
  assert.equal(r.data.imprintUrl, "https://www.muster.de/impressum", "der alte Wert bleibt stehen");
});
