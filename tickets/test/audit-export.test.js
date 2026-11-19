// Zentrales Protokoll (P12): GET /api/internal/audit-export — ticket_events (nur Arten mit
// Änderungscharakter, erst nach dem Zusammenführungsfenster), api_audit, webhook_admin_log,
// automation_log. Nur settings, hinter derselben Prüfung wie die Console-Routen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-auditexport-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const L = require("@emha/stack-core/audit-export");
const { KINDS, SETTLE_MS } = require("../lib/audit-source");

const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets"); // Dienst-Token (vf-w3b-auth)
let server;
let base;

async function get(url, headers = SETTINGS) {
  const res = await fetch(base + url, { headers });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const old = Date.now() - SETTLE_MS - 60 * 1000;
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run("Musterbau GmbH", old, "kunde-zentral-1").lastInsertRowid;
  const t = db.prepare("INSERT INTO tickets (number, customer_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(4711, cust, "Drucker", old, old).lastInsertRowid;
  const ev = db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)");
  ev.run(t, "a.schmidt", "status", JSON.stringify({ from: "neu", to: "offen", geheim: "x" }), old);
  ev.run(t, "a.schmidt", "comment", JSON.stringify({ text: "Interner Kommentar" }), old);
  ev.run(t, "b.keller", "ticket_changed", JSON.stringify({ felder: { melder: { from: "Anna Muster", to: "Ben Muster" }, titel: { from: "a", to: "b" } } }), old);
  ev.run(t, null, "assignee", JSON.stringify({ from: null, to: "b.keller", auto: true, regel: "Drucker an Ben" }), old);
  ev.run(t, "a.schmidt", "priority", JSON.stringify({ from: "normal", to: "hoch" }), Date.now()); // noch im Zusammenführungsfenster
  db.prepare("INSERT INTO api_keys (public_id, key_hash, key_hint, name, owner, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("pub1", "hash", "abcd", "Monitoring-Skript", "a.schmidt", "a.schmidt", old);
  db.prepare("INSERT INTO api_audit (key_id, method, route, status, error_code, ip, duration_ms, created_at) VALUES (1, 'GET', '/api/v1/tickets', 200, NULL, '203.0.113.77', 12, ?)").run(old);
  db.prepare("INSERT INTO webhook_admin_log (webhook_id, webhook_name, action, actor, actor_name, owner, created_at) VALUES (3, 'Chat', 'created', 'a.schmidt', 'Anna', 'a.schmidt', ?)").run(old);
  const rule = db.prepare('INSERT INTO automations (name, "trigger", created_at) VALUES (?, ?, ?)').run("Drucker an Ben", "ticket_created", old).lastInsertRowid;
  db.prepare('INSERT INTO automation_log (automation_id, ticket_id, "trigger", outcome, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(rule, t, "ticket_created", "matched", JSON.stringify([{ type: "assign", to: "x@y.example" }]), old);
});
after(() => server && server.close());

test("Arten-Liste im Code: Status, Zuweisung, Löschen, Zusammenführen, Abrechnung, Einstellungen", () => {
  for (const k of ["status", "assignee", "team", "merge", "protocol_deleted", "time_deleted", "abgerechnet", "abrechnung_storniert", "portal_mode"]) assert.ok(KINDS.includes(k), k);
  for (const k of ["comment", "public_reply", "mail_in", "call"]) assert.ok(!KINDS.includes(k), k);
});

test("ohne Console-Geheimnis 404, fremder Aufrufer 403", async () => {
  assert.equal((await get("/api/internal/audit-export", { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" })).status, 404);
  assert.equal((await get("/api/internal/audit-export", require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets"))).status, 404, "fremder Absender scheitert an der Sperre (immer 404)");
});

test("Normalform: gefilterte Arten, Feld-Allowlist, junge Einträge warten, alle vier Tabellen", async () => {
  const r = await get("/api/internal/audit-export");
  assert.equal(r.status, 200);
  const ids = r.data.entries.map((e) => e.sourceId);
  assert.deepEqual(ids, ["ticket_events:1", "ticket_events:3", "ticket_events:4", "api_audit:1", "webhook_admin_log:1", "automation_log:1"]);
  const [status, changed, assign, api, hook, auto] = r.data.entries;
  assert.deepEqual(status.detail, { ticket: 4711, from: "neu", to: "offen" });
  assert.equal(status.customerCentralId, "kunde-zentral-1");
  assert.equal(status.entityId, "4711");
  assert.deepEqual(changed.detail, { ticket: 4711, felder: ["melder", "titel"] });
  assert.ok(!JSON.stringify(r.data).includes("Anna Muster"));
  assert.equal(assign.actorRaw, "automatik");
  assert.equal(api.detail.ip, "203.0.113.0/24");
  assert.equal(api.actorRaw, "a.schmidt");
  assert.equal(api.detail.zugang, "Monitoring-Skript");
  assert.equal(hook.action, "webhook.created");
  assert.deepEqual(auto.detail, { regel: "Drucker an Ben", ausloeser: "ticket_created", ticket: 4711, schritte: 1 });
  assert.ok(!JSON.stringify(r.data).includes("x@y.example"));
  const cur = L.decodeCursor(r.data.cursor);
  assert.equal(cur.ticket_events, 4, "der junge Eintrag 5 bleibt hinter dem Cursor");
});

test("Cursor: zweiter Abruf liefert nichts Neues, Seite mit limit=2 hat hasMore", async () => {
  const p1 = await get("/api/internal/audit-export?limit=2");
  assert.deepEqual(p1.data.entries.map((e) => e.sourceId), ["ticket_events:1", "ticket_events:3"], "comment fällt schon in der Abfrage weg");
  assert.equal(p1.data.hasMore, true);
  const p2 = await get(`/api/internal/audit-export?limit=2&since=${p1.data.cursor}`);
  assert.deepEqual(p2.data.entries.map((e) => e.sourceId), ["ticket_events:4", "api_audit:1"]);
  const first = await get("/api/internal/audit-export");
  const again = await get(`/api/internal/audit-export?since=${first.data.cursor}`);
  assert.equal(again.data.entries.length, 0);
});
