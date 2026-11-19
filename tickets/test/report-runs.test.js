// Doppelversand-Schutz des automatischen Monatsberichts (P10 monatsbericht, Migration 50): der
// Versand merkt sich den Monat in der Tabelle report_runs statt im Speicher — ein Neustart im
// Sendefenster verschickt nicht noch einmal. Mit einer Attrappe von settings (Mail-Dienst).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-report-runs-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_SMTP_PORT", "TICKETS_SMTP_FROM", "TICKETS_IMAP_HOST", "TICKETS_IMAP_USER", "TICKETS_IMAP_PASS"]) delete process.env[k];

const RR = require("../lib/report-runs");
const { openDb, migrate, getDb } = require("../lib/db");
const { createApp } = require("../server");

const T = (iso) => Date.parse(iso);

// --- Migration 50 und Hilfen -------------------------------------------------------------------------
test("Migration 50: Tabelle report_runs, eindeutig je Monat und Art, idempotent", () => {
  const db = openDb(":memory:");
  migrate(db);
  migrate(db); // zweiter Lauf ändert nichts
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 50").get(), "Version 50 vermerkt");
  const cols = db.prepare("PRAGMA table_info(report_runs)").all().map((c) => c.name);
  assert.deepEqual(cols, ["id", "month", "kind", "sent_at", "sent_by", "detail"]);
  assert.equal(RR.hasRun(db, "2026-09", RR.KIND_MONTHLY_SEND), false);
  assert.equal(RR.recordRun(db, { month: "2026-09", kind: RR.KIND_MONTHLY_SEND, by: "tageslauf", now: 1000, detail: { customers: 3 } }), true);
  assert.equal(RR.hasRun(db, "2026-09", RR.KIND_MONTHLY_SEND), true);
  assert.equal(RR.hasRun(db, "2026-08", RR.KIND_MONTHLY_SEND), false);
  assert.equal(RR.hasRun(db, "2026-09", "andere_art"), false);
  assert.equal(RR.recordRun(db, { month: "2026-09", kind: RR.KIND_MONTHLY_SEND, by: "zweiter", now: 2000 }), false, "zweiter Eintrag wird nicht angelegt");
  const row = db.prepare("SELECT * FROM report_runs").get();
  assert.equal(row.sent_by, "tageslauf");
  assert.equal(row.sent_at, 1000);
  assert.deepEqual(JSON.parse(row.detail), { customers: 3 });
});

test("Migration 50 ist angewendet, die Liste bleibt aufsteigend und ohne Doppel", () => {
  // Welle C: hinter 50 folgen 51 (csat) und 52 (fristen) — „die letzte" ist 50 nicht mehr.
  const db = openDb(":memory:");
  migrate(db);
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  assert.ok(versions.includes(50));
  const list = require("../lib/db").MIGRATIONS.map((m) => m.version);
  assert.deepEqual(list, [...list].sort((a, b) => a - b), "MIGRATIONS aufsteigend");
  assert.equal(new Set(list).size, list.length, "keine Nummer doppelt");
  assert.deepEqual(versions, list);
});

// --- Attrappe settings ---------------------------------------------------------------------------------
const calls = [];
let notifyStatus = 200;
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, path: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; return res.end("{}"); }
    if (req.url === "/api/internal/notify") {
      res.statusCode = notifyStatus;
      return res.end(JSON.stringify(notifyStatus === 200 ? { sent: 1, skipped: [] } : { error: "kein-konnektor" }));
    }
    if (req.url === "/api/internal/company") return res.end(JSON.stringify({ name: "Beispiel IT" }));
    res.statusCode = 404;
    return res.end("{}");
  });
});
const notifies = () => calls.filter((c) => c.path === "/api/internal/notify");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
const OFF = { available: false, reason: "nicht-erreichbar" };
const sources = { availability: async () => OFF, security: async () => OFF, deadlines: async () => ({ available: false, reason: "nicht-gefunden", items: [] }), csat: async () => null };

let server;
let app;
let base;

before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${fake.address().port}`;
  app = createApp({ reportSources: sources });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await fetch(`${base}/api/me`, { headers: ADMIN });
  const r = await fetch(`${base}/api/settings/report-monthly-auto`, { method: "PUT", headers: { ...ADMIN, "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
  assert.equal(r.status, 200);
  // Ein Kunde mit Ticket im September 2026 (Aktivität; ohne Aktivität ginge keine Mail raus).
  const db = getDb();
  const cid = db.prepare("INSERT INTO customers (name, form_enabled, created_at) VALUES ('Musterbau GmbH', 0, 0)").run().lastInsertRowid;
  db.prepare(
    `INSERT INTO tickets (number, customer_id, title, status, priority, source, created_at, updated_at, public_token)
     VALUES (1001, ?, 'Drucker', 'offen', 'normal', 'intern', ?, ?, 'tok-rr-1')`
  ).run(cid, T("2026-09-10T08:00:00Z"), T("2026-09-10T08:00:00Z"));
  db.prepare(
    `INSERT INTO tickets (number, customer_id, title, status, priority, source, created_at, updated_at, public_token)
     VALUES (1002, ?, 'VPN', 'offen', 'normal', 'intern', ?, ?, 'tok-rr-2')`
  ).run(cid, T("2026-10-10T08:00:00Z"), T("2026-10-10T08:00:00Z"));
});
after(() => { server.close(); fake.close(); });

const SEPTEMBER_RUN = T("2026-10-01T05:00:00Z"); // 07:00 Berlin, im Sendefenster, Berichtsmonat 2026-09
const OCTOBER_RUN = T("2026-11-01T06:00:00Z"); // 07:00 Berlin (Winterzeit), Berichtsmonat 2026-10

test("außerhalb des Fensters wird nichts verschickt und nichts vermerkt", async () => {
  const r = await app.runMonthlyReportSend(T("2026-10-01T09:00:00Z")); // 11:00 Berlin
  assert.deepEqual(r, { skipped: "ausserhalb-fenster" });
  assert.equal(notifies().length, 0);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM report_runs").get().n, 0);
});

test("erster Versand schreibt report_runs, ein zweiter im selben Fenster tut nichts — auch nach einem „Neustart“ (neue App)", async () => {
  const first = await app.runMonthlyReportSend(SEPTEMBER_RUN);
  assert.equal(first.sent, true);
  assert.equal(first.month, "2026-09");
  assert.equal(first.customers, 1);
  assert.equal(notifies().length, 1);
  const n = notifies()[0].body;
  assert.equal(n.event, "tickets.report_monthly");
  assert.match(n.dedupeKey, /^tickets\.report_monthly:2026-09:\d+$/);
  assert.equal(n.attachments[0].contentType, "application/pdf");
  assert.match(n.attachments[0].filename, /^Monatsbericht_Musterbau_GmbH_2026-09\.pdf$/);
  const pdf = Buffer.from(n.attachments[0].contentBase64, "base64");
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const row = getDb().prepare("SELECT * FROM report_runs WHERE month = '2026-09'").get();
  assert.equal(row.kind, RR.KIND_MONTHLY_SEND);
  assert.equal(row.sent_by, "tageslauf");
  assert.equal(JSON.parse(row.detail).customers, 1);

  assert.deepEqual(await app.runMonthlyReportSend(SEPTEMBER_RUN + 60 * 1000), { skipped: "schon-gesendet" });
  // Neustart im Fenster: ein frischer Prozess kennt den Speicherstand der alten nicht — die Tabelle schon.
  const restarted = createApp({ reportSources: sources });
  assert.deepEqual(await restarted.runMonthlyReportSend(SEPTEMBER_RUN + 50 * 60 * 1000), { skipped: "schon-gesendet" }); // 07:50 Berlin, noch im Fenster
  assert.equal(notifies().length, 1, "es ging nur eine Mail raus");
});

test("scheitert die Zustellung, wird der Monat nicht vermerkt — der nächste Takt im Fenster versucht es erneut, dann genau einmal", async () => {
  const before = notifies().length;
  notifyStatus = 503;
  const failed = await app.runMonthlyReportSend(OCTOBER_RUN);
  assert.equal(failed.sent, false);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM report_runs WHERE month = '2026-10'").get().n, 0);
  notifyStatus = 200;
  const retry = await app.runMonthlyReportSend(OCTOBER_RUN + 10 * 60 * 1000);
  assert.equal(retry.sent, true);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM report_runs WHERE month = '2026-10'").get().n, 1);
  assert.deepEqual(await app.runMonthlyReportSend(OCTOBER_RUN + 20 * 60 * 1000), { skipped: "schon-gesendet" });
  assert.equal(notifies().length - before, 2, "ein Fehlversuch und ein Erfolg, danach nichts mehr");
});

test("gleichzeitige Aufrufe verschicken nicht doppelt (ein Lauf zur Zeit)", async () => {
  getDb().prepare("DELETE FROM report_runs WHERE month = '2026-10'").run();
  const before = notifies().length;
  const [a, b] = await Promise.all([app.runMonthlyReportSend(OCTOBER_RUN), app.runMonthlyReportSend(OCTOBER_RUN)]);
  const outcomes = [a, b].map((x) => (x.sent ? "gesendet" : x.skipped));
  assert.deepEqual(outcomes.sort(), ["gesendet", "laeuft"]);
  assert.equal(notifies().length - before, 1);
});

test("Schalter aus oder kein Geheimnis: wie bisher übersprungen", async () => {
  await fetch(`${base}/api/settings/report-monthly-auto`, { method: "PUT", headers: { ...ADMIN, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
  assert.deepEqual(await app.runMonthlyReportSend(T("2026-12-01T05:00:00Z")), { skipped: "aus" });
  await fetch(`${base}/api/settings/report-monthly-auto`, { method: "PUT", headers: { ...ADMIN, "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
  const secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  assert.deepEqual(await app.runMonthlyReportSend(T("2026-12-01T05:00:00Z")), { skipped: "kein-secret" });
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
});
