"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup();
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");
const inbound = require("../lib/inbound");
const { createImap } = require("../lib/smtp");

const RAW = (subject, from = "kunde@example.com") =>
  Buffer.from(
    `From: Kunde <${from}>\r\nTo: service@firma.de\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/\W/g, "")}@kunde>\r\n` +
      `In-Reply-To: <alt@firma>\r\nReferences: <a@firma> <alt@firma>\r\nAuto-Submitted: no\r\nDate: Tue, 22 Sep 2026 10:00:00 +0200\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=XX\r\n\r\n--XX\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nDrucker geht nicht.\r\n` +
      `--XX\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="log.txt"\r\n\r\nFehler 42\r\n--XX--\r\n`
  );

// Attrappe von imapflow: Postfach mit UIDs → Rohnachricht, merkt gesetzte Flags.
function fakeImapflow(mailbox) {
  const flagged = [];
  class ImapFlow {
    constructor(opts) {
      this.opts = opts;
    }
    async connect() {}
    async logout() {}
    async status() {
      return { messages: Object.keys(mailbox).length, unseen: Object.keys(mailbox).length };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search() {
      return Object.keys(mailbox).map(Number).filter((uid) => !flagged.includes(String(uid)));
    }
    async fetchOne(uid, what) {
      const raw = mailbox[uid];
      return what.source ? { uid: Number(uid), source: raw } : { uid: Number(uid), size: raw.length };
    }
    async messageFlagsAdd(range, flags) {
      if (flags.includes("\\Seen")) flagged.push(range.uid);
    }
  }
  return { imapflow: { ImapFlow }, flagged, lookup: H.fakeLookup };
}

before(() => {
  const db = getDb();
  const v = V.validateMailConfig({
    kind: "smtp",
    inboundToTickets: true,
    smtp: { host: "smtp.firma.de", security: "tls", from: "service@firma.de" },
    imap: { enabled: true, host: "imap.firma.de", user: "service@firma.de", password: "imap-pw" },
  });
  assert.equal(v.errors, undefined, JSON.stringify(v.errors));
  connector.saveConfig(db, v.value, "test");
});

function ticketsFake(statusFor) {
  const posts = [];
  const fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    posts.push({ url, headers: opts.headers, body });
    const s = statusFor(body);
    if (s === "down") throw new Error("ECONNREFUSED");
    return new Response(JSON.stringify({ ok: s < 300 }), { status: s });
  };
  return { fetch, posts };
}

test("toPayload: Vertragsformat 5.5 mit Anhang als base64 und Header für die Auto-Antwort-Erkennung", async () => {
  const { simpleParser } = require("mailparser");
  const p = inbound.toPayload(await simpleParser(RAW("Drucker")));
  assert.deepEqual(p.from, { name: "Kunde", address: "kunde@example.com" });
  assert.deepEqual(p.to, [{ name: "", address: "service@firma.de" }]);
  assert.equal(p.messageId, "<Drucker@kunde>");
  assert.equal(p.inReplyTo, "<alt@firma>");
  assert.deepEqual(p.references, ["<a@firma>", "<alt@firma>"]);
  assert.match(p.text, /Drucker geht nicht/);
  assert.equal(p.attachments.length, 1);
  assert.equal(Buffer.from(p.attachments[0].contentBase64, "base64").toString().trim(), "Fehler 42");
  assert.equal(p.headers["auto-submitted"], "no");
  assert.equal(p.date, "2026-09-22T08:00:00.000Z");
});

// Review 2026-09-24, Befund 3: tickets braucht diesen Header, um contact_central_id nur bei
// bestätigtem Absender automatisch zu setzen (lib/mail-inbound.js mxAuthenticated()) -- ohne
// Weiterreichung hier käme er nie an, egal was der echte Mail-Eingang liefert.
test("toPayload: authentication-results wird für die MX-Bestätigung des Absenders weitergereicht", async () => {
  const { simpleParser } = require("mailparser");
  const raw = Buffer.from(
    `From: Kunde <kunde@example.com>\r\nTo: service@firma.de\r\nSubject: Drucker\r\nMessage-ID: <auth1@kunde>\r\n` +
      `Authentication-Results: mx.firma.de; dmarc=pass header.from=example.com\r\n` +
      `Date: Tue, 22 Sep 2026 10:00:00 +0200\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nDrucker geht nicht.\r\n`
  );
  const p = inbound.toPayload(await simpleParser(raw));
  assert.match(p.headers["authentication-results"], /dmarc=pass/);
});

test("2xx → gelesen; 4xx → gelesen + Protokoll; 5xx → bleibt ungelesen, Durchlauf endet", async () => {
  const box = { 1: RAW("ok"), 2: RAW("kaputt"), 3: RAW("spaeter"), 4: RAW("danach") };
  const imap = fakeImapflow(box);
  const t = ticketsFake((b) => (b.subject === "ok" ? 201 : b.subject === "kaputt" ? 422 : 503));
  const logged = [];
  const r = await inbound.pollOnce(getDb(), { deps: imap, fetch: t.fetch, secret: "s3", ticketsUrl: "http://tickets:3000", audit: (e) => logged.push(e) });
  assert.deepEqual({ f: r.forwarded, rej: r.rejected, retry: r.retry }, { f: 1, rej: 1, retry: 1 });
  assert.deepEqual(imap.flagged.sort(), ["1", "2"]);
  assert.equal(t.posts.length, 3, "nach dem 503 keine weitere Mail");
  assert.equal(t.posts[0].url, "http://tickets:3000/api/internal/mail/inbound");
  assert.match(String(t.posts[0].headers["X-Service-Token"] || t.posts[0].headers["x-service-token"] || ""), /^v1\./);
  assert.equal(logged.length, 1, "503 flutet das Protokoll nicht");
  assert.equal(logged[0].action, "mail.inbound.rejected");
  assert.match(r.error, /tickets antwortet 503/);
});

test("tickets meldet accepting:false (durch Umgebung belegt): kein Abruf, Schalter gesperrt", async () => {
  const imap = fakeImapflow({ 1: RAW("x") });
  const posts = [];
  const fetch = async (url, opts = {}) => {
    if (!opts.method || opts.method === "GET") return new Response(JSON.stringify({ accepting: false, reason: "durch-umgebung-belegt" }), { status: 200 });
    posts.push(url);
    return new Response("{}", { status: 200 });
  };
  const r = await inbound.pollOnce(getDb(), { deps: imap, fetch, secret: "s3" });
  assert.match(r.skipped, /durch-umgebung-belegt/);
  assert.equal(posts.length, 0);
  assert.equal(connector.inboundLockedByEnv(), true);
  assert.equal(connector.status(getDb()).inbound, false);
  connector.setTicketsInbound({ accepting: true, reason: null });
  assert.equal(connector.inboundLockedByEnv(), false);
});

test("tickets nicht erreichbar: nichts wird als gelesen markiert, Fehler im Status", async () => {
  const imap = fakeImapflow({ 7: RAW("a"), 8: RAW("b") });
  const t = ticketsFake(() => "down");
  const r = await inbound.pollOnce(getDb(), { deps: imap, fetch: t.fetch, secret: "s3" });
  assert.deepEqual(imap.flagged, []);
  assert.match(r.error, /tickets nicht erreichbar/);
  assert.match(connector.runtimeStatus(getDb()).lastFetchError, /tickets nicht erreichbar/);
  assert.equal(t.posts.length, 1, "nach dem ersten Fehlschlag wird abgebrochen");
});

test("Eigene Absenderadresse wird nicht weitergereicht (Schleifenschutz)", async () => {
  const imap = fakeImapflow({ 9: RAW("echo", "service@firma.de") });
  const t = ticketsFake(() => 200);
  await inbound.pollOnce(getDb(), { deps: imap, fetch: t.fetch, secret: "s3" });
  assert.equal(t.posts.length, 0);
  assert.deepEqual(imap.flagged, ["9"]);
});

test("Gesperrt durch TICKETS_IMAP_HOST: kein Abruf", async () => {
  process.env.TICKETS_IMAP_HOST = "imap.firma.de";
  const imap = fakeImapflow({ 1: RAW("x") });
  const r = await inbound.pollOnce(getDb(), { deps: imap, fetch: ticketsFake(() => 200).fetch });
  assert.equal(r.skipped, "nicht aktiv");
  assert.equal(connector.status(getDb()).inbound, false);
  delete process.env.TICKETS_IMAP_HOST;
  assert.equal(connector.status(getDb()).inbound, true);
});

test("Sicherheitsreview 5: giftige Mail nach 3 Fehlversuchen überspringen, ungelesen lassen, weiter mit der nächsten", async () => {
  getDb().prepare("DELETE FROM inbound_failures").run();
  const box = { 21: RAW("gift"), 22: RAW("normal") };
  const imap = fakeImapflow(box);
  const t = ticketsFake((b) => (b.subject === "gift" ? 500 : 200));
  const logged = [];
  const run = () => inbound.pollOnce(getDb(), { deps: imap, fetch: t.fetch, secret: "s3", audit: (e) => logged.push(e) });

  const r1 = await run();
  assert.match(r1.error, /tickets antwortet 500/);
  assert.deepEqual(imap.flagged, [], "Versuch 1: Durchlauf endet, nichts gelesen");
  await run();
  assert.deepEqual(imap.flagged, [], "Versuch 2");
  const r3 = await run();
  assert.equal(r3.poisoned, 1);
  assert.equal(r3.error, undefined);
  assert.deepEqual(imap.flagged, ["22"], "Versuch 3: giftige übersprungen (ungelesen), nächste verarbeitet");
  assert.ok(logged.some((e) => e.action === "mail.inbound.poison" && e.after.versuche === 3));
  const row = getDb().prepare("SELECT attempts, skipped FROM inbound_failures WHERE key = 'imap:INBOX:21'").get();
  assert.deepEqual(row, { attempts: 3, skipped: 1 });

  // Weitere Durchläufe fassen sie nicht mehr an.
  const postsBefore = t.posts.length;
  box[23] = RAW("neu");
  await run();
  assert.ok(!t.posts.slice(postsBefore).some((p) => p.body.subject === "gift"));
  assert.ok(imap.flagged.includes("23"));
});

test("503 zählt nicht als Fehlversuch der Nachricht", async () => {
  getDb().prepare("DELETE FROM inbound_failures").run();
  const imap = fakeImapflow({ 31: RAW("x") });
  const t = ticketsFake(() => 503);
  for (let i = 0; i < 4; i++) await inbound.pollOnce(getDb(), { deps: imap, fetch: t.fetch, secret: "s3" });
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM inbound_failures").get().n, 0);
  assert.deepEqual(imap.flagged, []);
});

test("IMAP-Adapter übergibt TLS, Benutzer und Passwort an imapflow", async () => {
  let opts = null;
  class ImapFlow {
    constructor(o) {
      opts = o;
    }
    async connect() {}
    async logout() {}
    async status() {
      return { messages: 3, unseen: 1 };
    }
  }
  const r = await createImap({ host: "imap.x.de", port: 993, tls: true, user: "u", folder: "INBOX" }, "pw", { imapflow: { ImapFlow }, lookup: H.fakeLookup }).verify();
  assert.match(r.detail, /3 Nachrichten, 1 ungelesen/);
  assert.equal(opts.secure, true);
  assert.equal(opts.doSTARTTLS, undefined);
  assert.deepEqual(opts.auth, { user: "u", pass: "pw" });
  await createImap({ host: "imap.x.de", port: 143, security: "starttls", user: "u", folder: "INBOX" }, "pw", { imapflow: { ImapFlow }, lookup: H.fakeLookup }).verify();
  assert.equal(opts.secure, false);
  assert.equal(opts.doSTARTTLS, true);
  await createImap({ host: "imap.x.de", port: 143, security: "none", allowPlain: true, user: "u", folder: "INBOX" }, "pw", { imapflow: { ImapFlow }, lookup: H.fakeLookup }).verify();
  assert.equal(opts.secure, false);
  assert.equal(opts.doSTARTTLS, false);
});
