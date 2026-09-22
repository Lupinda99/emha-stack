// Client-Bibliothek client/stack-mail.js (Vertrag 5): nie werfen, { ok:false, reason } statt Fehler.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup();
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");
const { createStackMail } = require("../client/stack-mail");

const nm = H.fakeNodemailer();
let server;
let url;

before(async () => {
  server = await H.listen(createApp({ directory: H.fakeDirectory({ users: { ben: { username: "ben", email: "ben@x.de", isActive: true } } }), deps: { nodemailer: nm } }));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("Ohne Secret: { ok:false, reason:'kein-secret' }, kein Netzaufruf", async () => {
  let called = false;
  const c = createStackMail({ url, secret: "", fetch: async () => { called = true; } });
  assert.deepEqual(await c.sendMail({ to: "a@b.de", subject: "x", text: "y" }), { ok: false, reason: "kein-secret" });
  assert.equal((await c.mailStatus()).ok, false);
  assert.equal(called, false);
});

test("Nicht erreichbar: nicht-erreichbar statt Ausnahme", async () => {
  const c = createStackMail({ url: "http://127.0.0.1:1", secret: "test" });
  const r = await c.notify({ app: "tickets" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "nicht-erreichbar");
});

test("Ohne Konnektor: mailStatus configured=false, sendMail reason kein-konnektor", async () => {
  const c = createStackMail({ url, secret: "test" });
  assert.deepEqual(await c.mailStatus(), { ok: true, configured: false, kind: null, from: null, inbound: false });
  const r = await c.sendMail({ app: "tickets", to: "a@b.de", subject: "x", text: "y" });
  assert.deepEqual({ ok: r.ok, reason: r.reason, status: r.status }, { ok: false, reason: "kein-konnektor", status: 503 });
});

test("Mit Konnektor: Versand mit Buffer-Anhang und notify", async () => {
  const v = V.validateMailConfig({ kind: "smtp", smtp: { host: "smtp.firma.de", security: "starttls", from: "it@firma.de" } });
  connector.saveConfig(getDb(), v.value, "test");
  const c = createStackMail({ url, secret: "test" });
  assert.equal((await c.mailStatus({ fresh: true })).configured, true);
  const r = await c.sendMail({ app: "share", to: "a@b.de", subject: "Datei", text: "Hier", attachments: [{ filename: "a.txt", contentType: "text/plain", content: Buffer.from("inhalt") }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(nm.sent.at(-1).attachments[0].content.toString(), "inhalt");
  const n = await c.notify({ app: "share", event: "share.activity", recipients: { users: ["ben"] }, subject: "Abgerufen", text: "Ihre Freigabe wurde geladen." });
  assert.deepEqual(n, { ok: true, sent: 1, skipped: [], queued: 0 });
  const bad = await c.sendMail({ app: "share", to: "kein", subject: "x", text: "y" });
  assert.equal(bad.ok, false);
  assert.ok(bad.fields.to);
});

test("Kaputte Eingabe wirft nicht", async () => {
  const c = createStackMail({ url, secret: "test" });
  assert.equal((await c.sendMail(null)).ok, false);
});
