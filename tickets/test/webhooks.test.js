// Webhooks (Welle 4, Migration 44): SSRF-Schutz beim Anlegen und vor jeder Zustellung (DNS-Pinning),
// Ereignisse aus Verlauf/Kommentaren/Alarmen, Sichtbarkeit des Besitzers, interne Notizen nur mit
// Schalter, HMAC-Signatur, Wiederholung mit Backoff, Abschalten nach Dauerfehlern + Glockenmeldung,
// Test senden, Zustell-Log, Geheimnis verschlüsselt, fail-closed ohne Rechte, Demo-Seed.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-hooks-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3562";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "STACK_PERMS_STRICT"]) delete process.env[k];
process.env.TICKETS_WEBHOOK_KEY = "test-webhook-key";

const PERMS = require("@emha/stack-core/stack-perms");
const W = require("../lib/webhooks");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ALL = PERMS.ALL_KEYS;
const ROLES = {
  "a.schmidt": ALL,
  "b.keller": ALL.filter((k) => !["tickets.alle-sehen", "tickets.offene-pool-sehen"].includes(k)),
};
let settingsBroken = false;
const notified = [];
const fakeSettings = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    const u = new URL(req.url, "http://x");
    const user = u.searchParams.get("user");
    if (u.pathname === "/api/internal/permissions") {
      if (settingsBroken || !ROLES[user]) { res.statusCode = 500; return res.end("{}"); }
      return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] }));
    }
    if (u.pathname === "/api/internal/user-security") return res.end(JSON.stringify({ username: user, active: true }));
    if (u.pathname === "/api/internal/notify") { notified.push(JSON.parse(raw || "{}")); res.statusCode = 202; return res.end("{}"); }
    res.statusCode = 404;
    res.end("{}");
  });
});

// DNS-Attrappe und Zustellungs-Attrappe (kein echtes Netz).
const DNS = { "hooks.example.test": ["203.0.113.10"], "rebind.example.test": ["203.0.113.11"], "internal.example.test": ["10.0.0.5"] };
async function fakeResolve(host) {
  const { isBlockedIp } = require("@emha/stack-core/ssrf-guard");
  const net = require("net");
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw Object.assign(new Error("blocked"), { code: "EBLOCKEDTARGET" });
    return host;
  }
  const list = DNS[host];
  if (!list) throw Object.assign(new Error("nx"), { code: "EUNRESOLVED" });
  if (list.some(isBlockedIp)) throw Object.assign(new Error("blocked"), { code: "EBLOCKEDTARGET" });
  return list[0];
}
const sent = [];
let reply = { status: 200 };
async function fakeTransport(req) {
  sent.push(req);
  return typeof reply === "function" ? reply(req) : reply;
}

const H = (user, admin = true) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": user, "X-Authentik-Groups": admin ? "admins" : "" });
const ADMIN = H("a.schmidt");
let app, server, base, db, custA;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function newHook(body, headers = ADMIN) {
  const r = await call("POST", "/api/settings/webhooks", { headers, body: { name: "Hook", url: "https://hooks.example.test/in", events: W.EVENT_KEYS, ...body } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
const hookRow = (id) => db.prepare("SELECT * FROM webhooks WHERE id = ?").get(id);
const deliveriesOf = (id) => db.prepare("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id").all(id);
const off = (id) => db.prepare("UPDATE webhooks SET active = 0 WHERE id = ?").run(id);

before(async () => {
  await new Promise((r) => fakeSettings.listen(3562, "127.0.0.1", r));
  app = createApp({ webhookTransport: fakeTransport, webhookResolve: fakeResolve });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  custA = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
});
after(() => {
  server.close();
  fakeSettings.close();
  app.publicApi.dispatcher.close();
});

test("Ziel-URL: nur https, keine Zugangsdaten, keine internen Namen oder Adressen, muss auflösen", async () => {
  const cases = [
    ["http://hooks.example.test/in", /https/],
    ["https://user:pw@hooks.example.test/in", /Zugangsdaten/],
    ["https://localhost/in", /interne|vollständigen/],
    ["https://tickets:3000/in", /vollständigen Hostnamen/],
    ["https://db.internal/in", /interne Namen/],
    ["https://10.0.0.1/in", /private/],
    ["https://[::1]/in", /private/],
    ["https://169.254.169.254/latest", /private/],
    ["https://internal.example.test/in", /private oder interne/],
    ["https://nx.example.test/in", /nicht auflösen/],
    ["https://hooks.example.test/in#frag", /Anker/],
  ];
  for (const [url, re] of cases) {
    const r = await call("POST", "/api/settings/webhooks", { body: { name: "x", url, events: ["ticket.created"] } });
    assert.equal(r.status, 400, url);
    assert.match(r.data.error, re, url);
  }
  assert.equal((await call("POST", "/api/settings/webhooks", { body: { name: "x", url: "https://hooks.example.test/", events: [] } })).status, 400);
  assert.equal((await call("POST", "/api/settings/webhooks", { body: { name: "x", url: "https://hooks.example.test/", events: ["alles"] } })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM webhooks").get().n, 0);
});

test("Ohne aktiven Webhook zieht der Takt den Stand nach (keine Altlast für neue Webhooks)", async () => {
  await call("POST", "/api/tickets", { body: { customerId: custA, title: "Vor dem Webhook" } });
  await app.webhooks.tick();
  const h = await newHook({ name: "Frisch" });
  await app.webhooks.tick();
  assert.equal(deliveriesOf(h.id).length, 0);
  off(h.id);
});

test("Geheimnis: einmal im Klartext, gespeichert nur verschlüsselt; Signatur prüfbar; Adresse gepinnt", async () => {
  const h = await newHook({ name: "Signatur", events: ["ticket.created"] });
  assert.match(h.secret, /^whsec_/);
  const row = hookRow(h.id);
  assert.ok(!row.secret_enc.includes(h.secret));
  assert.ok(row.secret_enc.startsWith("v1:"));
  // Kein Ersatzschlüssel im Datenverzeichnis (läge im selben Backup).
  assert.ok(!fs.readdirSync(process.env.TICKETS_DATA_DIR).some((f) => /key/i.test(f)));
  sent.length = 0;
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Signiert gemeldet" } })).data;
  await app.webhooks.tick();
  const req = sent.find((s) => JSON.parse(s.body).data.ticket.id === t.id);
  assert.ok(req, "zugestellt");
  assert.equal(req.ip, "203.0.113.10");
  assert.equal(req.url, "https://hooks.example.test/in");
  const ts = req.headers["X-Webhook-Timestamp"];
  const want = `sha256=${crypto.createHmac("sha256", h.secret).update(`${ts}.${req.body}`).digest("hex")}`;
  assert.equal(req.headers["X-Webhook-Signature"], want);
  assert.equal(req.headers["X-Webhook-Event"], "ticket.created");
  const payload = JSON.parse(req.body);
  assert.equal(payload.event, "ticket.created");
  assert.equal(payload.id, req.headers["X-Webhook-Id"]);
  assert.equal(payload.data.ticket.url, `https://tickets.example.test/#/tickets/${t.id}`);
  assert.equal(deliveriesOf(h.id).at(-1).state, "ok");
  off(h.id);
});

test("Status, Änderung, Kommentar: richtige Ereignisse; interne Notizen nur mit Schalter", async () => {
  const pub = await newHook({ name: "Öffentlich", events: ["ticket.status_changed", "ticket.updated", "ticket.commented"] });
  const all = await newHook({ name: "Mit intern", events: ["ticket.commented"], includeInternal: true });
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Ablauf" } })).data;
  await app.webhooks.tick();
  sent.length = 0;
  await call("PATCH", `/api/tickets/${t.id}`, { body: { status: "offen", priority: "hoch" } });
  await call("POST", `/api/tickets/${t.id}/comments`, { body: { body: "Nur intern", internal: true } });
  await call("POST", `/api/tickets/${t.id}/comments`, { body: { body: "Für den Kunden", internal: false } });
  await app.webhooks.tick();
  const ev = (id) => deliveriesOf(id).filter((d) => d.ticket_id === t.id).map((d) => JSON.parse(d.payload_json));
  const p = ev(pub.id);
  const status = p.find((x) => x.event === "ticket.status_changed");
  assert.deepEqual(status.data.change, { from: "neu", to: "offen" });
  const upd = p.find((x) => x.event === "ticket.updated");
  assert.ok(upd.data.changes.includes("priority"));
  assert.deepEqual(p.filter((x) => x.event === "ticket.commented").map((x) => x.data.comment.body), ["Für den Kunden"]);
  assert.deepEqual(ev(all.id).map((x) => x.data.comment.body).sort(), ["Für den Kunden", "Nur intern"]);
  off(pub.id);
  off(all.id);
});

test("Alarm → alert.created", async () => {
  const h = await newHook({ name: "Alarme", events: ["alert.created"] });
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Alarmticket" } })).data;
  await app.webhooks.tick();
  db.prepare("INSERT INTO ticket_alerts (ticket_id, source, external_id, severity, title, first_at, last_at) VALUES (?, 'status', 'm-1', 'kritisch', 'Webserver down', ?, ?)").run(t.id, Date.now(), Date.now());
  await app.webhooks.tick();
  const d = deliveriesOf(h.id).map((x) => JSON.parse(x.payload_json));
  assert.equal(d.length, 1);
  assert.equal(d[0].event, "alert.created");
  assert.equal(d[0].data.alert.title, "Webserver down");
  off(h.id);
});

test("Sichtbarkeit des Besitzers: Keller-Webhook bekommt nur seine Tickets", async () => {
  const h = await newHook({ name: "Keller", events: ["ticket.created"] }, H("b.keller"));
  await call("POST", "/api/tickets", { body: { customerId: custA, title: "Fremd" } });
  const mine = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Für Keller", assignee: "b.keller" } })).data;
  await app.webhooks.tick();
  assert.deepEqual(deliveriesOf(h.id).map((d) => d.ticket_id), [mine.id]);
  off(h.id);
});

test("Rechte nicht abrufbar → Takt wartet ohne Verlust (fail-closed)", async () => {
  const h = await newHook({ name: "Wartet", events: ["ticket.created"] });
  const cur = db.prepare("SELECT event_id FROM webhook_cursor").get().event_id;
  PERMS.clearCache();
  settingsBroken = true;
  const t = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Während Ausfall" } })).data;
  await app.webhooks.tick();
  assert.equal(deliveriesOf(h.id).length, 0);
  assert.equal(db.prepare("SELECT event_id FROM webhook_cursor").get().event_id, cur);
  settingsBroken = false;
  PERMS.clearCache();
  await app.webhooks.tick();
  assert.deepEqual(deliveriesOf(h.id).map((d) => d.ticket_id), [t.id]);
  off(h.id);
});

test("Fehler: Backoff, 7 Versuche, nach 3 gescheiterten Zustellungen aus + Glockenmeldung", async () => {
  const h = await newHook({ name: "Kaputt", events: ["ticket.created"] });
  reply = { status: 500 };
  notified.length = 0;
  for (let i = 0; i < 3; i++) await call("POST", "/api/tickets", { body: { customerId: custA, title: `Fehlschlag ${i}` } });
  const before = Date.now();
  await app.webhooks.tick();
  let ds = deliveriesOf(h.id);
  assert.equal(ds.length, 3);
  for (const d of ds) {
    assert.equal(d.state, "pending");
    assert.equal(d.attempts, 1);
    assert.equal(d.last_status, 500);
    assert.ok(d.next_attempt_at >= before + W.BACKOFF_MS[0] - 1000);
  }
  for (let n = 2; n <= W.MAX_ATTEMPTS; n++) {
    db.prepare("UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE webhook_id = ? AND state = 'pending'").run(h.id);
    await app.webhooks.tick();
  }
  ds = deliveriesOf(h.id);
  assert.ok(ds.every((d) => d.state === "failed" && d.attempts === W.MAX_ATTEMPTS));
  const row = hookRow(h.id);
  assert.equal(row.active, 0);
  assert.match(row.disabled_reason, /3 Zustellungen/);
  await new Promise((r) => setTimeout(r, 50));
  const bell = notified.find((n) => n.recipients && n.recipients.users && n.recipients.users.includes("a.schmidt") && /Kaputt/.test(n.subject));
  assert.ok(bell, "Glockenmeldung an den Besitzer");
  assert.equal(bell.event, "tickets.webhook_disabled");
  assert.ok(!bell.channels, "Glocke und Mail (kein Einschränken auf inapp)");
  // Wieder einschalten setzt die Serie zurück; gescheiterte lassen sich erneut senden.
  reply = { status: 204 };
  const upd = await call("PUT", `/api/settings/webhooks/${h.id}`, { body: { name: "Kaputt", url: "https://hooks.example.test/in", events: ["ticket.created"], active: true } });
  assert.equal(upd.status, 200);
  assert.equal(hookRow(h.id).fail_streak, 0);
  assert.equal((await call("POST", `/api/settings/webhooks/deliveries/${ds[0].id}/retry`)).status, 200);
  await app.webhooks.tick();
  assert.equal(deliveriesOf(h.id)[0].state, "ok");
  assert.equal((await call("POST", `/api/settings/webhooks/deliveries/${ds[0].id}/retry`)).status, 409);
  off(h.id);
});

test("Weiterleitung wird nicht verfolgt; DNS-Wechsel auf interne Adresse wird vor dem Versuch gesperrt", async () => {
  const h = await newHook({ name: "Umweg", url: "https://rebind.example.test/in", events: ["ticket.created"] });
  reply = { status: 302 };
  await call("POST", "/api/tickets", { body: { customerId: custA, title: "Umleitung" } });
  await app.webhooks.tick();
  assert.match(deliveriesOf(h.id).at(-1).last_error, /Weiterleitung/);
  DNS["rebind.example.test"] = ["10.1.2.3"];
  sent.length = 0;
  db.prepare("UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE webhook_id = ?").run(h.id);
  await app.webhooks.tick();
  assert.equal(sent.length, 0, "keine Verbindung zu einer internen Adresse");
  assert.match(deliveriesOf(h.id).at(-1).last_error, /interne Adresse/);
  reply = { status: 200 };
  off(h.id);
});

test("Test senden: sofort, einmal, auch wenn aus; Zustell-Log sichtbar; Geheimnis erneuern", async () => {
  const h = await newHook({ name: "Probe", events: ["ticket.created"], active: false });
  reply = { status: 200 };
  const r = await call("POST", `/api/settings/webhooks/${h.id}/test`);
  assert.equal(r.status, 200);
  assert.equal(r.data.delivery.state, "ok");
  reply = { error: "ECONNREFUSED" };
  const f = await call("POST", `/api/settings/webhooks/${h.id}/test`);
  assert.equal(f.data.delivery.state, "failed");
  assert.equal(hookRow(h.id).fail_streak, 0);
  const log = await call("GET", `/api/settings/webhooks/${h.id}/deliveries`);
  assert.equal(log.data.deliveries.length, 2);
  assert.ok(log.data.deliveries.every((d) => d.test && d.event === "ping"));
  const rot = await call("POST", `/api/settings/webhooks/${h.id}/rotate`);
  assert.match(rot.data.secret, /^whsec_/);
  assert.notEqual(rot.data.secret, h.secret);
  reply = { status: 200 };
  sent.length = 0;
  await call("POST", `/api/settings/webhooks/${h.id}/test`);
  const req = sent[0];
  const want = `sha256=${crypto.createHmac("sha256", rot.data.secret).update(`${req.headers["X-Webhook-Timestamp"]}.${req.body}`).digest("hex")}`;
  assert.equal(req.headers["X-Webhook-Signature"], want);
  assert.equal((await call("DELETE", `/api/settings/webhooks/${h.id}`)).status, 200);
  assert.equal(hookRow(h.id), undefined);
});

test("Fremder Webhook: nur der Besitzer ändert und erneuert; andere deaktivieren/löschen mit Verlauf und Meldung; URL maskiert", async () => {
  const KELLER = H("b.keller");
  const h = await newHook({ name: "Keller privat", url: "https://hooks.example.test/geheim/pfad?token=abc", events: ["ticket.created"] }, KELLER);
  const before = hookRow(h.id);
  // Liste: der Kollege sieht Host und maskierten Pfad, der Besitzer die volle Adresse.
  const adminView = (await call("GET", "/api/settings/api-keys")).data;
  const seen = adminView.webhooks.find((w) => w.id === h.id);
  assert.equal(seen.isOwner, false);
  assert.equal(seen.url, null);
  assert.equal(seen.urlMasked, "https://hooks.example.test/…");
  assert.ok(!JSON.stringify(adminView).includes("geheim") && !JSON.stringify(adminView).includes("token=abc"), "Pfad und Query nicht an Nicht-Besitzer");
  assert.equal((await call("GET", `/api/settings/webhooks/${h.id}/deliveries`)).data.webhook.url, null);
  const own = (await call("GET", "/api/settings/api-keys", { headers: KELLER })).data.webhooks.find((w) => w.id === h.id);
  assert.equal(own.isOwner, true);
  assert.equal(own.url, "https://hooks.example.test/geheim/pfad?token=abc");
  assert.equal(W.maskUrl("https://hooks.example.test/"), "https://hooks.example.test/");
  assert.equal(W.maskUrl("https://hooks.example.test:8443/x"), "https://hooks.example.test:8443/…");

  // Ändern (Ziel umbiegen, interne Notizen an) und Geheimnis erneuern: nur der Besitzer.
  const put = await call("PUT", `/api/settings/webhooks/${h.id}`, { body: { name: "Umgebogen", url: "https://rebind.example.test/meins", events: W.EVENT_KEYS, includeInternal: true, active: true } });
  assert.equal(put.status, 403);
  assert.match(put.data.error, /Nur der Besitzer/);
  const rot = await call("POST", `/api/settings/webhooks/${h.id}/rotate`);
  assert.equal(rot.status, 403);
  assert.equal(rot.data.secret, undefined);
  const after1 = hookRow(h.id);
  assert.equal(after1.url, before.url);
  assert.equal(after1.include_internal, 0);
  assert.equal(after1.secret_enc, before.secret_enc);
  assert.equal(after1.name, "Keller privat");

  // Deaktivieren darf der Kollege — mit Verlauf und Glocke an den Besitzer.
  notified.length = 0;
  const offR = await call("POST", `/api/settings/webhooks/${h.id}/deactivate`);
  assert.equal(offR.status, 200, JSON.stringify(offR.data));
  assert.equal(hookRow(h.id).active, 0);
  assert.match(hookRow(h.id).disabled_reason, /a\.schmidt/);
  assert.ok(offR.data.webhookLog.some((e) => e.webhookId === h.id && e.action === "deaktiviert" && e.actor === "a.schmidt" && e.owner === "b.keller" && e.foreign));
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(notified.some((n) => n.recipients.users.includes("b.keller") && /deaktiviert/.test(n.subject)), "Glocke an den Besitzer");
  // Wieder einschalten nur durch den Besitzer.
  assert.equal((await call("PUT", `/api/settings/webhooks/${h.id}`, { body: { name: "Keller privat", url: before.url, events: ["ticket.created"], active: true } })).status, 403);
  assert.equal((await call("PUT", `/api/settings/webhooks/${h.id}`, { headers: KELLER, body: { name: "Keller privat", url: before.url, events: ["ticket.created"], active: true } })).status, 200);
  assert.equal(hookRow(h.id).active, 1);

  // Eigenes Deaktivieren: keine Glocke an sich selbst.
  const mine = await newHook({ name: "Eigener" });
  notified.length = 0;
  assert.equal((await call("POST", `/api/settings/webhooks/${mine.id}/deactivate`)).status, 200);
  assert.equal((await call("POST", `/api/settings/webhooks/${mine.id}/deactivate`)).status, 200, "zweimal ist harmlos");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(notified.filter((n) => /Eigener/.test(n.subject)).length, 0);

  // Löschen darf der Kollege; der Verlauf überlebt den Webhook.
  notified.length = 0;
  const del = await call("DELETE", `/api/settings/webhooks/${h.id}`);
  assert.equal(del.status, 200);
  assert.equal(hookRow(h.id), undefined);
  assert.ok(del.data.webhookLog.some((e) => e.webhookId === h.id && e.action === "geloescht" && e.actionWord === "gelöscht" && e.webhookName === "Keller privat"));
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(notified.some((n) => n.recipients.users.includes("b.keller") && /gelöscht/.test(n.subject)));
  assert.equal((await call("POST", `/api/settings/webhooks/${h.id}/deactivate`)).status, 404);
  await call("DELETE", `/api/settings/webhooks/${mine.id}`);
});

test("Fremde API-Schlüssel: nicht änderbar (kein PUT), nur widerrufbar — mit Namen des Widerrufenden", async () => {
  const k = await call("POST", "/api/settings/api-keys", { headers: H("b.keller"), body: { name: "Keller-Skript", scopes: ["tickets:read"] } });
  assert.equal(k.status, 201, JSON.stringify(k.data));
  const put = await call("PUT", `/api/settings/api-keys/${k.data.id}`, { body: { name: "umbenannt", scopes: ["tickets:write"] } });
  assert.ok([404, 405].includes(put.status), `kein Ändern möglich (Status ${put.status})`);
  const row = db.prepare("SELECT * FROM api_keys WHERE id = ?").get(k.data.id);
  assert.equal(row.name, "Keller-Skript");
  assert.equal((await call("POST", `/api/settings/api-keys/${k.data.id}/revoke`)).status, 200);
  assert.equal(db.prepare("SELECT revoked_by FROM api_keys WHERE id = ?").get(k.data.id).revoked_by, "a.schmidt");
});

test("Verwaltung nur mit „einstellungen.verwalten“", async () => {
  ROLES["c.ohne"] = ALL.filter((k) => k !== "einstellungen.verwalten");
  const r = await call("POST", "/api/settings/webhooks", { headers: H("c.ohne", false), body: { name: "x", url: "https://hooks.example.test/", events: ["ticket.created"] } });
  assert.equal(r.status, 403);
});

test("Demo-Seed: zwei Schlüssel ohne gültigen Klartext (einer mit RMM-Bereichen), ein Webhook aus — idempotent", async () => {
  const seed = require("../seed-demo");
  const first = seed.run({});
  const second = seed.run({});
  assert.equal(first.apiKeysCreated, 2);
  assert.equal(first.webhooksCreated, 1);
  assert.equal(second.apiKeysCreated, 0);
  assert.equal(second.webhooksCreated, 0);
  const keys = db.prepare("SELECT * FROM api_keys WHERE demo = 1 ORDER BY id").all();
  const hooks = db.prepare("SELECT * FROM webhooks WHERE demo = 1").all();
  assert.equal(keys.length, 2);
  assert.deepEqual(JSON.parse(keys[1].scopes_json), ["devices:read", "customers:read", "rmm:read", "rmm:alerts"], "Paket api-rmm");
  assert.ok(keys[1].expires_at > Date.now());
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].active, 0);
  assert.match(hooks[0].url, /^https:\/\/example\.com\//, "Ziel löst auf (kein .invalid mehr)");
  const opened = W.createSealer().open(hooks[0].secret_enc, `webhook:${hooks[0].id}`);
  assert.match(opened, /^whsec_/, "Signatur-Geheimnis mit dem Server-Schlüssel lesbar");
  assert.notEqual(hooks[0].secret_hint, "whsec_…demo");
  assert.ok(keys[0].expires_at > Date.now());
  // Der Demo-Webhook lässt sich testen und scheitert verständlich.
  const r = await call("POST", `/api/settings/webhooks/${hooks[0].id}/test`);
  assert.equal(r.data.delivery.state, "failed");
  assert.ok(r.data.delivery.error);
});

test("Ohne TICKETS_WEBHOOK_KEY: kein Anlegen, kein Erneuern, keine Zustellung — klare Meldung", async () => {
  const h = await newHook({ name: "Vorher", events: ["ticket.created"] });
  const saved = process.env.TICKETS_WEBHOOK_KEY;
  delete process.env.TICKETS_WEBHOOK_KEY;
  try {
    const page = await call("GET", "/api/settings/api-keys");
    assert.equal(page.data.webhooksReady, false);
    const r = await call("POST", "/api/settings/webhooks", { body: { name: "x", url: "https://hooks.example.test/", events: ["ticket.created"] } });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /TICKETS_WEBHOOK_KEY/);
    assert.equal((await call("POST", `/api/settings/webhooks/${h.id}/rotate`)).status, 503);
    sent.length = 0;
    const t = await call("POST", `/api/settings/webhooks/${h.id}/test`);
    assert.equal(t.data.delivery.state, "failed");
    assert.match(t.data.delivery.error, /TICKETS_WEBHOOK_KEY/);
    assert.equal(sent.length, 0);
  } finally {
    process.env.TICKETS_WEBHOOK_KEY = saved;
  }
  assert.equal((await call("GET", "/api/settings/api-keys")).data.webhooksReady, true);
  off(h.id);
});

test("settings-Katalog kennt tickets.webhook_disabled (Glocke und Mail)", () => {
  const catalog = path.join(__dirname, "..", "..", "settings", "lib", "events.js");
  if (!fs.existsSync(catalog)) return; // im Image von tickets liegt settings nicht bei
  const { getEvent } = require(catalog);
  const e = getEvent("tickets.webhook_disabled");
  assert.ok(e);
  assert.equal(e.mail, true);
  assert.equal(e.inapp, true);
});

test("Demo-Seed zieht einen älteren Demo-Webhook nach (example.invalid, Platzhalter-Geheimnis)", () => {
  const seed = require("../seed-demo");
  const hook = db.prepare("SELECT id FROM webhooks WHERE demo = 1").get();
  db.prepare("UPDATE webhooks SET url = 'https://example.invalid/webhook/service-desk', secret_enc = 'demo:ungueltig', secret_hint = 'whsec_…demo' WHERE id = ?").run(hook.id);
  const r = seed.run({});
  assert.equal(r.webhooksCreated, 0);
  assert.equal(r.webhooksUpdated, 1);
  const row = hookRow(hook.id);
  assert.match(row.url, /example\.com/);
  assert.match(W.createSealer().open(row.secret_enc, `webhook:${hook.id}`), /^whsec_/);
  assert.equal(seed.run({}).webhooksUpdated, undefined, "zweiter Lauf ändert nichts");
});

test("Test senden: nur der Besitzer; ein anderer Admin bekommt 403 und es entsteht keine Zustellung", async () => {
  const h = await newHook({ name: "Fremd", events: ["ticket.created"], active: false });
  const foreign = await call("POST", `/api/settings/webhooks/${h.id}/test`, { headers: H("b.keller") });
  assert.equal(foreign.status, 403);
  assert.match(foreign.data.error, /Besitzer/);
  assert.equal(deliveriesOf(h.id).length, 0);
  reply = { status: 200 };
  const own = await call("POST", `/api/settings/webhooks/${h.id}/test`);
  assert.equal(own.status, 200);
  assert.equal(own.data.delivery.state, "ok");
});

test("API-Schlüssel löschen: nur widerrufene, Aufrufe bleiben im Protokoll", async () => {
  const k = await call("POST", "/api/settings/api-keys", { body: { name: "Weg damit", scopes: ["tickets:read"] } });
  assert.equal(k.status, 201, JSON.stringify(k.data));
  const id = k.data.id;
  const early = await call("DELETE", `/api/settings/api-keys/${id}`);
  assert.equal(early.status, 409);
  assert.match(early.data.error, /widerrufen/);
  assert.equal((await call("POST", `/api/settings/api-keys/${id}/revoke`)).status, 200);
  const del = await call("DELETE", `/api/settings/api-keys/${id}`);
  assert.equal(del.status, 200);
  assert.ok(!del.data.keys.some((x) => x.id === id));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE id = ?").get(id).n, 0);
  assert.equal((await call("DELETE", `/api/settings/api-keys/${id}`)).status, 404);
  assert.equal((await call("DELETE", "/api/settings/api-keys/abc")).status, 404);
});
