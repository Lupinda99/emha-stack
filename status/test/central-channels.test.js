// Welle 2 der Vereinfachung (2026-11-18): Alarmkanäle kommen aus Einstellungen › Kanäle. Migration 18,
// Übernahme alter Kanäle (idempotent, Adresse bleibt stehen), Versand über settings, Regeln mit
// settings-Kanal (lokale Spiegelzeile), Anlegen/Löschen hier nur noch 410.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-central-ch-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
delete process.env.STATUS_SMTP_HOST;

// Nachgebildetes settings: Liste, Übernahme (je Herkunft genau ein Kanal) und Zustellung.
const fake = { channels: [{ id: "ch-teams", name: "Teams IT", kind: "teams", kindLabel: "Microsoft Teams", hint: "flow.example.test", active: true, state: "aktiv" }], imports: new Map(), sent: [] };
let fakeServer;
before(async () => {
  fakeServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      const body = raw ? JSON.parse(raw) : {};
      if (req.method === "GET" && req.url.startsWith("/api/internal/channels")) return res.end(JSON.stringify({ channels: fake.channels }));
      if (req.method === "POST" && req.url === "/api/internal/channels/import") {
        const hit = fake.imports.get(body.key);
        if (hit) return res.end(JSON.stringify({ id: hit, created: false }));
        const id = `imp-${fake.imports.size + 1}`;
        fake.imports.set(body.key, id);
        fake.channels.push({ id, name: body.name, kind: body.kind, kindLabel: body.kind, hint: "", active: true, state: "aktiv" });
        res.statusCode = 201;
        return res.end(JSON.stringify({ id, created: true }));
      }
      const m = /^\/api\/internal\/channels\/([^/]+)\/send$/.exec(req.url);
      if (req.method === "POST" && m) {
        fake.sent.push({ id: decodeURIComponent(m[1]), body });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.url.startsWith("/api/internal/permissions")) return res.end(JSON.stringify({ source: "standard", roles: [], permissions: [] }));
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => fakeServer.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${fakeServer.address().port}`;
  require("@emha/stack-core/service-auth-testkit").on("status", "settings");
});
after(() => fakeServer && fakeServer.close());

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const central = require("../lib/central-channels");
const { sendToChannel } = require("../lib/alerts");

const adminHeaders = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh", "X-Authentik-Name": "Moritz" };
async function withApp(fn) {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}
const call = (base, method, url, body) => fetch(base + url, { method, headers: adminHeaders, body: body === undefined ? undefined : JSON.stringify(body) });

test("Migration 18: alert_channels.settings_channel_id", () => {
  const cols = getDb().prepare("PRAGMA table_info(alert_channels)").all().map((c) => c.name);
  assert.ok(cols.includes("settings_channel_id"));
});

test("Übernahme alter Kanäle: idempotent, Adresse bleibt stehen, danach Versand über settings", async () => {
  const db = getDb();
  const id = db.prepare("INSERT INTO alert_channels (name, type, config, active, created_at) VALUES ('Slack alt', 'webhook_slack', ?, 1, 0)").run(JSON.stringify({ url: "https://hooks.slack.example.test/x" })).lastInsertRowid;
  const first = await central.importLegacy(db);
  assert.equal(first.imported, 1);
  const again = await central.importLegacy(db);
  assert.equal(again.imported, 0, "nichts doppelt");
  const row = db.prepare("SELECT * FROM alert_channels WHERE id = ?").get(id);
  assert.equal(row.settings_channel_id, "imp-1");
  assert.match(row.config, /hooks\.slack/, "keine Daten verworfen");
  fake.sent.length = 0;
  await sendToChannel(row, { kind: "down", monitorName: "Website", customerName: "Musterbau", detail: "HTTP 503", ts: Date.now(), url: "https://status.example.test/#/m/1" });
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].id, "imp-1");
  assert.equal(fake.sent[0].body.severity, "critical");
  assert.match(fake.sent[0].body.title, /GESTÖRT: Musterbau — Website/);
});

test("Oberfläche: Liste aus settings, Anlegen/Löschen 410, Regel mit settings-Kanal legt Spiegelzeile an", async () => {
  await withApp(async (base) => {
    const list = await (await call(base, "GET", "/api/alert-channels")).json();
    assert.equal(list.central, true);
    assert.ok(list.channels.some((c) => c.id === "ch-teams"));
    assert.equal((await call(base, "POST", "/api/alert-channels", { name: "x", type: "email", config: { to: "a@b.test" } })).status, 410);
    assert.equal((await call(base, "DELETE", "/api/alert-channels/1")).status, 410);
    const created = await call(base, "POST", "/api/alert-rules", { channelId: "ch-teams", repeatMinutes: 30 });
    assert.equal(created.status, 201, await created.clone().text());
    const mirror = getDb().prepare("SELECT * FROM alert_channels WHERE settings_channel_id = 'ch-teams'").all();
    assert.equal(mirror.length, 1);
    assert.equal(mirror[0].type, "settings");
    assert.equal(mirror[0].config, "{}", "keine Adresse in status");
    // Zweite Regel mit demselben Kanal: keine zweite Spiegelzeile
    assert.equal((await call(base, "POST", "/api/alert-rules", { channelId: "ch-teams" })).status, 201);
    assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM alert_channels WHERE settings_channel_id = 'ch-teams'").get().n, 1);
    const rules = await (await call(base, "GET", "/api/alert-rules")).json();
    assert.ok(rules.rules.every((r) => typeof r.channelId === "string"));
    assert.equal(rules.rules[0].channelId, "ch-teams");
    assert.equal((await call(base, "POST", "/api/alert-rules", { channelId: "gibt-es-nicht" })).status, 400);
    // Test über settings
    fake.sent.length = 0;
    assert.equal((await call(base, "POST", "/api/alert-channels/ch-teams/test")).status, 200);
    assert.equal(fake.sent[0].id, "ch-teams");
  });
});
