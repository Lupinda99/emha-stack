// Kundenkreis Welle 2, P6 (Spec 2026-12-07, 4.5 und 5.4/5.6): Dienstpfade mit genanntem Benutzer,
// öffentliche API mit dem Schlüssel eines beschränkten Besitzers, Webhook-Zustellung und
// Assistenten-Kontext. Konten aus dem Testkit („beschränkt, leer", „beschränkt auf A",
// „unbeschränkt"), SCOPE_ENFORCE=on, settings über settingsStub (echter Weg durch stack-perms).
// Kunde A und B tragen je eine Markierung im Namen und in den Tickettiteln.
//
// Beweist: (1) Console-/doku-Dienstpfade filtern mit X-Console-Actor nach dessen Kreis und reichen
// X-Console-Uid an settings weiter; ohne Aufrufer bleibt alles sichtbar; ein fremder Kunde antwortet
// wie ein unbekannter. (2) Die öffentliche API sieht nur den Kreis des Schlüssel-Besitzers (Listen,
// Einzelabruf, Anlegen); der Selbstaufruf trägt dessen Uid. (3) Ein Webhook eines beschränkten
// Besitzers bekommt nur Ereignisse seines Kreises. (4) Der Assistent baut den Kontext nur aus dem Kreis.
"use strict";
const svcKit = require("@emha/stack-core/service-auth-testkit");
svcKit.install("tickets", { off: ["portal"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-scope-svc-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.SETTINGS_URL = "http://settings.scope.test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
process.env.TICKETS_WEBHOOK_KEY = "test-webhook-key";
process.env.SCOPE_ENFORCE = "on";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const kit = require("@emha/stack-core/scope-testkit");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const CENTRAL_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const CENTRAL_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const CENTRAL_UNKNOWN = "cccccccc-0000-4000-8000-00000000000c";
const MARK_A = kit.marker("A");
const MARK_B = kit.marker("B");
const ACC = kit.ACCOUNTS;
const UIDS = { [ACC.leer.username]: "uid-leer-0000000000", [ACC.nurA.username]: "uid-nur-a-00000000", [ACC.unbeschraenkt.username]: "uid-alle-00000000" };

// Besitzerprüfung der API-Schlüssel und Webhooks (sonst fragt sie settings/user-security).
const ownerActive = async (u) => !!u;
ownerActive.check = async (u) => ({ state: u ? "active" : "inactive", uid: UIDS[u] || null });

const sent = [];
// Attrappe von doku (RMM-Teil der API): Antwort je Pfad, Aufrufe werden mitgeschrieben.
const dokuCalls = [];
let dokuHandler = () => ({ status: 404, body: null });
async function fakeDoku(url, init = {}) {
  const u = new URL(url);
  const c = { method: init.method || "GET", path: u.pathname.replace("/api/internal/rmm/api", ""), query: Object.fromEntries(u.searchParams) };
  dokuCalls.push(c);
  const out = dokuHandler(c) || { status: 404, body: null };
  return new Response(out.body === null ? "" : JSON.stringify(out.body), { status: out.status, headers: { "content-type": "application/json" } });
}
let app;
let server;
let base;
let stub;
const ids = { A: {}, B: {} };
const keys = {};

const userHdr = (account) => ({ "X-Internal-Auth": "test", "X-Authentik-Name": "Test", ...kit.headersFor(account) });
async function call(method, url, headers, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}
const su = (method, url, body) => call(method, url, userHdr("superuser"), body);

// Dienstpfad: Token des Absenders, Aufrufer als X-Console-Actor/-Groups/-Uid (oder ohne).
function svc(from, account) {
  const h = svcKit.headers(from, "tickets");
  if (!account) return h;
  const a = ACC[account];
  return { ...h, "X-Console-Actor": a.username, "X-Console-Groups": a.groups.join("|"), "X-Console-Uid": UIDS[a.username] || "" };
}
const internal = (url, from, account) => call("GET", url, svc(from, account));
const apiHdr = (account) => ({ "X-Internal-Auth": "test", Authorization: `Bearer ${keys[account]}` });
const api = (method, url, account, body) => call(method, `/api/public/v1${url}`, apiHdr(account), body);

async function seed(key, central) {
  const db = getDb();
  const mark = key === "A" ? MARK_A : MARK_B;
  const id = Number(db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run(`Kunde ${mark}`, Date.now(), central).lastInsertRowid);
  ids[key].customer = id;
  const r = await su("POST", "/api/tickets", { customerId: id, title: `Drucker ${mark}`, priority: "normal", category: "Störung" });
  assert.equal(r.status, 201, r.text);
  ids[key].ticket = r.data.id;
  db.prepare("UPDATE tickets SET assignee = 'techniker.x', device_ref_json = ? WHERE id = ?")
    .run(JSON.stringify({ app: "doku", key: "g7", deviceId: "7", name: "PC", customerCentralId: central, source: "general" }), r.data.id);
}

before(async () => {
  stub = kit.settingsStub({ app: "tickets", centralA: CENTRAL_A });
  app = createApp({
    apiOwnerActive: ownerActive,
    webhookTransport: async (req) => { sent.push(req); return { status: 200 }; },
    webhookResolve: async () => "203.0.113.10",
    apiFetch: fakeDoku,
  });
  app.setAssistantModel(async (request) => { requests.push(request); return "kein JSON"; });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await su("GET", "/api/me");
  await seed("A", CENTRAL_A);
  await seed("B", CENTRAL_B);
  for (const account of ["leer", "nurA", "unbeschraenkt"]) {
    const u = ACC[account].username;
    keys[account] = app.publicApi.store.create(
      { name: `Schlüssel ${account}`, scopes: ["tickets:read", "tickets:write", "customers:read", "devices:read", "rmm:read"], expiresAt: null, ipAllowlist: [] },
      { username: u, name: u, uid: UIDS[u] },
    ).apiKey;
  }
});
after(async () => {
  if (app && app.settleFollowUps) await app.settleFollowUps().catch(() => {});
  if (app && app.publicApi) app.publicApi.dispatcher.close();
  if (server) server.close();
  if (stub) stub.restore();
});

const has = (r, mark) => r.text.includes(mark);

// --- 1. Dienstpfade -------------------------------------------------------------------------------
test("Console-Suche: Kreis des genannten Aufrufers; ohne Aufrufer alles; Uid reist mit", async () => {
  const q = `/api/internal/search?q=${encodeURIComponent("SCOPEMARK")}`;
  stub.requests.length = 0;
  require("@emha/stack-core/stack-perms").clearCache();
  const nurA = await internal(q, "customers", "nurA");
  assert.equal(nurA.status, 200);
  assert.ok(has(nurA, MARK_A), nurA.text);
  assert.ok(!has(nurA, MARK_B), "nurA sieht B nicht");
  assert.ok(stub.requests.some((r) => r.user === ACC.nurA.username && r.uid === UIDS[ACC.nurA.username]), "X-Console-Uid geht an settings");
  const leer = await internal(q, "customers", "leer");
  assert.ok(!has(leer, MARK_A) && !has(leer, MARK_B));
  const alle = await internal(q, "customers", "unbeschraenkt");
  assert.ok(has(alle, MARK_A) && has(alle, MARK_B));
  const ohne = await internal(q, "customers");
  assert.ok(has(ohne, MARK_A) && has(ohne, MARK_B), "ohne Aufrufer ungefiltert (Verantwortung beim Kundenstamm)");
});

test("Console-Startseite und Aufmerksamkeit: keine Markierung von B für nurA", async () => {
  for (const url of ["/api/internal/attention", `/api/internal/my-tickets?customer=${CENTRAL_B}`, "/api/internal/deadlines"]) {
    const r = await internal(url, "customers", "nurA");
    assert.equal(r.status, 200, `${url}: ${r.text}`);
    assert.ok(!has(r, MARK_B), url);
  }
  const mine = await internal(`/api/internal/my-tickets?customer=${CENTRAL_B}`, "customers", "nurA");
  const unknown = await internal(`/api/internal/my-tickets?customer=${CENTRAL_UNKNOWN}`, "customers", "nurA");
  assert.deepEqual(mine.data, unknown.data, "fremder Kunde zählt wie unbekannter");
});

test("Kundenakte (summary) und Export: fremder Kunde wie unbekannter", async () => {
  const fremd = await internal(`/api/internal/customers/${CENTRAL_B}/summary`, "customers", "nurA");
  const unbekannt = await internal(`/api/internal/customers/${CENTRAL_UNKNOWN}/summary`, "customers", "nurA");
  assert.equal(fremd.status, 404);
  assert.equal(fremd.text, unbekannt.text);
  assert.equal((await internal(`/api/internal/customers/${CENTRAL_A}/summary`, "customers", "nurA")).status, 200);
  assert.equal((await internal(`/api/internal/customers/${CENTRAL_B}/summary`, "customers", "unbeschraenkt")).status, 200);
  assert.equal((await internal(`/api/internal/customers/${CENTRAL_B}/summary`, "customers", "leer")).status, 404);

  const exB = await internal(`/api/internal/export?customer=${CENTRAL_B}`, "customers", "nurA");
  const exU = await internal(`/api/internal/export?customer=${CENTRAL_UNKNOWN}`, "customers", "nurA");
  assert.equal(exB.status, 200);
  assert.equal(exB.data.found, false);
  assert.ok(!has(exB, MARK_B));
  assert.deepEqual({ ...exB.data, customer: null, generatedAt: null }, { ...exU.data, customer: null, generatedAt: null });
  const exAlle = await internal(`/api/internal/export?customer=${CENTRAL_B}`, "customers", "unbeschraenkt");
  assert.notEqual(exAlle.data.found, false);
});

test("Verknüpft: fremder Kunde liefert nichts, eigener schon", async () => {
  const ref = (c) => `/api/internal/related?ref=${encodeURIComponent(`emha:customers:customer:${c}`)}`;
  const alle = await internal(ref(CENTRAL_B), "customers", "unbeschraenkt");
  assert.equal(alle.status, 200, alle.text);
  assert.ok(alle.data.groups.length > 0, "Kontrolle: unbeschränkt sieht die Tickets von B");
  assert.deepEqual((await internal(ref(CENTRAL_B), "customers", "nurA")).data, { groups: [] });
  assert.ok((await internal(ref(CENTRAL_A), "customers", "nurA")).data.groups.length > 0);
  const t = await internal(`/api/internal/related?ref=${encodeURIComponent(`emha:tickets:ticket:${ids.B.ticket}`)}`, "customers", "nurA");
  assert.deepEqual(t.data, { groups: [] }, "fremdes Ticket wie unsichtbares");
});

test("doku-Geräteakte, Geräteliste und Offboarding: nur der Kreis des Aufrufers", async () => {
  const dev = (c, account) => internal(`/api/internal/devices/tickets?customer=${c}&device=g7`, "doku", account);
  assert.equal((await dev(CENTRAL_B, "unbeschraenkt")).data.open.length, 1);
  assert.equal((await dev(CENTRAL_A, "nurA")).data.open.length, 1);
  assert.deepEqual((await dev(CENTRAL_B, "nurA")).data, (await dev(CENTRAL_UNKNOWN, "nurA")).data);
  assert.equal((await dev(CENTRAL_B, "nurA")).data.open.length, 0);

  const by = (c, account) => internal(`/api/internal/devices/tickets-by-device?customer=${c}&devices=g7`, "doku", account);
  assert.deepEqual((await by(CENTRAL_B, "nurA")).data, { items: [{ device: "g7", open: 0 }] });
  assert.deepEqual((await by(CENTRAL_B, "unbeschraenkt")).data, { items: [{ device: "g7", open: 1 }] });

  const off = await internal("/api/internal/offboarding?user=techniker.x", "doku", "nurA");
  assert.equal(off.data.count, 1);
  assert.ok(has(off, MARK_A) && !has(off, MARK_B));
  assert.equal((await internal("/api/internal/offboarding?user=techniker.x", "doku", "leer")).data.count, 0);
  assert.equal((await internal("/api/internal/offboarding?user=techniker.x", "doku")).data.count, 2, "ohne Aufrufer ungefiltert");
});

// --- 2. Öffentliche API ---------------------------------------------------------------------------
test("API-Schlüssel: Listen nur im Kreis des Besitzers", async () => {
  const nurA = await api("GET", "/tickets", "nurA");
  assert.equal(nurA.status, 200, nurA.text);
  assert.ok(has(nurA, MARK_A) && !has(nurA, MARK_B));
  const leer = await api("GET", "/tickets", "leer");
  assert.equal(leer.status, 200);
  assert.deepEqual(leer.data.data, []);
  const alle = await api("GET", "/tickets", "unbeschraenkt");
  assert.ok(has(alle, MARK_A) && has(alle, MARK_B));
  const cust = await api("GET", "/customers", "nurA");
  assert.ok(has(cust, MARK_A) && !has(cust, MARK_B));
  assert.deepEqual((await api("GET", `/tickets?customerId=${ids.B.customer}`, "nurA")).data, (await api("GET", "/tickets?customerId=987654", "nurA")).data);
});

test("API-Schlüssel: fremdes Ticket/fremder Kunde wie unbekannt, Anlegen nur im Kreis (mit Uid im Selbstaufruf)", async () => {
  for (const [fremd, unbekannt] of [[`/tickets/${ids.B.ticket}`, "/tickets/987654"], [`/customers/${ids.B.customer}`, "/customers/987654"], [`/tickets/${ids.B.ticket}/comments`, "/tickets/987654/comments"]]) {
    const a = await api("GET", fremd, "nurA");
    const b = await api("GET", unbekannt, "nurA");
    assert.equal(a.status, 404, fremd);
    assert.equal(a.text, b.text, fremd);
  }
  assert.equal((await api("GET", `/tickets/${ids.B.ticket}`, "unbeschraenkt")).status, 200);
  const fremd = await api("POST", "/tickets", "nurA", { customerId: ids.B.customer, title: "Über API" });
  const unbekannt = await api("POST", "/tickets", "nurA", { customerId: 987654, title: "Über API" });
  assert.equal(fremd.status, 400);
  assert.equal(fremd.text, unbekannt.text);
  stub.requests.length = 0;
  require("@emha/stack-core/stack-perms").clearCache();
  const eigen = await api("POST", "/tickets", "nurA", { customerId: ids.A.customer, title: `Über API ${MARK_A}` });
  assert.equal(eigen.status, 201, eigen.text);
  assert.ok(stub.requests.some((r) => r.user === ACC.nurA.username && r.uid === UIDS[ACC.nurA.username]), "Kreis des Besitzers mit dessen Uid");
  assert.ok(!stub.requests.some((r) => r.user === ACC.nurA.username && r.uid === null), "nie ohne Uid");
});

test("API-Schlüssel, RMM-Teil: Kundenprüfung mit dem Kreis des Besitzers", async () => {
  const cA = { centralId: CENTRAL_A, name: "A" };
  const cB = { centralId: CENTRAL_B, name: "B" };
  dokuHandler = (c) => {
    if (c.path === "/scope/devices/g8") return { status: 200, body: { data: { customer: cB } } };
    if (c.path === "/scope/jobs/9") return { status: 200, body: { data: { customer: null } } };
    if (c.path === "/devices/g8/software") return { status: 200, body: { data: [{ name: `Office ${MARK_B}` }] } };
    if (c.path === "/alerts") return { status: 200, body: { data: [{ id: 1, title: `Alarm ${MARK_A}`, customer: cA }, { id: 2, title: `Alarm ${MARK_B}`, customer: cB }, { id: 3, title: `Ohne ${MARK_B}` }] } };
    if (c.path === "/jobs/runs/5") return { status: 200, body: { data: { id: 5, jobId: 9, name: `Lauf ${MARK_B}` } } };
    if (c.path === `/customers/${CENTRAL_B}/rmm`) return { status: 200, body: { data: { customer: cB } } };
    return { status: 404, body: { error: { code: "not_found", message: "Nicht gefunden." } } };
  };
  dokuCalls.length = 0;
  const sw = await api("GET", "/devices/g8/software", "nurA");
  assert.equal(sw.status, 404);
  assert.ok(!has(sw, MARK_B));
  assert.ok(!dokuCalls.some((c) => c.path === "/devices/g8/software"), "Software erst nach der Kundenprüfung");
  assert.ok(has(await api("GET", "/devices/g8/software", "unbeschraenkt"), MARK_B), "unbeschränkt wie bisher");

  const al = await api("GET", "/alerts", "nurA");
  assert.equal(al.status, 200, al.text);
  assert.ok(has(al, MARK_A) && !has(al, MARK_B), "fremde und kundenlose Zeilen fallen weg");
  const alAlle = await api("GET", "/alerts", "unbeschraenkt");
  assert.equal(alAlle.data.data.length, 3, "unbeschränkt: Zeile ohne Kundenangabe bleibt wie bisher");
  const fremd = await api("GET", `/alerts?customer=${ids.B.customer}`, "nurA");
  const unbekannt = await api("GET", "/alerts?customer=987654", "nurA");
  assert.equal(fremd.status, 404);
  assert.equal(fremd.text, unbekannt.text);

  assert.equal((await api("GET", "/jobs/runs/5", "nurA")).status, 404, "Lauf eines kundenübergreifenden Jobs");
  assert.equal((await api("GET", "/jobs/runs/5", "unbeschraenkt")).status, 200);
  const rB = await api("GET", `/customers/${ids.B.customer}/rmm`, "nurA");
  assert.equal(rB.status, 404);
  assert.equal(rB.text, (await api("GET", "/customers/987654/rmm", "nurA")).text);
});

// --- 3. Webhooks ----------------------------------------------------------------------------------
test("Webhook eines beschränkten Besitzers: Zustellung nur für Kunden im Kreis", async () => {
  await app.webhooks.tick(); // Stand nachziehen (noch kein Webhook)
  const h = await su("POST", "/api/settings/webhooks", { name: "Kreis", url: "https://hooks.example.test/in", events: ["ticket.created"] });
  assert.equal(h.status, 201, h.text);
  getDb().prepare("UPDATE webhooks SET owner = ?, owner_name = ? WHERE id = ?").run(ACC.nurA.username, "Nur A", h.data.id);
  sent.length = 0;
  const tA = (await su("POST", "/api/tickets", { customerId: ids.A.customer, title: `Hook ${MARK_A}` })).data.id;
  const tB = (await su("POST", "/api/tickets", { customerId: ids.B.customer, title: `Hook ${MARK_B}` })).data.id;
  await app.webhooks.tick();
  const rows = getDb().prepare("SELECT ticket_id FROM webhook_deliveries WHERE webhook_id = ?").all(h.data.id).map((r) => r.ticket_id);
  assert.ok(rows.includes(tA), "Ticket von A zugestellt");
  assert.ok(!rows.includes(tB), "Ticket von B nicht");
  assert.ok(!sent.some((s) => s.body.includes(MARK_B)));
  // Gegenprobe: derselbe Webhook für einen unbeschränkten Besitzer bekommt B.
  getDb().prepare("UPDATE webhooks SET owner = ? WHERE id = ?").run(ACC.unbeschraenkt.username, h.data.id);
  const tB2 = (await su("POST", "/api/tickets", { customerId: ids.B.customer, title: `Hook2 ${MARK_B}` })).data.id;
  await app.webhooks.tick();
  assert.ok(getDb().prepare("SELECT 1 FROM webhook_deliveries WHERE webhook_id = ? AND ticket_id = ?").get(h.data.id, tB2));
  getDb().prepare("UPDATE webhooks SET active = 0 WHERE id = ?").run(h.data.id);
});

// --- 4. Assistent ---------------------------------------------------------------------------------
const requests = [];
async function ask(account) {
  process.env.ANTHROPIC_API_KEY = "test-key";
  requests.length = 0;
  try {
    const r = await call("POST", "/api/assistant/interpret", userHdr(account), { message: "Welche Tickets sind offen?" });
    return { ...r, seen: JSON.stringify(requests) + r.text };
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
}

// Probebetrieb 12-07: das Widget bestätigt sich per OPTIONS (Allow: POST). Der Riegel darf diese
// Nachfrage für Beschränkte nicht ablehnen, sonst bleibt der Knopf des Assistenten verborgen.
test("Assistent: OPTIONS-Nachfrage des Widgets geht auch für Beschränkte durch (Allow nennt POST)", async () => {
  for (const account of ["nurA", "leer", "unbeschraenkt"]) {
    const res = await fetch(base + "/api/assistant/interpret", { method: "OPTIONS", headers: userHdr(account) });
    assert.ok(res.status < 300, `${account}: ${res.status}`);
    assert.match(res.headers.get("allow") || "", /(^|,)POST(,|$)/, account);
  }
});

test("Assistent: Kontext (Kunden, Tickets) nur aus dem Kreis", async () => {
  const nurA = await ask("nurA");
  assert.ok(requests.length > 0 || nurA.status !== 200, "Modell gefragt");
  assert.ok(nurA.seen.includes(MARK_A), "Kunde/Tickets von A im Kontext");
  assert.ok(!nurA.seen.includes(MARK_B), "nichts von B");
  const leer = await ask("leer");
  assert.ok(!leer.seen.includes(MARK_A) && !leer.seen.includes(MARK_B));
  const alle = await ask("unbeschraenkt");
  assert.ok(alle.seen.includes(MARK_A) && alle.seen.includes(MARK_B));
});

// --- 5. Benachrichtigungen und Kalender-Feed (P7) ----------------------------------------------------
const stackMail = require("@emha/stack-core/stack-mail");
const N = require("../lib/notify");
const RM = require("../lib/contract-reminders");
const ICAL = require("../lib/ical");

async function captureNotify(fn) {
  const out = [];
  const orig = stackMail.notify;
  stackMail.notify = async (p) => { out.push(p); return { ok: true, sent: 1, skipped: [] }; };
  try { await fn(); await N.settle(); } finally { stackMail.notify = orig; }
  return out;
}

test("Empfänger-Auswahl: einzelne Empfänger nach Kreis gefiltert, Gruppen mit zentraler Kundenkennung", async () => {
  const users = [ACC.leer.username, ACC.nurA.username, ACC.unbeschraenkt.username];
  const ticketOf = (k) => getDb().prepare("SELECT * FROM tickets WHERE id = ?").get(ids[k].ticket);
  const out = await captureNotify(async () => {
    N.sendEvent({ event: N.EVENTS.watchUpdate, ticket: ticketOf("B"), text: "x", actor: null, recipients: { users, groups: ["admins"] }, dedupeKey: "b" });
    N.sendEvent({ event: N.EVENTS.watchUpdate, ticket: ticketOf("A"), text: "x", actor: null, recipients: { users }, dedupeKey: "a" });
    N.sendEvent({ event: N.EVENTS.assigned, ticket: ticketOf("B"), text: "x", actor: null, recipients: { users: [ACC.nurA.username] }, dedupeKey: "c" });
  });
  const by = Object.fromEntries(out.map((p) => [p.dedupeKey, p]));
  assert.deepEqual(by.b.recipients, { users: [ACC.unbeschraenkt.username], groups: ["admins"] });
  assert.equal(by.b.customerId, CENTRAL_B, "Gruppen: settings filtert über die zentrale Kennung");
  assert.deepEqual(by.a.recipients, { users: [ACC.nurA.username, ACC.unbeschraenkt.username] });
  assert.equal(by.a.customerId, CENTRAL_A);
  assert.equal(by.c, undefined, "niemand übrig: keine Nachricht");
});

test("Sammelmail Vertragsablauf: Unbeschränkte die ganze Liste, Beschränkte nur ihre Kunden", async () => {
  const db = getDb();
  const day = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  for (const k of ["A", "B"]) {
    db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, renews_at, active, created_at) VALUES (?, ?, 'flatrate', 'jahr', '2026-01-01', ?, 1, 0)").run(ids[k].customer, `Vertrag ${k}`, day);
  }
  const sentMails = [];
  const job = RM.createContractReminderJob({
    db, notify: async (p) => { sentMails.push(p); return { ok: true }; },
    recipients: async () => ({ users: [ACC.leer.username, ACC.nurA.username, ACC.unbeschraenkt.username], groups: ["admins"] }),
    recipientScope: app.recipientScope, log: { error() {} },
  });
  const r = await job.runOnce({ force: true });
  assert.equal(r.sent, true, JSON.stringify(r));
  const main = sentMails.find((p) => p.recipients.groups);
  assert.deepEqual(main.recipients, { users: [ACC.unbeschraenkt.username], groups: ["admins"] });
  assert.ok(main.text.includes(MARK_A) && main.text.includes(MARK_B));
  const own = sentMails.filter((p) => !p.recipients.groups);
  assert.equal(own.length, 1, "leer bekommt nichts");
  assert.deepEqual(own[0].recipients, { users: [ACC.nurA.username] });
  assert.ok(own[0].text.includes(MARK_A) && !own[0].text.includes(MARK_B));
});

test("Kalender-Feed: nur Einsätze bei Kunden im Kreis des Feed-Besitzers", async () => {
  const db = getDb();
  const now = Date.now();
  const feed = async (account) => {
    const u = ACC[account].username;
    for (const k of ["A", "B"]) {
      db.prepare("INSERT INTO ticket_appointments (ticket_id, username, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(ids[k].ticket, u, now + 3600000, now + 7200000, now, now);
    }
    const key = ICAL.createFeed(db, u, now, UIDS[u]); // wie das Anlegen im Dialog: mit der uid des Besitzers (Altlinks ohne uid: kke-ical-scope.test.js)
    const r = await fetch(`${base}/api/public/ical/${key}.ics`, { headers: { "X-Internal-Auth": "test" } });
    return { status: r.status, text: await r.text() };
  };
  const nurA = await feed("nurA");
  assert.equal(nurA.status, 200);
  assert.ok(nurA.text.includes(MARK_A) && !nurA.text.includes(MARK_B));
  const leer = await feed("leer");
  assert.equal(leer.status, 200);
  assert.ok(!leer.text.includes(MARK_A) && !leer.text.includes(MARK_B));
  const alle = await feed("unbeschraenkt");
  assert.ok(alle.text.includes(MARK_A) && alle.text.includes(MARK_B));
});

// --- 6. Review Welle 1 Nr. 2: Zeiteintrag bleibt beim Kunden, Ticket wandert weiter --------------------
test("Zeiteintrag am verschobenen Ticket: für Beschränkte unbekannt, im Nachweis ohne fremde Ticketangaben", async () => {
  const db = getDb();
  const day = new Date().toISOString().slice(0, 10);
  const t = await su("POST", "/api/tickets", { customerId: ids.A.customer, title: `Verschoben ${MARK_B}` });
  assert.equal(t.status, 201, t.text);
  const entry = Number(db.prepare("INSERT INTO time_entries (ticket_id, customer_id, author, minutes, billable, description, worked_on, created_at) VALUES (?, ?, ?, 30, 1, 'Arbeit', ?, ?)")
    .run(t.data.id, ids.A.customer, ACC.nurA.username, day, Date.now()).lastInsertRowid);
  db.prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(ids.B.customer, t.data.id);

  const asA = (method, url, body) => call(method, url, userHdr("nurA"), body);
  for (const method of ["PUT", "DELETE"]) {
    const fremd = await asA(method, `/api/time-entries/${entry}`, method === "PUT" ? { minutes: 45 } : undefined);
    const unbekannt = await asA(method, "/api/time-entries/987654", method === "PUT" ? { minutes: 45 } : undefined);
    assert.equal(fremd.status, 404, `${method}: ${fremd.text}`);
    assert.equal(fremd.text, unbekannt.text, method);
  }
  assert.ok(db.prepare("SELECT 1 FROM time_entries WHERE id = ?").get(entry), "nicht gelöscht");

  const url = `/api/reports/leistungsnachweis?customerId=${ids.A.customer}&from=${day}&to=${day}`;
  const nachweisA = await asA("GET", url);
  assert.equal(nachweisA.status, 200, nachweisA.text);
  assert.ok(!has(nachweisA, MARK_B), "Titel des fremden Tickets nicht im Nachweis");
  assert.ok(nachweisA.text.includes("Ticket eines anderen Kunden"));
  assert.equal(nachweisA.data.totals.minutes >= 30, true, "die Leistung selbst bleibt im Nachweis");
  // Review Welle 4: auch die interne ID des fremden Tickets steht nirgends im Nachweis.
  const fremdeIds = [];
  JSON.stringify(nachweisA.data, (k, v) => { if (k === "ticketId" && v === t.data.id) fremdeIds.push(v); return v; });
  assert.deepEqual(fremdeIds, [], "interne ID des fremden Tickets nicht im Nachweis");
  const nachweisAlle = await call("GET", url, userHdr("unbeschraenkt"));
  assert.ok(has(nachweisAlle, MARK_B), "unbeschränkt unverändert");
  const liste = await asA("GET", `/api/time-entries?customerId=${ids.A.customer}`);
  assert.ok(!has(liste, MARK_B));
});
