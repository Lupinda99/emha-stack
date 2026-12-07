// Anbindung an settings (Vertrag Einstellungen 4/5): status.outage / status.recovered an tool-status
// bei jedem Zustandswechsel, und der E-Mail-Kanal mit der Reihenfolge Umgebungs-SMTP → zentraler
// Konnektor → nichts. Eine Attrappe von settings läuft auf Port 3532.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-mailnotify-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.BRAND_NAME = "Beispiel IT";
require("@emha/stack-core/service-auth-testkit").on("status", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3532";
for (const k of ["STATUS_SMTP_HOST", "STATUS_SMTP_PORT", "STATUS_SMTP_FROM", "CUSTOMERS_INTERNAL_SECRET"]) delete process.env[k];

const { getDb } = require("../lib/db");
const { evaluateMonitor } = require("../lib/scheduler");
const alerts = require("../lib/alerts");
const mailNotify = require("../lib/mail-notify");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

const calls = [];
let statusReply = { configured: true, kind: "m365", from: "service@firma.example", inbound: false };
let sendReply = { status: 200, body: { ok: true, messageId: "<x@firma.example>" } };
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    calls.push({ path: req.url, auth: req.headers["x-service-token"], body: raw ? JSON.parse(raw) : null });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/internal/mail/status") return res.end(JSON.stringify(statusReply));
    if (req.url === "/api/internal/mail/send") { res.statusCode = sendReply.status; return res.end(JSON.stringify(sendReply.body)); }
    if (req.url === "/api/internal/notify") { res.statusCode = 202; return res.end(JSON.stringify({ sent: 0, skipped: [] })); }
    res.statusCode = 404;
    res.end("{}");
  });
});

before(() => new Promise((r) => fake.listen(3532, "127.0.0.1", r)));
after(() => fake.close());
beforeEach(() => {
  calls.length = 0;
  statusReply = { configured: true, kind: "m365", from: "service@firma.example", inbound: false };
  sendReply = { status: 200, body: { ok: true, messageId: "<x@firma.example>" } };
});

const notifies = () => calls.filter((c) => c.path === "/api/internal/notify").map((c) => c.body);

function heartbeatMonitor(name) {
  const now = Date.now();
  const id = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES ('heartbeat', ?, NULL, NULL, ?, 300, 1, 1, 0, 0, ?, ?)`
    )
    .run(name, JSON.stringify({ heartbeatToken: `t-${name}`, heartbeatIntervalSec: 60, heartbeatGraceSec: 30 }), now - 30 * 86400000, now).lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id, state) VALUES (?, 'up')").run(id);
  return id;
}

test("Störung und Entwarnung: je ein notify an tool-status, ohne actor, mit Link und Dauer", async () => {
  const id = heartbeatMonitor("Nachtsicherung");
  const t0 = Date.now();
  await evaluateMonitor(db, db.prepare("SELECT * FROM monitors WHERE id = ?").get(id), t0, []);
  await mailNotify.settle();
  const down = notifies();
  assert.equal(down.length, 1);
  assert.equal(down[0].event, "status.outage");
  assert.equal(down[0].app, "status");
  assert.deepEqual(down[0].recipients, { groups: ["tool-status"] });
  assert.equal(down[0].actor, undefined);
  assert.equal(down[0].dedupeKey, `status.outage:${id}:${t0}`);
  assert.equal(down[0].subject, "Störung: Nachtsicherung");
  assert.match(down[0].text, /Zum Monitor: https:\/\/status\.example\.test\/#\/monitors\?monitor=\d+/);
  assert.match(down[0].text, /Beispiel IT$/);

  // Gleicher Zustand beim nächsten Lauf: kein zweites notify.
  calls.length = 0;
  await evaluateMonitor(db, db.prepare("SELECT * FROM monitors WHERE id = ?").get(id), t0 + 60000, []);
  await mailNotify.settle();
  assert.equal(notifies().length, 0);

  // Signal kommt → wieder erreichbar.
  const t1 = t0 + 45 * 60000;
  db.prepare("INSERT OR REPLACE INTO heartbeat_state (monitor_id, last_beat_at) VALUES (?, ?)").run(id, t1);
  calls.length = 0;
  await evaluateMonitor(db, db.prepare("SELECT * FROM monitors WHERE id = ?").get(id), t1, []);
  await mailNotify.settle();
  const up = notifies();
  assert.equal(up.length, 1);
  assert.equal(up[0].event, "status.recovered");
  assert.equal(up[0].subject, "Wieder erreichbar: Nachtsicherung");
  assert.match(up[0].text, /Dauer der Störung: 45 min/);
});

test("Wartungsfenster: kein Zustandswechsel, also keine Mail", async () => {
  const id = heartbeatMonitor("Im Fenster");
  const now = Date.now();
  const windows = [{ id: 1, monitorId: id, customerId: null, kind: "once", startTs: now - 1000, endTs: now + 3600000 }];
  await evaluateMonitor(db, db.prepare("SELECT * FROM monitors WHERE id = ?").get(id), now, windows);
  await mailNotify.settle();
  assert.equal(notifies().length, 0);
});

test("Ohne SETTINGS_INTERNAL_SECRET: kein Aufruf an settings", async () => {
  const secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("status", "settings");
  try {
    const id = heartbeatMonitor("Ohne Secret");
    await evaluateMonitor(db, db.prepare("SELECT * FROM monitors WHERE id = ?").get(id), Date.now(), []);
    await mailNotify.settle();
    assert.equal(calls.length, 0);
  } finally {
    require("@emha/stack-core/service-auth-testkit").on("status", "settings");
  }
});

test("E-Mail-Kanal: Umgebungs-SMTP → zentraler Konnektor → nicht verfügbar", async () => {
  // Zentral eingerichtet.
  await alerts.refreshCentralStatus();
  assert.equal(alerts.mailRoute(), "zentral");
  assert.equal(alerts.emailAvailable(), true);
  await alerts.sendEmail("noc@firma.example", "GESTÖRT: Web", "Text");
  const send = calls.find((c) => c.path === "/api/internal/mail/send");
  assert.deepEqual(send.body, { app: "status", to: ["noc@firma.example"], subject: "GESTÖRT: Web", text: "Text" });
  assert.match(String(send.auth), /^v1\./);

  // Fehler aus settings wird zur zeigbaren Meldung (landet im Alarmprotokoll).
  sendReply = { status: 502, body: { error: "smtp-abgelehnt" } };
  await assert.rejects(alerts.sendEmail("noc@firma.example", "x", "y"), (err) => err.expose === true && /smtp-abgelehnt/.test(err.message));

  // Konnektor verschwunden → 503 → nicht mehr verfügbar.
  sendReply = { status: 503, body: { error: "kein-konnektor" } };
  await assert.rejects(alerts.sendEmail("noc@firma.example", "x", "y"), /nicht eingerichtet/);
  assert.equal(alerts.emailAvailable(), false);

  // Umgebungs-SMTP hat Vorrang.
  process.env.STATUS_SMTP_HOST = "smtp.example";
  process.env.STATUS_SMTP_PORT = "587";
  process.env.STATUS_SMTP_FROM = "status@example";
  try {
    assert.equal(alerts.mailRoute(), "umgebung");
  } finally {
    delete process.env.STATUS_SMTP_HOST;
    delete process.env.STATUS_SMTP_PORT;
    delete process.env.STATUS_SMTP_FROM;
  }

  // Nicht eingerichtet.
  statusReply = { configured: false, kind: null, from: null, inbound: false };
  await alerts.refreshCentralStatus();
  assert.equal(alerts.mailRoute(), null);
});

test("Nachrichtentext: Dauer in Worten", () => {
  assert.equal(mailNotify.formatDuration(30 * 1000), "1 min");
  assert.equal(mailNotify.formatDuration(90 * 60000), "1 h 30 min");
  assert.equal(mailNotify.formatDuration(3 * 24 * 3600000), "3 Tage");
});

test("Kundenkreis (Spec 4.5): mit Kunde geht die zentrale Kennung mit, aber nur wenn SCOPE_ENFORCE nicht off ist", async () => {
  const prev = process.env.SCOPE_ENFORCE;
  const monitor = { id: 4711, name: "Webseite" };
  const base = { monitor, transition: "down", detail: "x", customerName: "Kunde A", customerCentralId: "0000000a-0000-4000-8000-00000000000a", now: Date.now(), since: null, baseUrl: null, brandName: null };
  try {
    process.env.SCOPE_ENFORCE = "on";
    calls.length = 0;
    await mailNotify.notifyTransition(base);
    assert.equal(notifies()[0].customerId, base.customerCentralId);
    assert.equal(notifies()[0].customerName, "Kunde A");
    process.env.SCOPE_ENFORCE = "off";
    calls.length = 0;
    await mailNotify.notifyTransition({ ...base, now: base.now + 1 });
    assert.equal(notifies()[0].customerId, undefined, "off: Versand unverändert");
  } finally {
    if (prev === undefined) delete process.env.SCOPE_ENFORCE; else process.env.SCOPE_ENFORCE = prev;
  }
});
