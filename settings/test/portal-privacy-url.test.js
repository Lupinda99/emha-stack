// Bugfix 2026-09-24: der Datenschutz-Link im Fuss des Kundenportals liest die im Reiter
// "Unternehmen" hinterlegte URL ueber diesen einen, engen Pfad. Eigenes, aber schon bestehendes
// Geheimnis (PORTAL_API_SECRET, dasselbe wie fuers Firmenlogo) -- kein neues Geheimnis, und dieser
// Pfad liefert NUR die eine URL, nie den Rest der Unternehmensdaten.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-portal-privacy-");
require("@emha/stack-core/service-auth-testkit").on("settings", "customers", "tickets", "know", "runbooks", "emergency", "share", "status");
const { createApp } = require("../server");

const directory = H.fakeDirectory({
  users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } },
});
const nm = H.fakeNodemailer();
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "settings"); // Dienst-Token (vf-w3b-auth)

let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm } });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("ohne/mit falschem Geheimnis -> 403; PORTAL_API_SECRET oeffnet NICHT die allgemeine interne API", async () => {
  const noAuth = await call("GET", "/api/internal/company/privacy-url", { headers: {} });
  assert.equal(noAuth.status, 403);
  const wrong = await call("GET", "/api/internal/company/privacy-url", { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 403);
  const generalBlocked = await call("GET", "/api/internal/company", { headers: PORTAL });
  assert.equal(generalBlocked.status, 403, "PORTAL_API_SECRET oeffnet nur seine engen Pfade, nicht die ganze Firma");
});

test("ohne hinterlegte URL: {url:null}; nach dem Speichern liefert der Pfad NUR die URL", async () => {
  const empty = await call("GET", "/api/internal/company/privacy-url", { headers: PORTAL });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data, { url: null });

  const saved = await call("PUT", "/api/company", { body: { name: "Muster IT GmbH", privacyUrl: "www.muster.de/datenschutz" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  const r = await call("GET", "/api/internal/company/privacy-url", { headers: PORTAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { url: "https://www.muster.de/datenschutz" }, "nur das eine Feld, nie Adresse/Telefon/USt-ID/Signatur");
});
