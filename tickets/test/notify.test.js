// Beobachter und Benachrichtigungen: wer bekommt einen Eintrag, wer eine Mail, und wie oft.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-notify-"));
process.env.INTERNAL_SECRET = "test";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const mail = require("../lib/mail");
const N = require("../lib/notify");
const { getDb } = require("../lib/db");

const sent = [];
mail.setTransportFactory(() => ({
  sendMail: async (message) => {
    sent.push(message);
    return { messageId: `<n-${sent.length}@example>` };
  },
}));

let server;
let base;
const ANNA = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example", "X-Authentik-Groups": "admins|tool-tickets" };
const BEN = { ...ANNA, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "ben@example", "X-Authentik-Groups": "tool-tickets" };
const CARLA = { ...ANNA, "X-Authentik-Username": "c.roth", "X-Authentik-Name": "Carla Roth", "X-Authentik-Email": "", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ANNA } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

let customerId;
let ticketId;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: BEN });
  await call("GET", "/api/me", { headers: CARLA });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker streikt" } })).data.id;
});
after(() => server.close());

test("Wer ein Ticket anlegt, beobachtet es; Zuweisung macht den Zuständigen zum Beobachter", async () => {
  let t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.watching, true);
  assert.equal(t.watcherCount, 1);
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { assignee: "b.keller" } });
  t = (await call("GET", `/api/tickets/${ticketId}`, { headers: BEN })).data;
  assert.equal(t.watching, true);
  assert.equal(t.watcherCount, 2);
});

test("Beobachten an- und abschalten", async () => {
  const off = await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: false }, headers: CARLA });
  assert.equal(off.data.watching, false);
  const on = await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: true }, headers: CARLA });
  assert.equal(on.data.watching, true);
  assert.equal(on.data.watcherCount, 3);
  assert.equal((await call("GET", `/api/tickets/${ticketId}`, { headers: CARLA })).data.watching, true);
  await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: false }, headers: CARLA });
  assert.equal((await call("GET", `/api/tickets/${ticketId}`, { headers: CARLA })).data.watching, false);
  assert.equal((await call("POST", "/api/tickets/999999/watch", { body: { watch: true } })).status, 404);
});

test("Kommentar eines anderen erzeugt einen Eintrag — beim Urheber nicht", async () => {
  const before = (await call("GET", "/api/notifications")).data.unread;
  await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Ich schaue es mir an." }, headers: BEN });
  const anna = await call("GET", "/api/notifications");
  assert.equal(anna.data.unread, before + 1);
  const entry = anna.data.notifications[0];
  assert.equal(entry.kind, "comment");
  assert.match(entry.text, /Ben Keller/);
  assert.equal(entry.ticketId, ticketId);
  assert.equal(entry.read, false);
  assert.ok(entry.number > 1000);
  // Ben hat selbst kommentiert und bekommt nichts.
  const ben = await call("GET", "/api/notifications", { headers: BEN });
  assert.equal(ben.data.notifications.filter((n) => n.kind === "comment").length, 0);
});

test("Statuswechsel und Zuweisung benachrichtigen die Beobachter", async () => {
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "wartet_kunde" }, headers: BEN });
  const anna = (await call("GET", "/api/notifications")).data;
  assert.match(anna.notifications[0].text, /Wartet auf Kunde/);
  assert.equal(anna.notifications[0].kind, "status");
});

test("Gelesen markieren: einzeln und alles", async () => {
  const list = (await call("GET", "/api/notifications")).data;
  assert.ok(list.unread >= 2);
  const one = await call("POST", "/api/notifications/read", { body: { ids: [list.notifications[0].id] } });
  assert.equal(one.data.changed, 1);
  assert.equal(one.data.unread, list.unread - 1);
  const all = await call("POST", "/api/notifications/read", { body: {} });
  assert.equal(all.data.unread, 0);
  assert.equal((await call("GET", "/api/notifications")).data.unread, 0);
  // Fremde Einträge lassen sich nicht quittieren.
  assert.equal((await call("POST", "/api/notifications/read", { body: { ids: [list.notifications[0].id] }, headers: CARLA })).data.changed, 0);
});

test("E-Mail an Techniker: höchstens eine je Ticket und 10 Minuten", async () => {
  // Eigenes Ticket, damit die Bremse aus den Tests davor nicht hineinspielt.
  const fresh = (await call("POST", "/api/tickets", { body: { customerId, title: "Bremse prüfen" } })).data.id;
  await call("POST", "/api/notifications/read", { body: {} });
  sent.length = 0;
  await call("POST", `/api/tickets/${fresh}/comments`, { body: { body: "Erste Meldung" }, headers: BEN });
  assert.equal(sent.filter((m) => m.to === "anna@example").length, 1);
  await call("POST", `/api/tickets/${fresh}/comments`, { body: { body: "Zweite Meldung gleich danach" }, headers: BEN });
  assert.equal(sent.filter((m) => m.to === "anna@example").length, 1, "die zweite Mail wird von der Bremse gehalten");
  // Der Eintrag in der Glocke kommt trotzdem jedes Mal.
  assert.equal((await call("GET", "/api/notifications")).data.unread, 2);
});

test("Ohne hinterlegte E-Mail-Adresse gibt es nur den Eintrag, keine Mail", async () => {
  sent.length = 0;
  await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: true }, headers: CARLA });
  await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Für alle" }, headers: BEN });
  assert.equal(sent.filter((m) => m.to === "").length, 0);
  assert.equal((await call("GET", "/api/notifications", { headers: CARLA })).data.unread, 1);
});

test("Die Bremse greift je Ticket, nicht global", async () => {
  const db = getDb();
  const now = Date.now();
  // Ein Ticket, zu dem noch keine Mail ging: die erste kommt durch, die zweite nicht.
  const t2 = (await call("POST", "/api/tickets", { body: { customerId, title: "Eigenes Fenster" } })).data.id;
  assert.deepEqual(N.mailTargets(db, t2, ["a.schmidt"], now).map((x) => x.username), ["a.schmidt"]);
  assert.deepEqual(N.mailTargets(db, t2, ["a.schmidt"], now + 1000), []);
  assert.deepEqual(N.mailTargets(db, t2, ["a.schmidt"], now + N.MAIL_THROTTLE_MS + 1).map((x) => x.username), ["a.schmidt"]);
  // Unbekannter Nutzer bekommt nie eine Mail.
  assert.deepEqual(N.mailTargets(db, t2, ["gibtsnicht"], now), []);
});

test("Eine Mail in ein beobachtetes Ticket meldet sich bei den Beobachtern", async () => {
  const before = (await call("GET", "/api/notifications")).data.unread;
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  const { simpleParser } = require("mailparser");
  const app = require("../server");
  // Der laufende Server hält dieselbe Datenbank — der Eingang wird über die Haken der App geprüft.
  const raw = [
    "From: Petra <petra@musterbau.example>",
    `Subject: [T-${t.number}] Drucker streikt`,
    "Message-ID: <watch-1@musterbau.example>",
    "Date: Mon, 21 Sep 2026 09:00:00 +0200",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Und jetzt?",
  ].join("\r\n");
  const appInstance = app.createApp();
  await appInstance.processInboundMail(await simpleParser(raw));
  const after = (await call("GET", "/api/notifications")).data;
  assert.equal(after.unread, before + 1);
  assert.equal(after.notifications[0].kind, "mail");
  assert.match(after.notifications[0].text, /E-Mail/);
});
