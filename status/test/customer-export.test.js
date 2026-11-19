// GET /api/internal/export?customer=<central> (Paket P13 on-offboarding): Monitore eines Kunden
// und ihr Verlauf der letzten 90 Tage als JSON + CSV. Zwei Kunden: nichts vom anderen; kein
// Heartbeat-Token, keine Monitor-Konfiguration, kein Statusseiten-Token im Umschlag.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-export-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const KIT = require("@emha/stack-core/customer-export-kit");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const DAY = 24 * 3600 * 1000;
let server;
let base;

before(async () => {
  const app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const now = Date.now();
  const cust = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)");
  const ca = cust.run("Monitor A GmbH", now, A).lastInsertRowid;
  const cb = cust.run("Monitor B AG", now, B).lastInsertRowid;
  const mon = db.prepare("INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 60, ?, ?)");
  const ma = mon.run("http", "Website A", ca, "https://a.example.test", JSON.stringify({ headers: { Authorization: "Basic geheim" } }), now, now).lastInsertRowid;
  const mh = mon.run("heartbeat", "Backup A", ca, null, JSON.stringify({ heartbeatToken: "f".repeat(48) }), now, now).lastInsertRowid;
  const mb = mon.run("http", "Website B", cb, "https://b.example.test", "{}", now, now).lastInsertRowid;
  const hour = db.prepare("INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count, avg_latency_ms) VALUES (?, ?, ?, ?, ?)");
  hour.run(ma, now - 2 * DAY, 60, 60, 120);
  hour.run(ma, now - 120 * DAY, 1, 60, 999); // älter als 90 Tage
  hour.run(mh, now - DAY, 1, 1, null);
  hour.run(mb, now - DAY, 0, 60, 5);
  db.prepare("INSERT INTO incidents (monitor_id, started_at, resolved_at, cause) VALUES (?, ?, ?, ?)").run(ma, now - 3 * DAY, now - 3 * DAY + 600000, "Zeitüberschreitung");
  db.prepare("INSERT INTO incidents (monitor_id, started_at, cause) VALUES (?, ?, ?)").run(mb, now - DAY, "Störung B");
  db.prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, ?, ?, ?)").run(ca, "statusseiten-token-a-1234567890", "Status A", now);
});
after(() => server && server.close());

async function get(p, { secret = "cust-secret", caller = "customers" } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "cust-secret" ? require("@emha/stack-core/service-auth-testkit").headers(caller, "status") : v ? { "X-Internal-Auth": v } : {});
  const headers = {};
  Object.assign(headers, authOf(secret));
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("Export A: Monitore + 90-Tage-Verlauf, nichts von B, keine Geheimnisse", async () => {
  const r = await get(`/api/internal/export?customer=${A}`);
  assert.equal(r.status, 200);
  const parsed = KIT.parseEnvelope(r.data, { app: "status", customer: A });
  assert.equal(parsed.error, undefined);
  const files = new Map(parsed.value.files.map((f) => [f.path, f.buffer.toString("utf8")]));
  for (const p of ["monitore.json", "monitore.csv", "verlauf.json", "verlauf-stuendlich.csv", "stoerungen.csv"]) assert.ok(files.has(p), `${p} fehlt`);
  const monitors = JSON.parse(files.get("monitore.json"));
  assert.deepEqual(monitors.map((m) => m.name).sort(), ["Backup A", "Website A"]);
  const history = JSON.parse(files.get("verlauf.json"));
  assert.equal(history.tage, 90);
  const hours = history.monitore.find((m) => m.name === "Website A").stunden;
  assert.equal(hours.length, 1, "nur die letzten 90 Tage");
  assert.equal(history.stoerungen.length, 1);
  const all = [...files.values()].join("\n");
  assert.ok(!all.includes("Website B") && !all.includes("Störung B"));
  assert.ok(!all.includes("Basic geheim"), "Monitor-Konfiguration im Export");
  assert.ok(!all.includes("f".repeat(48)), "Heartbeat-Token im Export");
  assert.ok(!all.includes("statusseiten-token-a"), "Statusseiten-Token im Export");
});

test("unbekannter Kunde → found=false; Schutz", async () => {
  const r = await get("/api/internal/export?customer=cccccccc-3333-4333-8333-cccccccccccc");
  assert.equal(r.status, 200);
  assert.equal(r.data.found, false);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { secret: "app-secret" })).status, 404);
  assert.equal((await get(`/api/internal/export?customer=${A}`, { caller: "lookup" })).status, 404, "fremder Absender: wie ein unbekannter Pfad");
});

// Q1 (Review Welle C, niedrig): das Ziel eines Monitors (Adresse mit Anmeldedaten oder Token im Pfad/Parameter)
// und die Freitexte der Störungen laufen durch den Scrubber des Export-Vertrags, wie in tickets und runbooks.
test("Export A: Zugangsdaten im Ziel, in der Störungsursache und in Meldungen werden durch [entfernt] ersetzt, Hostnamen bleiben", async () => {
  const db = getDb();
  const now = Date.now();
  const ca = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(A).id;
  const target = "https://watch:Geheim-4711@portal-a.example.test/health?token=abcDEF123456";
  const mid = db.prepare("INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, created_at, updated_at) VALUES ('http', ?, ?, ?, '{}', 60, ?, ?)")
    .run("Portal A", ca, target, now, now).lastInsertRowid;
  db.prepare("INSERT INTO incidents (monitor_id, started_at, resolved_at, cause) VALUES (?, ?, ?, ?)")
    .run(mid, now - DAY, now - DAY + 60000, "Anmeldung abgelehnt, Passwort: Tr0ub4dor&3 war abgelaufen");
  const mi = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, 'resolved', ?, ?)")
    .run(ca, "Portal gestört (Passwort: Sommer2026!)", now - DAY, now - DAY).lastInsertRowid;
  db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, 'resolved', ?, ?)")
    .run(mi, "Zugang wieder frei, neues Passwort: Wi5ter!2027 per Telefon", now - DAY);

  const r = await get(`/api/internal/export?customer=${A}`);
  assert.equal(r.status, 200);
  const parsed = KIT.parseEnvelope(r.data, { app: "status", customer: A });
  assert.equal(parsed.error, undefined);
  const files = new Map(parsed.value.files.map((f) => [f.path, f.buffer.toString("utf8")]));
  const all = [...files.values()].join("\n");
  for (const secret of ["Geheim-4711", "abcDEF123456", "Tr0ub4dor", "Sommer2026", "Wi5ter!2027"]) {
    assert.ok(!all.includes(secret), `Zugangsdaten im Export: ${secret}`);
  }
  // Hostname und Pfad der Adresse bleiben lesbar, das Ziel steht als [entfernt] da
  const monitors = JSON.parse(files.get("monitore.json"));
  const portal = monitors.find((m) => m.name === "Portal A");
  assert.match(portal.ziel, /^https:\/\/\[entfernt\]@portal-a\.example\.test\/health\?token=\[entfernt\]$/);
  assert.match(files.get("monitore.csv"), /portal-a\.example\.test/);
  const history = JSON.parse(files.get("verlauf.json"));
  assert.ok(history.stoerungen.some((s) => /\[entfernt\]/.test(s.ursache) && /Anmeldung abgelehnt/.test(s.ursache)));
  const meldung = history.stoerungsmeldungen.find((m) => /Portal gestört/.test(m.titel));
  assert.match(meldung.titel, /\[entfernt\]/);
  assert.match(meldung.verlauf[0].text, /Zugang wieder frei/);
  assert.match(meldung.verlauf[0].text, /\[entfernt\]/);
  // Ein Hinweis nennt, dass etwas ersetzt wurde (ohne die Werte)
  assert.ok(parsed.value.notes.some((n) => /durch „\[entfernt\]“ ersetzt/.test(n)), JSON.stringify(parsed.value.notes));
  // Normale Texte bleiben unverändert
  assert.ok(monitors.some((m) => m.name === "Website A" && m.ziel === "https://a.example.test"));
});
