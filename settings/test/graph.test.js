"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup();
const { createGraph, clearTokenCache, MAX_MIME_BYTES } = require("../lib/graph");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");

const GUID = "11111111-2222-3333-4444-555555555555";

function jwt(roles) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "none" })}.${b({ roles })}.sig`;
}

// Attrappe für login.microsoftonline.com und graph.microsoft.com.
function fakeGraph({ roles = ["Mail.Send", "Mail.ReadWrite"], tokenStatus = 200, sendStatus = 202, unread = [], firstGraph401 = false } = {}) {
  const calls = [];
  let saw401 = !firstGraph401;
  const fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://login.microsoftonline.com/")) {
      if (tokenStatus !== 200) return json(tokenStatus, { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided.\r\nTrace ID: abc" });
      return json(200, { access_token: jwt(roles), expires_in: 3599 });
    }
    if (!saw401) {
      saw401 = true;
      return json(401, { error: { code: "InvalidAuthenticationToken", message: "expired" } });
    }
    if (url.endsWith("/sendMail")) return sendStatus === 202 ? new Response(null, { status: 202 }) : json(sendStatus, { error: { code: "ErrorAccessDenied", message: "Access is denied." } });
    if (url.includes("/mailFolders/inbox/messages")) return json(200, { value: unread.map((u) => (typeof u === "string" ? { id: u } : { id: u.id, singleValueExtendedProperties: [{ id: "Integer 0x0E08", value: String(u.size) }] })) });
    if (url.includes("/mailFolders/inbox")) return json(200, { totalItemCount: 3, unreadItemCount: 1 });
    if (url.endsWith("/$value")) return new Response("From: x@y.de\r\nSubject: Hallo\r\n\r\nText", { status: 200 });
    if (opts.method === "PATCH") return json(200, { isRead: true });
    return json(404, { error: { code: "NotFound", message: "?" } });
  };
  return { fetch, calls };
}

const cfg = { tenantId: GUID, clientId: GUID, clientSecret: "geheim-123", mailbox: "service@firma.de" };

beforeEach(() => clearTokenCache());

test("Token wird geholt und bis Ablauf zwischengespeichert", async () => {
  const f = fakeGraph();
  const g = createGraph(cfg, { fetch: f.fetch });
  await g.sendMime(Buffer.from("MIME"));
  await g.sendMime(Buffer.from("MIME"));
  const tokenCalls = f.calls.filter((c) => c.url.includes("login.microsoftonline.com"));
  assert.equal(tokenCalls.length, 1);
  assert.match(tokenCalls[0].url, new RegExp(`/${GUID}/oauth2/v2.0/token$`));
  const body = new URLSearchParams(tokenCalls[0].opts.body);
  assert.equal(body.get("grant_type"), "client_credentials");
  assert.equal(body.get("scope"), "https://graph.microsoft.com/.default");
});

test("sendMail im MIME-Format: text/plain, base64, an /users/{postfach}/sendMail", async () => {
  const f = fakeGraph();
  await createGraph(cfg, { fetch: f.fetch }).sendMime(Buffer.from("From: a\r\n\r\nText"));
  const send = f.calls.find((c) => c.url.endsWith("/sendMail"));
  assert.equal(send.url, "https://graph.microsoft.com/v1.0/users/service%40firma.de/sendMail");
  assert.equal(send.opts.headers["content-type"], "text/plain");
  assert.equal(Buffer.from(send.opts.body, "base64").toString(), "From: a\r\n\r\nText");
  assert.match(send.opts.headers.authorization, /^Bearer /);
});

test("401 von Graph: neues Token, ein Wiederholungsversuch", async () => {
  const f = fakeGraph({ firstGraph401: true });
  await createGraph(cfg, { fetch: f.fetch }).sendMime(Buffer.from("x"));
  assert.equal(f.calls.filter((c) => c.url.includes("login.microsoftonline.com")).length, 2);
});

test("Zu große Nachricht wird vor dem Senden abgelehnt", async () => {
  const f = fakeGraph();
  await assert.rejects(createGraph(cfg, { fetch: f.fetch }).sendMime(Buffer.alloc(MAX_MIME_BYTES + 1)), /zu groß/);
  assert.equal(f.calls.length, 0);
});

test("verify: fehlende Anwendungsberechtigung wird benannt", async () => {
  const f = fakeGraph({ roles: ["Mail.Send"] });
  await assert.rejects(createGraph(cfg, { fetch: f.fetch }).verify({ inbound: true }), /Mail\.ReadWrite/);
  clearTokenCache();
  const ok = await createGraph(cfg, { fetch: fakeGraph().fetch }).verify({ inbound: true });
  assert.match(ok.detail, /3 Nachrichten, 1 ungelesen/);
});

test("Falsches Client-Secret: Klartext ohne Trace-ID", async () => {
  const f = fakeGraph({ tokenStatus: 401 });
  await assert.rejects(createGraph(cfg, { fetch: f.fetch }).verify(), (err) => /AADSTS7000215: Invalid client secret provided\.$/.test(err.message));
});

test("Eingang: ungelesene holen, MIME über $value, erst nach 'done' als gelesen markieren", async () => {
  const f = fakeGraph({ unread: ["m1", "m2"] });
  const g = createGraph(cfg, { fetch: f.fetch });
  const seen = [];
  const s = await g.fetchUnread(async (raw) => {
    seen.push(raw.toString());
    return seen.length === 1 ? "done" : "retry";
  });
  assert.deepEqual(s, { seen: 2, done: 1, retry: 1, skip: 0 });
  const patches = f.calls.filter((c) => c.opts.method === "PATCH");
  assert.equal(patches.length, 1);
  assert.match(patches[0].url, /\/messages\/m1$/);
  assert.equal(JSON.parse(patches[0].opts.body).isRead, true);
  const list = f.calls.find((c) => c.url.includes("/inbox/messages"));
  assert.match(list.url, /isRead%20eq%20false/);
});

test("Eingang: Größe per PR_MESSAGE_SIZE prüfen, Riesenmail nicht laden; übersprungene gar nicht anfassen", async () => {
  const f = fakeGraph({ unread: [{ id: "gross", size: 30 * 1024 * 1024 }, { id: "klein", size: 500 }, { id: "gift", size: 500 }] });
  const g = createGraph(cfg, { fetch: f.fetch });
  const seen = [];
  const s = await g.fetchUnread(async (raw, meta) => {
    seen.push({ key: meta.key, tooLarge: !!meta.tooLarge, raw: !!raw });
    return "done";
  }, { maxBytes: 20 * 1024 * 1024, isSkipped: (k) => k === "graph:gift", skippedCount: 1 });
  assert.deepEqual(seen, [{ key: "graph:gross", tooLarge: true, raw: false }, { key: "graph:klein", tooLarge: false, raw: true }]);
  assert.equal(s.seen, 2);
  assert.ok(!f.calls.some((c) => c.url.includes("/messages/gross/$value")), "Riesenmail nicht heruntergeladen");
  assert.ok(!f.calls.some((c) => c.url.includes("/messages/gift/")), "übersprungene nicht angefasst");
  const list = f.calls.find((c) => c.url.includes("/inbox/messages"));
  assert.match(decodeURIComponent(list.url), /singleValueExtendedProperties\(\$filter=id eq 'Integer 0x0E08'\)/);
  assert.match(list.url, /\$top=26/, "um die übersprungenen mehr abfragen");
});

test("Konnektor M365 Ende zu Ende: Nachricht mit In-Reply-To als MIME, Message-ID zurück", async () => {
  const db = getDb();
  const v = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "service@firma.de", clientSecret: "geheim-123" } });
  connector.saveConfig(db, v.value, "test");
  const f = fakeGraph();
  const send = V.validateSend({ app: "tickets", to: ["kunde@example.com"], subject: "[T-9] Antwort", text: "Hallo", inReplyTo: "<orig@kunde>", references: ["<orig@kunde>"] }).value;
  const r = await connector.send(db, send, { company: { senderName: "Firma Service" }, deps: { fetch: f.fetch } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.messageId, /^<.+@firma\.de>$/);
  const mime = Buffer.from(f.calls.find((c) => c.url.endsWith("/sendMail")).opts.body, "base64").toString();
  assert.match(mime, /^From: Firma Service <service@firma\.de>/m);
  assert.match(mime, /^In-Reply-To: <orig@kunde>/m);
  assert.match(mime, /^X-Stack-App: tickets/m);
  assert.deepEqual(connector.status(db), { configured: true, kind: "m365", from: "service@firma.de", inbound: false });
});

test("Konnektor M365: 403 von Graph wird 502 mit Hinweis, Status merkt den Fehler", async () => {
  const db = getDb();
  const f = fakeGraph({ sendStatus: 403 });
  const send = V.validateSend({ app: "tickets", to: ["kunde@example.com"], subject: "x", text: "y" }).value;
  const r = await connector.send(db, send, { deps: { fetch: f.fetch } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 502);
  assert.match(r.error, /Access is denied.*Berechtigung/);
  assert.match(connector.runtimeStatus(db).lastSendError, /Access is denied/);
});

test("Falscher Schlüssel: Konnektor gilt als nicht eingerichtet statt abzustürzen", () => {
  const db = getDb();
  const saved = process.env.SETTINGS_ENCRYPTION_KEY;
  process.env.SETTINGS_ENCRYPTION_KEY = "f".repeat(64);
  assert.equal(connector.status(db).configured, false);
  process.env.SETTINGS_ENCRYPTION_KEY = saved;
  assert.equal(connector.status(db).configured, true);
});
