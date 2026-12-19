// Design-Welle 5 (status): feste Stack-Monitore (kind = internal) heißen in NEU erzeugten Texten wie die App
// („Wissen“ statt „know“): Mail-Betreff, Ticket-Titel, Suche, „Verknüpft“, Monatsbericht. Gespeichert wird
// weiter das Kürzel; Schlüssel (Monitor-Id, externalId) bleiben.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] });
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-anzeigenamen-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { buildMessage } = require("../lib/mail-notify");
const { payloadFor } = require("../lib/ticket-alerts");
const { search } = require("../lib/search");
const { relatedGroups } = require("../lib/related");
const { buildMonthlyAvailability, AVAILABILITY_KINDS } = require("../lib/monthly-report");
const { monitorDisplayName } = require("../lib/display-name");
const { SYSTEM } = require("@emha/stack-core/stack-scope");

const db = getDb();
const C = "99999999-2222-3333-4444-555555555555";
const cust = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES ('Musterbau GmbH', ?, 'K-9', 1, ?)").run(C, Date.now()).lastInsertRowid;
function monitor(kind, name, customerId = cust) {
  const now = Date.now();
  const id = db
    .prepare(`INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, NULL, '{}', 300, 1, 1, 0, 0, ?, ?)`)
    .run(kind, name, customerId, now, now).lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at) VALUES (?, 'down', ?, ?)").run(id, now - 60000, now);
  return id;
}

test("Mail-Betreff nennt den Anzeigenamen des internen Monitors", () => {
  const msg = buildMessage({ transition: "down", monitorName: monitorDisplayName("internal", "know"), customerName: null, detail: "", now: Date.now(), since: null, brandName: "", url: null });
  assert.match(msg.subject, /Wissen/);
  assert.ok(!/\bknow\b/.test(msg.subject));
});

test("Ticket-Titel und Referenz: Anzeigename; Schlüssel (externalId) bleibt monitor:<id>", () => {
  const id = monitor("internal", "dashboard (Kacheln)");
  const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(id);
  const p = payloadFor(db, row, { state: "firing", detail: "x", url: null, at: Date.now() });
  assert.equal(p.title, "Störung: Übersicht (Kacheln)");
  assert.match(p.ref, /^Übersicht \(Kacheln\)/);
  assert.equal(p.externalId, `monitor:${id}`);
  // eigene Monitore bleiben, wie sie heißen
  const own = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitor("http", "know"));
  assert.equal(payloadFor(db, own, { state: "firing", detail: "x", url: null, at: Date.now() }).title, "Störung: know");
});

test("Suche findet interne Monitore unter dem Anzeigenamen und zeigt ihn", () => {
  const id = monitor("internal", "pass");
  const hit = search(db, "passwörter", 20, { baseUrl: "https://status.example.test", scope: SYSTEM }).results.find((r) => r.url.includes(`monitor=${id}`));
  assert.ok(hit, "Treffer über den Anzeigenamen");
  assert.equal(hit.label, "Passwörter");
  const byRaw = search(db, "pass", 20, { baseUrl: "https://status.example.test", scope: SYSTEM }).results.find((r) => r.url.includes(`monitor=${id}`));
  assert.ok(byRaw, "das Kürzel findet ihn weiter");
});

test("Verknüpft: Titel mit Anzeigename, Ref bleibt monitor:<id>", () => {
  const id = monitor("internal", "share");
  const scope = { has: () => true };
  const [g] = relatedGroups(db, { ref: { app: "customers", type: "customer", id: C } }, { baseUrl: "https://status.example.test", scope });
  const item = g.items.find((i) => i.ref === `emha:status:monitor:${id}`);
  assert.ok(item);
  assert.equal(item.title, "Dateiversand");
});

test("Monatsbericht: Anzeigename, wenn ein interner Monitor darin steht", () => {
  assert.ok(Array.isArray(AVAILABILITY_KINDS));
  if (!AVAILABILITY_KINDS.includes("internal")) return; // interne Monitore stehen nur im Bericht, wenn die Art dort zählt
  const id = monitor("internal", "know");
  db.prepare("INSERT INTO check_log (monitor_id, ts, success, counted, duration_ms, detail) VALUES (?, ?, 1, 1, 1, '')").run(id, Date.now());
  const r = buildMonthlyAvailability(db, { id: cust, central_id: C, name: "Musterbau GmbH" }, new Date().toISOString().slice(0, 7));
  assert.ok(r.monitors.some((m) => m.id === id && m.name === "Wissen"));
});

test("notifyTransition reicht den Anzeigenamen an die Nachricht (Quelltext-Prüfung, der Versand braucht settings)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "mail-notify.js"), "utf8");
  assert.match(src, /monitorName: monitorDisplayName\(monitor\.kind, monitor\.name\)/);
});

test("öffentliche Statusseite folgt der Systemeinstellung (data-theme-auto, WZ-14)", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "public.html"), "utf8");
  assert.match(html.split("\n")[1], /<html[^>]* data-theme-auto/);
});
