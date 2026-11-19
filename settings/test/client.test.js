// Client-Bibliothek client/stack-mail.js (Vertrag 5) gegen den echten Server: nie werfen,
// { ok:false, reason } statt Fehler. Konfiguration liest der Client bei jedem Aufruf aus der Umgebung.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup();
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");
const stackMail = require("@emha/stack-core/stack-mail");

const nm = H.fakeNodemailer();
let server;

before(async () => {
  server = await H.listen(createApp({ directory: H.fakeDirectory({ users: { ben: { username: "ben", email: "ben@x.de", isActive: true } } }), deps: { lookup: H.fakeLookup, nodemailer: nm } }));
  process.env.SETTINGS_URL = `http://127.0.0.1:${server.address().port}`;
  // Der Client spricht hier als tickets (eine App mit Mailversand laut lib/internal-callers.js).
  require("@emha/stack-core/service-auth-testkit").install("tickets");
  require("@emha/stack-core/service-auth").configure({ app: "tickets", log: { log() {}, warn() {} } });
});
after(() => server && server.close());

test("Ohne Secret: { ok:false, reason:'kein-secret' }", async () => {
  require("@emha/stack-core/service-auth-testkit").uninstall("tickets");
  assert.deepEqual(await stackMail.sendMail({ to: "a@b.de", subject: "x", text: "y" }), { ok: false, reason: "kein-secret" });
  assert.equal((await stackMail.mailStatus()).ok, false);
  require("@emha/stack-core/service-auth-testkit").install("tickets");
});

test("Nicht erreichbar: nicht-erreichbar statt Ausnahme", async () => {
  const saved = process.env.SETTINGS_URL;
  process.env.SETTINGS_URL = "http://127.0.0.1:1";
  const r = await stackMail.notify({ app: "tickets", event: "tickets.assigned" });
  assert.deepEqual(r, { ok: false, reason: "nicht-erreichbar" });
  process.env.SETTINGS_URL = saved;
});

test("Ohne Konnektor: configured=false, sendMail reason kein-konnektor (503)", async () => {
  assert.deepEqual(await stackMail.mailStatus(), { ok: true, configured: false, kind: null, from: null, inbound: false });
  const r = await stackMail.sendMail({ app: "tickets", to: "a@b.de", subject: "x", text: "y" });
  assert.deepEqual(r, { ok: false, status: 503, reason: "kein-konnektor" });
});

test("Mit Konnektor: Versand mit Anhang und notify", async () => {
  const v = V.validateMailConfig({ kind: "smtp", smtp: { host: "smtp.firma.de", security: "starttls", from: "it@firma.de" } });
  connector.saveConfig(getDb(), v.value, "test");
  assert.equal((await stackMail.mailStatus()).configured, true);
  const r = await stackMail.sendMail({ app: "share", to: "a@b.de", subject: "Datei", text: "Hier", attachments: [{ filename: "a.txt", contentType: "text/plain", contentBase64: Buffer.from("inhalt").toString("base64") }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(nm.sent.at(-1).attachments[0].content.toString(), "inhalt");
  const n = await stackMail.notify({ app: "share", event: "share.activity", recipients: { users: ["ben"] }, subject: "Abgerufen", text: "Ihre Freigabe wurde geladen." });
  assert.deepEqual(n, { ok: true, queued: false, sent: 1, skipped: [] });
  const bad = await stackMail.sendMail({ app: "share", to: "kein", subject: "x", text: "y" });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
});

test("Kaputte Eingabe wirft nicht", async () => {
  assert.equal((await stackMail.sendMail(null)).ok, false);
  assert.equal((await stackMail.notify(undefined)).ok, false);
});
