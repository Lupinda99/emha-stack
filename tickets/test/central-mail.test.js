// Anbindung an den zentralen E-Mail-Konnektor (Vertrag Einstellungen 4/5): welches Ereignis wann
// an settings geht, an wen, ohne den Auslöser; Reihenfolge Umgebungs-SMTP → Konnektor → nichts;
// und der zentrale Eingang POST /api/internal/mail/inbound (2xx/4xx/5xx).
// Eine Attrappe von settings läuft auf Port 3530, tickets selbst auf 3531.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-central-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
process.env.SETTINGS_URL = "http://127.0.0.1:3530";
process.env.PUBLIC_BASE_URL = "https://tickets.example";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_SMTP_PORT", "TICKETS_SMTP_FROM", "TICKETS_IMAP_HOST", "TICKETS_IMAP_USER", "TICKETS_IMAP_PASS", "CUSTOMERS_INTERNAL_SECRET"]) delete process.env[k];

const { createApp } = require("../server");
const mail = require("../lib/mail");
const N = require("../lib/notify");
const stackMail = require("@emha/stack-core/stack-mail");
const { getDb } = require("../lib/db");

// --- Attrappe settings -------------------------------------------------------------------------
const calls = [];
let statusReply = { configured: true, kind: "smtp", from: "service@firma.example", inbound: true };
let sendStatus = 200;
let sendDelayMs = 0;
let sentCounter = 0;
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, path: req.url, auth: req.headers["x-service-token"], body });
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; return res.end("{}"); }
    if (req.url === "/api/internal/mail/status") return res.end(JSON.stringify(statusReply));
    if (req.url === "/api/internal/mail/send") {
      res.statusCode = sendStatus;
      if (sendStatus === 503) return res.end(JSON.stringify({ error: "kein-konnektor" }));
      const reply = JSON.stringify({ ok: true, messageId: `<zentral-${++sentCounter}@firma.example>` });
      if (sendDelayMs) return setTimeout(() => res.end(reply), sendDelayMs);
      return res.end(reply);
    }
    if (req.url === "/api/internal/notify") return res.end(JSON.stringify({ sent: 1, skipped: [] }));
    res.statusCode = 404;
    res.end("{}");
  });
});

let server;
let app;
let base;
const ANNA = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example", "X-Authentik-Groups": "admins|tool-tickets" };
const BEN = { ...ANNA, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "ben@example", "X-Authentik-Groups": "tool-tickets" };
const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets"); // Dienst-Token (vf-w3b-auth)

async function call(method, url, { body, headers = ANNA } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}

const notifies = () => calls.filter((c) => c.path === "/api/internal/notify").map((c) => c.body);
const sends = () => calls.filter((c) => c.path === "/api/internal/mail/send").map((c) => c.body);

let customerId;

before(async () => {
  await new Promise((r) => fake.listen(3530, "127.0.0.1", r));
  await mail.refreshCentralStatus();
  app = createApp();
  server = app.listen(3531);
  await new Promise((r) => server.once("listening", r));
  base = "http://127.0.0.1:3531";
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: BEN });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
});
after(() => {
  server.close();
  fake.close();
});
beforeEach(() => {
  calls.length = 0;
  statusReply = { configured: true, kind: "smtp", from: "service@firma.example", inbound: true };
  sendStatus = 200;
  sendDelayMs = 0;
});

// --- Reihenfolge der Versandwege -----------------------------------------------------------------
test("Versandweg: ohne Umgebungs-SMTP gilt der zentrale Konnektor, mit ihm die Umgebung, ohne beides nichts", async () => {
  assert.equal(mail.mailRoute(), "zentral");
  assert.equal(mail.emailAvailable(), true);
  assert.equal(mail.fromAddress(), "service@firma.example");

  const viaCentral = await mail.sendMail({ to: "kunde@example", subject: "Hallo", text: "Test" }, "test");
  assert.match(viaCentral.messageId, /zentral/);
  assert.deepEqual(sends()[0].to, ["kunde@example"]);
  assert.equal(sends()[0].app, "tickets");

  // Umgebungs-SMTP hat Vorrang: der Konnektor wird gar nicht gefragt.
  process.env.TICKETS_SMTP_HOST = "smtp.example";
  process.env.TICKETS_SMTP_PORT = "587";
  process.env.TICKETS_SMTP_FROM = "env@example";
  const viaEnv = [];
  mail.setTransportFactory(() => ({ sendMail: async (m) => { viaEnv.push(m); return { messageId: "<env@example>" }; } }));
  try {
    calls.length = 0;
    assert.equal(mail.mailRoute(), "umgebung");
    const r = await mail.sendMail({ to: "kunde@example", subject: "Hallo", text: "Test" }, "test");
    assert.equal(r.messageId, "<env@example>");
    assert.equal(viaEnv.length, 1);
    assert.equal(sends().length, 0);
  } finally {
    delete process.env.TICKETS_SMTP_HOST;
    delete process.env.TICKETS_SMTP_PORT;
    delete process.env.TICKETS_SMTP_FROM;
    mail.setTransportFactory(null);
  }

  // Konnektor nicht eingerichtet → kein Versand, kein Fehler.
  statusReply = { configured: false, kind: null, from: null, inbound: false };
  await mail.refreshCentralStatus();
  assert.equal(mail.mailRoute(), null);
  assert.equal(mail.emailAvailable(), false);
  sendStatus = 503;
  assert.equal(await mail.sendMail({ to: "kunde@example", subject: "x", text: "y" }, "test"), null);

  // Ohne Secret wird settings gar nicht erst angesprochen.
  const secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  try {
    calls.length = 0;
    assert.equal(await mail.sendMail({ to: "kunde@example", subject: "x", text: "y" }, "test"), null);
    assert.equal(calls.length, 0);
  } finally {
    require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  }
  statusReply = { configured: true, kind: "smtp", from: "service@firma.example", inbound: true };
  await mail.refreshCentralStatus();
  assert.equal(mail.mailRoute(), "zentral");
});

test("stack-mail wirft nie: kein Secret, nicht erreichbar, Fehlerstatus", async () => {
  const secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  assert.deepEqual(await stackMail.mailStatus(), { ok: false, reason: "kein-secret" });
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");

  const url = process.env.SETTINGS_URL;
  process.env.SETTINGS_URL = "http://127.0.0.1:3539";
  try {
    const r = await stackMail.notify({ app: "tickets", event: "tickets.assigned", recipients: { users: ["x"] }, subject: "s", text: "t" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "nicht-erreichbar");
  } finally {
    process.env.SETTINGS_URL = url;
  }

  sendStatus = 503;
  const r503 = await stackMail.sendMail({ app: "tickets", to: ["a@example"], subject: "s", text: "t" });
  assert.deepEqual(r503, { ok: false, status: 503, reason: "kein-konnektor" });
  assert.deepEqual(await stackMail.sendMail({ app: "tickets", to: [], subject: "s", text: "t" }), { ok: false, reason: "kein-empfaenger" });
  assert.deepEqual(await stackMail.notify(null), { ok: false, reason: "ungueltig" });
});

// --- Ereignisse ------------------------------------------------------------------------------------
test("Zuweisung: tickets.assigned an den neuen Zuständigen, mit actor und dedupeKey", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker streikt" } })).data.id;
  calls.length = 0;
  await call("PATCH", `/api/tickets/${id}`, { body: { assignee: "b.keller" } });
  const n = notifies().find((x) => x.event === "tickets.assigned");
  assert.ok(n, "assigned geht raus");
  assert.deepEqual(n.recipients, { users: ["b.keller"] });
  assert.equal(n.actor, "a.schmidt");
  assert.equal(n.app, "tickets");
  assert.ok(n.dedupeKey && n.dedupeKey.startsWith(`tickets.assigned:${id}:b.keller:`));
  assert.match(n.subject, /^\[T-\d+\] Ticket wurde zugewiesen/);
  assert.match(n.text, /Zum Ticket: https:\/\/tickets\.example\/#\/tickets\//);
  assert.equal(n.url, `https://tickets.example/#/tickets/${id}`);
  // Die Glocke bleibt unverändert: Ben hat seinen Eintrag.
  const bell = (await call("GET", "/api/notifications", { headers: BEN })).data;
  assert.ok((bell.items || bell.notifications || []).some((x) => x.ticketId === id && x.kind === "assignee"));
});

test("Selbstausschluss: wer sich selbst zuweist, bekommt keine Mail", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Selbst übernommen" } })).data.id;
  calls.length = 0;
  await call("PATCH", `/api/tickets/${id}`, { body: { assignee: "a.schmidt" } });
  assert.equal(notifies().filter((x) => x.event === "tickets.assigned").length, 0);
});

test("Kommentar eines Mitarbeiters: tickets.watch_update an die Beobachter ohne den Schreiber", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Mit Beobachter" } })).data.id;
  await call("PATCH", `/api/tickets/${id}`, { body: { assignee: "b.keller" } });
  calls.length = 0;
  await call("POST", `/api/tickets/${id}/comments`, { body: { body: "Schaue ich mir an", internal: true } });
  const n = notifies().find((x) => x.event === "tickets.watch_update");
  assert.ok(n);
  assert.deepEqual(n.recipients.users, ["b.keller"]);
  assert.equal(n.actor, "a.schmidt");
});

// Regression-Fix (Re-Audit R4, D1-Nacharbeit): Termin- und Automatik-Meldungen liefen vorher NUR
// in die jetzt entfernte zweite Glocke (#notif-btn) — ohne ein eigenes zentrales Ereignis wären sie
// mit ihr spurlos verschwunden.
test("Termin geplant: tickets.appointment_changed an den Techniker, nicht bei eigenem Termin", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Vor-Ort-Termin" } })).data.id;
  const startsAt = Date.now() + 24 * 3600 * 1000;
  calls.length = 0;
  const r = await call("POST", `/api/tickets/${id}/appointments`, {
    body: { username: "b.keller", startsAt, endsAt: startsAt + 2 * 3600 * 1000, location: "vor_ort" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const n = notifies().find((x) => x.event === "tickets.appointment_changed");
  assert.ok(n, "appointment_changed geht raus");
  assert.deepEqual(n.recipients, { users: ["b.keller"] });
  assert.equal(n.actor, "a.schmidt");

  // Anna (Anlegerin) trägt den Termin für sich selbst ein: keine Meldung über die eigene Eingabe.
  // (Nicht Ben als Akteur: der hätte hier zusätzlich das Recht tickets.planen über eine echte
  // Rollenabfrage gebraucht, die diese Attrappe von settings nicht beantwortet — Admin Anna
  // umgeht das, wie im echten Betrieb auch, ohne dass das etwas an der geprüften Regel ändert.)
  calls.length = 0;
  const own = await call("POST", `/api/tickets/${id}/appointments`, {
    body: { username: "a.schmidt", startsAt: startsAt + 5 * 3600 * 1000, endsAt: startsAt + 6 * 3600 * 1000, location: "remote" },
  });
  assert.equal(own.status, 201, JSON.stringify(own.data));
  assert.equal(notifies().filter((x) => x.event === "tickets.appointment_changed").length, 0);
});

test("Automatisierung ohne eigene Notiz (nur Tag setzen): tickets.automation_matched statt watch_update", async () => {
  const tagId = (await call("POST", "/api/tags", { body: { name: "Automatik-Test", color: "blau" } })).data.id;
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Liegt seit Wochen", assignee: "b.keller" } })).data.id;
  await call("POST", "/api/automations", { body: { name: "Nur Tag setzen", trigger: "inaktiv", conditions: { days: 14 }, actions: { addTags: [tagId] } } });
  getDb().prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now() - 20 * 24 * 3600 * 1000, id);
  calls.length = 0;
  const run = await app.runMinuteJob();
  await app.settleFollowUps();
  assert.equal(run.automations.filter((a) => a.ticketId === id).length, 1, "Regel hat gegriffen (Tag gesetzt)");
  const n = notifies().find((x) => x.event === "tickets.automation_matched");
  assert.ok(n, "automation_matched geht raus, weil das Tag-Setzen selbst keine Notiz erzeugt");
  // Beobachter sind sowohl die Erstellerin (automatisch beim Anlegen) als auch der Zuständige.
  assert.deepEqual([...n.recipients.users].sort(), ["a.schmidt", "b.keller"]);
  assert.equal(notifies().filter((x) => x.event === "tickets.watch_update").length, 0, "nicht zusätzlich unter watch_update");
});

test("Anlage ohne Zuständigen: tickets.new_unassigned an tool-tickets; mit fremdem Zuständigen: assigned", async () => {
  calls.length = 0;
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Neu und offen" } })).data.id;
  await app.settleFollowUps();
  const n = notifies().find((x) => x.event === "tickets.new_unassigned");
  assert.ok(n);
  // Nicht mehr NUR tool-tickets (live ohne Mitglieder): Nutzer mit Pool-Recht plus admins und tool-tickets.
  assert.deepEqual(n.recipients.groups, ["admins", "tool-tickets"]);
  // Die Attrappe von settings kennt keine Rechte: gesperrt = keine Nutzer geraten, die Gruppen tragen es (Rückfall).
  assert.equal(n.actor, "a.schmidt");
  assert.equal(n.dedupeKey, `tickets.new_unassigned:${id}`);

  calls.length = 0;
  const id2 = (await call("POST", "/api/tickets", { body: { customerId, title: "Gleich für Ben", assignee: "b.keller" } })).data.id;
  const a = notifies().find((x) => x.event === "tickets.assigned");
  assert.ok(a);
  assert.deepEqual(a.recipients, { users: ["b.keller"] });
  assert.equal(a.dedupeKey, `tickets.assigned:${id2}:b.keller:anlage`);
  assert.equal(notifies().filter((x) => x.event === "tickets.new_unassigned").length, 0);

  // Wer ein Ticket für sich selbst anlegt, bekommt nichts.
  calls.length = 0;
  await call("POST", "/api/tickets", { body: { customerId, title: "Für mich", assignee: "a.schmidt" } });
  assert.equal(notifies().length, 0);
});

test("Antwort des Kunden über den Statuslink: tickets.customer_reply an Zuständigen + Beobachter", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Kunde antwortet", reporterEmail: "kunde@kunde.example", reporterName: "Kunde" } })).data.id;
  await call("PATCH", `/api/tickets/${id}`, { body: { assignee: "b.keller" } });
  const token = getDb().prepare("SELECT public_token FROM tickets WHERE id = ?").get(id).public_token;
  calls.length = 0;
  const r = await call("POST", `/api/public/ticket/${token}`, { body: { body: "Geht immer noch nicht" }, headers: { "X-Internal-Auth": "test" } });
  assert.equal(r.status, 201);
  const n = notifies().find((x) => x.event === "tickets.customer_reply");
  assert.ok(n);
  assert.deepEqual([...n.recipients.users].sort(), ["a.schmidt", "b.keller"]);
  assert.equal(n.actor, undefined);
});

test("SLA: erst sla_at_risk an den Zuständigen, nach Ablauf sla_breached an Zuständigen + admins — je einmal", async () => {
  const created = (await call("POST", "/api/tickets", { body: { customerId, title: "Server aus", priority: "kritisch", assignee: "b.keller" } })).data;
  const id = created.id;
  const t0 = getDb().prepare("SELECT created_at FROM tickets WHERE id = ?").get(id).created_at;
  calls.length = 0;
  await app.runMinuteJob(t0 + 10 * 60 * 1000);
  await app.settleFollowUps();
  const risk = notifies().filter((x) => x.event === "tickets.sla_at_risk" && x.dedupeKey.startsWith(`tickets.sla_at_risk:${id}:reaktion:`));
  assert.equal(risk.length, 1);
  assert.deepEqual(risk[0].recipients, { users: ["b.keller"] });

  calls.length = 0;
  await app.runMinuteJob(t0 + 90 * 60 * 1000);
  await app.settleFollowUps();
  const breach = notifies().filter((x) => x.event === "tickets.sla_breached" && x.dedupeKey.startsWith(`tickets.sla_breached:${id}:reaktion:`));
  assert.equal(breach.length, 1);
  assert.deepEqual(breach[0].recipients, { users: ["b.keller"], groups: ["admins"] });
  assert.match(breach[0].subject, /Reaktionsfrist überschritten/);

  calls.length = 0;
  await app.runMinuteJob(t0 + 120 * 60 * 1000);
  await app.settleFollowUps();
  assert.equal(notifies().filter((x) => String(x.dedupeKey).startsWith(`tickets.sla_breached:${id}:`) || String(x.dedupeKey).startsWith(`tickets.sla_at_risk:${id}:`)).length, 0);
  const events = getDb().prepare("SELECT kind FROM ticket_events WHERE ticket_id = ? AND kind LIKE 'sla_%'").all(id).map((e) => e.kind);
  assert.deepEqual(events.sort(), ["sla_at_risk", "sla_breached"]);
});

test("SLA: ein seit über einem Tag gerissenes Ticket bekommt nur den Verlaufseintrag, keine Mail", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Alte Kamelle", priority: "kritisch" } })).data.id;
  const t0 = getDb().prepare("SELECT created_at FROM tickets WHERE id = ?").get(id).created_at;
  calls.length = 0;
  await app.runMinuteJob(t0 + 3 * 24 * 3600 * 1000);
  await app.settleFollowUps();
  assert.equal(notifies().filter((x) => String(x.dedupeKey).startsWith(`tickets.sla_breached:${id}:`)).length, 0);
  assert.ok(getDb().prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'sla_breached'").get(id));
});

// Nahtstellen R3 (S2-Audit Bug 7): mit eigenem SMTP verschickt tickets die Mails weiter selbst,
// meldet aber jedes Ereignis mit channels ["inapp"] an settings — sonst bliebe der zentrale
// Posteingang (seit shell-ux die einzige Glocke) leer.
test("Mit Umgebungs-SMTP: Mails auf dem alten Weg, an settings nur der Posteingang (channels inapp)", async () => {
  process.env.TICKETS_SMTP_HOST = "smtp.example";
  process.env.TICKETS_SMTP_PORT = "587";
  process.env.TICKETS_SMTP_FROM = "env@example";
  mail.setTransportFactory(() => ({ sendMail: async () => ({ messageId: "<env@example>" }) }));
  try {
    calls.length = 0;
    const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Umgebung" } })).data.id;
    await call("PATCH", `/api/tickets/${id}`, { body: { assignee: "b.keller" } });
    await app.settleFollowUps();
    const sent = notifies();
    assert.ok(sent.some((x) => x.event === "tickets.assigned"), JSON.stringify(sent.map((x) => x.event)));
    for (const x of sent) assert.deepEqual(x.channels, ["inapp"], x.event);
    assert.equal(N.centralEnabled(), false);
    assert.equal(N.inboxReachable(), true);
  } finally {
    delete process.env.TICKETS_SMTP_HOST;
    delete process.env.TICKETS_SMTP_PORT;
    delete process.env.TICKETS_SMTP_FROM;
    mail.setTransportFactory(null);
  }
});

// --- Zentraler Eingang -----------------------------------------------------------------------------
const inboundMail = (over = {}) => ({
  messageId: `<in-${Math.random().toString(16).slice(2)}@kunde.example>`,
  from: { name: "Karl Kunde", address: "karl@kunde.example" },
  to: [{ name: "", address: "service@firma.example" }],
  cc: [],
  subject: "Internet geht nicht",
  date: new Date().toISOString(),
  text: "Seit heute früh kein Internet.",
  html: "",
  inReplyTo: "",
  references: [],
  attachments: [],
  ...over,
});

test("Eingang: falsches oder fehlendes Secret → 404, nichts verarbeitet", async () => {
  const r1 = await call("POST", "/api/internal/mail/inbound", { body: inboundMail(), headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(r1.status, 404);
  const r2 = await call("POST", "/api/internal/mail/inbound", { body: inboundMail(), headers: {} });
  assert.equal(r2.status, 404);
  // INTERNAL_SECRET (Caddy) reicht NICHT — der Eingang gehört settings.
  const r3 = await call("POST", "/api/internal/mail/inbound", { body: inboundMail(), headers: { ...require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets") } });
  assert.equal(r3.status, 404);
  // SETTINGS_INTERNAL_SECRET reicht ebenfalls NICHT — das kennen auch status/share/doku.
  const r4 = await call("POST", "/api/internal/mail/inbound", { body: inboundMail(), headers: { ...require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets") } });
  assert.equal(r4.status, 404);
  const r5 = await call("GET", "/api/internal/mail/inbound", { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets") } });
  assert.equal(r5.status, 404);
});

test("Eingang: ohne TICKETS_INBOUND_SECRET ist der Endpunkt zu (404), auch mit leerem Header", async () => {
  const saved = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  const closedApp = createApp();
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  const closed = closedApp.listen(3533);
  await new Promise((r) => closed.once("listening", r));
  try {
    for (const headers of [{}, { "X-Internal-Auth": "" }, SETTINGS, { "X-Internal-Auth": "settings-geheim" }]) {
      const res = await fetch("http://127.0.0.1:3533/api/internal/mail/inbound", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(inboundMail()) });
      assert.equal(res.status, 404);
    }
  } finally {
    closed.close();
  }
});

test("Eingang: Wiederholung einer Mail OHNE Message-ID ergibt kein zweites Ticket", async () => {
  const msg = inboundMail({ messageId: "", subject: "Ohne Kennung", text: "Drucker druckt nicht", date: "2026-09-23T08:15:00.000Z" });
  const first = await call("POST", "/api/internal/mail/inbound", { body: msg, headers: SETTINGS });
  assert.equal(first.status, 200);
  assert.equal(first.data.action, "ticket");
  const again = await call("POST", "/api/internal/mail/inbound", { body: msg, headers: SETTINGS });
  assert.equal(again.status, 200);
  assert.equal(again.data.action, "dublette");
  // Nur HTML, kein Text: ebenfalls stabil.
  const html = inboundMail({ messageId: "", subject: "Nur HTML", text: "", html: "<p>Hallo</p>", date: "2026-09-23T08:16:00.000Z" });
  assert.equal((await call("POST", "/api/internal/mail/inbound", { body: html, headers: SETTINGS })).data.action, "ticket");
  assert.equal((await call("POST", "/api/internal/mail/inbound", { body: html, headers: SETTINGS })).data.action, "dublette");
  // Andere Mail desselben Absenders ist keine Dublette.
  const other = await call("POST", "/api/internal/mail/inbound", { body: { ...msg, text: "Anderer Text" }, headers: SETTINGS });
  assert.equal(other.data.action, "ticket");
});

test("Eingang: Antwort kommt sofort, die Eingangsbestätigung läuft im Hintergrund", async () => {
  sendDelayMs = 1500;
  const started = Date.now();
  const res = await fetch(`${base}/api/internal/mail/inbound`, { method: "POST", headers: { ...SETTINGS, "content-type": "application/json" }, body: JSON.stringify(inboundMail({ subject: "Langsamer Mailserver" })) });
  const elapsed = Date.now() - started;
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.action, "ticket");
  assert.ok(elapsed < 1000, `Antwort nach ${elapsed} ms — wartet nicht auf den Versand`);
  await app.settleFollowUps();
  assert.ok(sends().some((s) => s.to[0] === "karl@kunde.example" && /Anfrage eingegangen: Langsamer Mailserver/.test(s.subject)));
  const out = getDb().prepare("SELECT * FROM mail_messages WHERE ticket_id = ? AND direction = 'out'").get(data.ticketId);
  assert.ok(out, "Bestätigung im Mail-Protokoll, nachdem der Hintergrund fertig ist");
});

test("Eingang: neue Nachricht → 200 + Ticket, Eingangsbestätigung über den Konnektor, gleiche Nachricht erneut → 200 Dublette", async () => {
  const msg = inboundMail({ attachments: [{ filename: "log.txt", contentType: "text/plain", size: 5, contentBase64: Buffer.from("hallo").toString("base64") }] });
  calls.length = 0;
  const r = await call("POST", "/api/internal/mail/inbound", { body: msg, headers: SETTINGS });
  assert.equal(r.status, 200);
  assert.equal(r.data.action, "ticket");
  assert.ok(r.data.ticketId);
  const t = getDb().prepare("SELECT * FROM tickets WHERE id = ?").get(r.data.ticketId);
  assert.equal(t.reporter_email, "karl@kunde.example");
  assert.equal(t.source, "email");
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM attachments WHERE ticket_id = ?").get(t.id).n, 1);
  // Bestätigung an den Melder über den zentralen Konnektor, im Protokoll mit dessen Absender.
  const confirm = sends().find((s) => s.to[0] === "karl@kunde.example");
  assert.ok(confirm);
  assert.match(confirm.subject, /Anfrage eingegangen/);
  const out = getDb().prepare("SELECT * FROM mail_messages WHERE ticket_id = ? AND direction = 'out'").get(t.id);
  assert.equal(out.from_email, "service@firma.example");
  // Unzugeordnet → new_unassigned an tool-tickets.
  assert.ok(notifies().some((n) => n.event === "tickets.new_unassigned"));

  const again = await call("POST", "/api/internal/mail/inbound", { body: msg, headers: SETTINGS });
  assert.equal(again.status, 200);
  assert.equal(again.data.action, "dublette");
});

test("Eingang: Antwort mit Ticketnummer → Kommentar und tickets.customer_reply", async () => {
  // Review 2026-09-24, Befund 3: eine Antwort über die Ticketnummer im Betreff hängt sich nur noch
  // an, wenn der Absender zum Ticket gehört (hier: identisch mit reporter_email) -- sonst entstünde
  // absichtlich ein neues, nicht zugeordnetes Ticket (Spoofing-Schutz).
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Rückfrage", assignee: "b.keller", reporterEmail: "karl@kunde.example" } })).data.id;
  const number = getDb().prepare("SELECT number FROM tickets WHERE id = ?").get(id).number;
  calls.length = 0;
  const r = await call("POST", "/api/internal/mail/inbound", { body: inboundMail({ subject: `Re: [T-${number}] Rückfrage` }), headers: SETTINGS });
  assert.equal(r.status, 200);
  assert.equal(r.data.action, "kommentar");
  await N.settle();
  const n = notifies().find((x) => x.event === "tickets.customer_reply");
  assert.ok(n);
  assert.deepEqual([...n.recipients.users].sort(), ["a.schmidt", "b.keller"]);
});

test("Eingang: Auto-Antwort über mitgelieferte Header → 200 verworfen; eigene Absenderadresse → 200 Schleife", async () => {
  const auto = await call("POST", "/api/internal/mail/inbound", { body: inboundMail({ headers: { "Auto-Submitted": "auto-replied" } }), headers: SETTINGS });
  assert.equal(auto.status, 200);
  assert.equal(auto.data.action, "auto_antwort");
  const loop = await call("POST", "/api/internal/mail/inbound", { body: inboundMail({ from: { name: "", address: "service@firma.example" } }), headers: SETTINGS });
  assert.equal(loop.status, 200);
  assert.equal(loop.data.action, "schleife");
});

test("Eingang: formal kaputte Nachricht → 400 (dauerhaft), kaputtes JSON → 4xx", async () => {
  for (const bad of [
    inboundMail({ attachments: "nein" }),
    inboundMail({ attachments: [{ filename: "x", contentBase64: "!!kein base64!!" }] }),
    inboundMail({ subject: 42 }),
    inboundMail({ from: ["a@b"] }),
    inboundMail({ references: [1, 2] }),
    inboundMail({ date: "gestern irgendwann" }),
  ]) {
    const r = await call("POST", "/api/internal/mail/inbound", { body: bad, headers: SETTINGS });
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
  }
  const broken = await call("POST", "/api/internal/mail/inbound", { body: "{kaputt", headers: SETTINGS });
  assert.ok(broken.status >= 400 && broken.status < 500);
});

test("Eingang: Verarbeitungsfehler → 500 (später erneut)", async () => {
  const original = app.mailHooks.findMessage;
  app.mailHooks.findMessage = () => { throw new Error("Datenbank gesperrt"); };
  try {
    const r = await call("POST", "/api/internal/mail/inbound", { body: inboundMail(), headers: SETTINGS });
    assert.equal(r.status, 500);
    assert.equal(r.data.error, "verarbeitung-fehlgeschlagen");
  } finally {
    app.mailHooks.findMessage = original;
  }
});

test("Eingang: durch Umgebung belegt (TICKETS_IMAP_*) → 503 mit Retry-After, GET meldet den Zustand", async () => {
  const free = await call("GET", "/api/internal/mail/inbound", { headers: SETTINGS });
  assert.deepEqual(free.data, { accepting: true, reason: null });
  process.env.TICKETS_IMAP_HOST = "imap.example";
  process.env.TICKETS_IMAP_USER = "service@firma.example";
  process.env.TICKETS_IMAP_PASS = "x";
  try {
    const state = await call("GET", "/api/internal/mail/inbound", { headers: SETTINGS });
    assert.deepEqual(state.data, { accepting: false, reason: "durch-umgebung-belegt" });
    const res = await fetch(`${base}/api/internal/mail/inbound`, { method: "POST", headers: { ...SETTINGS, "content-type": "application/json" }, body: JSON.stringify(inboundMail()) });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "300");
    assert.equal((await res.json()).error, "durch-umgebung-belegt");
  } finally {
    delete process.env.TICKETS_IMAP_HOST;
    delete process.env.TICKETS_IMAP_USER;
    delete process.env.TICKETS_IMAP_PASS;
  }
});

test("SLA gerissen ohne Zuständigen: an admins UND tool-tickets", async () => {
  const created = (await call("POST", "/api/tickets", { body: { customerId, title: "Niemand zuständig", priority: "kritisch" } })).data;
  const id = created.id;
  const t0 = getDb().prepare("SELECT created_at FROM tickets WHERE id = ?").get(id).created_at;
  calls.length = 0;
  await app.runMinuteJob(t0 + 90 * 60 * 1000);
  await app.settleFollowUps();
  const breach = notifies().filter((x) => x.event === "tickets.sla_breached" && x.dedupeKey.startsWith(`tickets.sla_breached:${id}:reaktion:`));
  assert.equal(breach.length, 1);
  assert.deepEqual(breach[0].recipients.groups, ["admins", "tool-tickets"]);
});
