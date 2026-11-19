// RMM-Automationen (Auftrag 2026-09-29): Regeln gegen den Gerätezustand aus doku — Auswertung
// (lib/rmm-rules.js), Validierung, und der Minutenlauf über HTTP mit gestellter doku-Antwort:
// Ticket mit Priorität/Gruppe, keine Doppelten, automatisch lösen, Wartung/Herunterfahren, doku weg.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-rmm-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "doku");
delete process.env.TICKETS_SMTP_HOST;

const RMM = require("../lib/rmm-rules");
const V = require("../lib/validate");
const { getDb } = require("../lib/db");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const NOW = Date.parse("2026-09-29T10:00:00Z");

let app;
let server;
let base;
let db;
let customerId;
let teamId;
// Was doku gerade meldet — die Tests stellen es je Schritt um.
let dokuDevices = [];
let dokuDown = false;
const dokuCalls = [];

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

const device = (over = {}) => ({
  deviceId: 7, key: "g7", name: "SRV-01", kind: "Server", role: "windows-server", server: true,
  customerCentralId: "cent-rmm", customerName: "Muster", lastSeenAt: "2026-09-29T09:30:00Z", offlineMinutes: 30,
  inMaintenance: false, shutdownAt: null, enrolledAt: "2026-01-01T00:00:00Z", memPercent: 40,
  disks: [{ drive: "C:", freeGb: 50, totalGb: 100, freePercent: 50 }], failedChecks: [], openAlerts: [], ...over,
});

before(async () => {
  app = createApp({
    dokuRmmFetch: async (url, opts) => {
      dokuCalls.push({ url, auth: opts.headers["X-Service-Token"] });
      if (dokuDown) throw new Error("ECONNREFUSED");
      return { ok: true, status: 200, json: async () => ({ devices: dokuDevices }) };
    },
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "RMM Kunde" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cent-rmm", customerId);
  teamId = db.prepare("SELECT id FROM teams ORDER BY id LIMIT 1").get().id;
});
after(() => server.close());

// --- Auswertung ---------------------------------------------------------------------------------

const rule = (trigger, conditions = {}, actions = {}) => ({ id: 1, name: "R", trigger, conditions: { device: "alle", skipMaintenance: true, ...conditions }, actions, createdAt: 0 });

test("offline: Schwelle, nur Server, manuell heruntergefahren und Wartung unterdrücken", () => {
  const r = rule("rmm_offline", { device: "server", minutes: 20, skipShutdown: true });
  assert.equal(RMM.evaluate(r, device({ offlineMinutes: 19 })).state, "clear");
  assert.equal(RMM.evaluate(r, device()).state, "hit");
  assert.equal(RMM.evaluate(r, device({ server: false })).state, "skip");
  assert.equal(RMM.evaluate(r, device({ shutdownAt: "2026-09-29T09:29:00Z" })).state, "suppressed");
  // Herunterfahren lange VOR dem letzten Kontakt: das Gerät lief danach wieder — echter Ausfall.
  assert.equal(RMM.evaluate(r, device({ shutdownAt: "2026-09-28T09:00:00Z" })).state, "hit");
  assert.equal(RMM.evaluate(r, device({ inMaintenance: true })).state, "suppressed");
  assert.equal(RMM.evaluate({ ...r, conditions: { ...r.conditions, skipShutdown: false } }, device({ shutdownAt: "2026-09-29T09:29:00Z" })).state, "hit");
});

test("Festplatte, Speicher, Monitor, Alarm und neues Gerät", () => {
  assert.equal(RMM.evaluate(rule("rmm_disk", { freePercent: 10 }), device({ disks: [{ drive: "C:", freeGb: 5, totalGb: 100, freePercent: 5 }] })).state, "hit");
  assert.equal(RMM.evaluate(rule("rmm_disk", { freePercent: 10, drive: "D:" }), device({ disks: [{ drive: "C:", freeGb: 5, totalGb: 100, freePercent: 5 }] })).state, "clear");
  assert.equal(RMM.evaluate(rule("rmm_memory", { memPercent: 90 }), device({ memPercent: 95 })).state, "hit");
  assert.equal(RMM.evaluate(rule("rmm_check", { checkType: "service_running" }), device({ failedChecks: [{ name: "Spooler", type: "service_running", severity: "error" }] })).state, "hit");
  assert.equal(RMM.evaluate(rule("rmm_check", { checkType: "ping_host" }), device({ failedChecks: [{ name: "Spooler", type: "service_running", severity: "error" }] })).state, "clear");
  assert.equal(RMM.evaluate(rule("rmm_alert", { minSeverity: "critical" }), device({ openAlerts: [{ severity: "error", title: "x" }] })).state, "clear");
  assert.equal(RMM.evaluate(rule("rmm_alert", { minSeverity: "error" }), device({ openAlerts: [{ severity: "critical", title: "x" }] })).state, "hit");
  const nd = { ...rule("rmm_new_device"), createdAt: NOW - 3600000 };
  assert.equal(RMM.evaluate(nd, device({ enrolledAt: new Date(NOW - 600000).toISOString() }), { now: NOW }).state, "hit");
  assert.equal(RMM.evaluate(nd, device({ enrolledAt: new Date(NOW - 7200000).toISOString() }), { now: NOW }).state, "clear");
});

test("Validierung: Minuten Pflicht, Schwellen in Grenzen, neues Gerät ohne Auto-Lösen", () => {
  assert.match(V.validateAutomation({ name: "x", trigger: "rmm_offline", conditions: {} }).error, /Minuten/);
  assert.match(V.validateAutomation({ name: "x", trigger: "rmm_disk", conditions: { freePercent: 120 } }).error, /Festplatte/);
  assert.match(V.validateAutomation({ name: "x", trigger: "rmm_offline", conditions: { minutes: 20, device: "drucker" } }).error, /Gerätetyp/);
  const ok = V.validateAutomation({ name: "Server offline", trigger: "rmm_offline", conditions: { minutes: 20, device: "server" }, actions: { priority: "kritisch" } });
  assert.deepEqual(ok.value.conditions, { device: "server", skipMaintenance: true, minutes: 20, skipShutdown: true });
  assert.deepEqual(ok.value.actions, { createTicket: true, priority: "kritisch", autoClose: true });
  assert.equal(V.validateAutomation({ name: "Neu", trigger: "rmm_new_device", actions: { autoClose: true } }).value.actions.autoClose, false);
});

// --- Minutenlauf über HTTP ----------------------------------------------------------------------

test("Server 20 min offline → ein Ticket kritisch mit Gruppe, keine Doppelten, automatisch gelöst", async () => {
  const created = await call("POST", "/api/automations", { body: { name: "Server offline", trigger: "rmm_offline", conditions: { minutes: 20, device: "server" }, actions: { priority: "kritisch", teamId } } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const ruleId = created.data.id;

  dokuDevices = [device(), device({ deviceId: 8, key: "g8", name: "PC-01", server: false, role: "windows-workstation", kind: "PC" })];
  let run = await app.runMinuteJob(NOW);
  assert.match(String(dokuCalls.at(-1).auth), /^v1\./);
  assert.match(dokuCalls.at(-1).url, /\/api\/internal\/rmm\/devices$/);
  assert.equal(run.rmmAutomations.length, 1);
  const ticketId = run.rmmAutomations[0].ticketId;
  const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
  assert.equal(t.priority, "kritisch");
  assert.equal(t.team_id, teamId);
  assert.equal(t.customer_id, customerId);
  assert.equal(t.source, "monitoring");
  assert.match(t.title, /SRV-01/);
  assert.equal(JSON.parse(t.device_ref_json).key, "g7");

  // Nächste Minute, noch offline: kein zweites Ticket.
  run = await app.runMinuteJob(NOW + 60000);
  assert.equal(run.rmmAutomations.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title LIKE '%SRV-01%'").get().n, 1);

  // doku nicht erreichbar: nichts lösen, obwohl kein Gerät gemeldet wird.
  dokuDown = true;
  run = await app.runMinuteJob(NOW + 120000);
  assert.deepEqual(run.rmmAutomations, []);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "neu");
  const status = await call("GET", "/api/automations/rmm-status");
  assert.equal(status.data.lastRun.available, false);
  dokuDown = false;

  // Wieder da → Ticket gelöst, Notiz, Gedächtnis weg.
  dokuDevices = [device({ offlineMinutes: 0, lastSeenAt: "2026-09-29T10:03:00Z" })];
  run = await app.runMinuteJob(NOW + 180000);
  assert.equal(run.rmmAutomations[0].action, "resolved");
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "geloest");
  assert.ok(db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ?").all(ticketId).some((c) => /Wieder in Ordnung/.test(c.body)));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automation_rmm_state WHERE automation_id = ?").get(ruleId).n, 0);

  // Erneuter Ausfall → neues Ticket.
  dokuDevices = [device({ offlineMinutes: 45 })];
  run = await app.runMinuteJob(NOW + 240000);
  assert.equal(run.rmmAutomations.length, 1);
  assert.notEqual(run.rmmAutomations[0].ticketId, ticketId);
  await call("DELETE", `/api/automations/${ruleId}`);
});

test("Wartungsmodus: kein Ticket, und ein offenes wird nicht gelöst", async () => {
  const ruleId = (await call("POST", "/api/automations", { body: { name: "Platte knapp", trigger: "rmm_disk", conditions: { freePercent: 10 }, actions: { priority: "hoch" } } })).data.id;
  dokuDevices = [device({ offlineMinutes: 0, inMaintenance: true, disks: [{ drive: "C:", freeGb: 2, totalGb: 100, freePercent: 2 }] })];
  let run = await app.runMinuteJob(NOW);
  assert.equal(run.rmmAutomations.length, 0);
  dokuDevices = [device({ offlineMinutes: 0, disks: [{ drive: "C:", freeGb: 2, totalGb: 100, freePercent: 2 }] })];
  run = await app.runMinuteJob(NOW + 60000);
  assert.equal(run.rmmAutomations.length, 1);
  const ticketId = run.rmmAutomations[0].ticketId;
  dokuDevices = [device({ offlineMinutes: 0, inMaintenance: true, disks: [{ drive: "C:", freeGb: 2, totalGb: 100, freePercent: 2 }] })];
  run = await app.runMinuteJob(NOW + 120000);
  assert.equal(run.rmmAutomations.length, 0);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "neu");
  await call("DELETE", `/api/automations/${ruleId}`);
});

test("API: unbekannte Gruppe abgelehnt, Liste zeigt die Wirkung als Satz", async () => {
  const bad = await call("POST", "/api/automations", { body: { name: "x", trigger: "rmm_offline", conditions: { minutes: 20 }, actions: { teamId: 99999 } } });
  assert.equal(bad.status, 400);
  const id = (await call("POST", "/api/automations", { body: { name: "Server offline", trigger: "rmm_offline", conditions: { minutes: 20, device: "server" }, actions: { priority: "kritisch" } } })).data.id;
  const list = await call("GET", "/api/automations");
  const r = list.data.automations.find((a) => a.id === id);
  assert.match(r.summary, /Server: länger als 20 min nicht erreichbar \(nicht nach Herunterfahren über das RMM, nicht im Wartungsmodus\) → Ticket „kritisch“/);
  await call("DELETE", `/api/automations/${id}`);
});
