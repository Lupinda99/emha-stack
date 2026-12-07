// GET /api/rmm/fleet-summary ohne Datenbank: Rechte, Prüfung des Kunden (400/404) und die Form der Antwort.
// Die Auswertung selbst prüft rmm-health.test.js.
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test":
// die Serverfälle überspringen sich dort und laufen im stack-doku-Schritt (scripts/ci.sh).
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const NOW = Date.now();
const seen = new Date(NOW - 60000).toISOString();
const calls = [];
const FLEET_ROW = {
  os: "Windows 11", kind: "", location: "", agent_version: "2.7.3", agent_status: "active", heartbeat_state: null, approval_pending_at: null, seen,
  cpu_percent: 5, mem_percent: 10, disks: [], defender_ok: true, firewall_ok: true, pending_reboot: false, open_alerts: 0, worst_severity: null, patches_open: 0, in_maintenance: false,
};
// Antworten nach Stichwort im SQL; alles andere leer. Das Lagebild steht zuerst: seine Unterabfragen
// nennen rmm_alerts und rmm_device_patches ebenfalls.
function pool() {
  return {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/AS customers,/.test(sql)) return { rows: [{ customers: 2, devices: 14, alerts: 8 }] };
      if (/FROM rmm_agents a\s+JOIN general_devices gd ON gd\.id = a\.general_device_id\s+JOIN customers c/.test(sql)) {
        return { rows: [
          { ...FLEET_ROW, id: 1, name: "PC-1", customer_id: 1, customer_name: "Alpha", agent_id: 11 },
          { ...FLEET_ROW, id: 2, name: "PC-2", customer_id: 1, customer_name: "Alpha", agent_id: 12, patches_open: 3 },
          { ...FLEET_ROW, id: 3, name: "SRV-1", customer_id: 2, customer_name: "Beta", agent_id: 13, kind: "Server", seen: new Date(NOW - 7200000).toISOString() },
        ] };
      }
      if (/GROUP BY a\.customer_id, c\.name/.test(sql)) {
        return { rows: [
          { customer_id: 1, name: "Alpha", total: 3, online: 2, service: 3, unlinked: 1, pending: 0, quarantined: 0 },
          { customer_id: 2, name: "Beta", total: 1, online: 1, service: 1, unlinked: 0, pending: 1, quarantined: 1 },
        ] };
      }
      if (/FROM rmm_alerts/.test(sql)) return { rows: [{ customer_id: 1, severity: "critical", n: 2 }, { customer_id: 1, severity: "error", n: 1 }, { customer_id: 2, severity: "warning", n: 4 }] };
      if (/FROM general_devices WHERE/.test(sql)) return { rows: [{ customer_id: 1, n: 8 }, { customer_id: 2, n: 2 }] };
      if (/FROM rmm_inventory_uploads/.test(sql)) return { rows: [{ customer_id: 2, n: 1 }] };
      if (/p\.status = 'failed'/.test(sql)) return { rows: [{ agent_id: 12, n: 1 }] };
      if (/FROM rmm_device_patches p/.test(sql)) return { rows: [{ customer_id: 1, n: 6 }] };
      if (/SELECT 1 FROM customers WHERE id = \$1/.test(sql)) return { rows: params[0] === 9 ? [{ ok: 1 }] : [] };
      return { rows: [] };
    },
  };
}

let server, base;
const health = require("./rmm-health");

before(async () => {
  if (!express) return;
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  const requirePermission = (req, res, name) => {
    if (String(req.get("x-perms") ?? "rmm.view").split(",").includes(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  // Die Überwachungen (backup-routes usw.) laden ihre Abhängigkeiten erst beim ersten Aufruf; hier antwortet der Pool leer.
  require("./rmm-health-routes").register(app, { pool: pool(), requirePermission });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });
beforeEach(() => { health.resetHealthCache(); calls.length = 0; });

async function get(path, headers = {}) {
  const r = await fetch(base + path, { headers });
  return { status: r.status, body: await r.json(), cache: r.headers.get("cache-control") };
}

test("ohne rmm.view: 403, ohne Abfrage", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/fleet-summary", { "x-perms": "doku.write" });
  assert.equal(r.status, 403);
  assert.equal(calls.length, 0);
});

test("ungültiger Kunde: 400 mit deutscher Meldung, ohne Abfrage", { skip: SKIP }, async () => {
  for (const c of ["abc", "0", "-1", "1;2", "12345678901"]) {
    const r = await get(`/api/rmm/fleet-summary?customer=${encodeURIComponent(c)}`);
    assert.equal(r.status, 400, c);
    assert.match(r.body.error, /Kunde/);
  }
  assert.equal(calls.length, 0);
});

test("unbekannter oder gelöschter Kunde: 404", { skip: SKIP }, async () => {
  assert.equal((await get("/api/rmm/fleet-summary?customer=77")).status, 404);
});

test("alle Kunden: Eimer, Werte, Kundenliste, no-store", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/fleet-summary");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  const b = r.body;
  assert.equal(b.customerId, null);
  assert.deepEqual(b.buckets, { ok: 1, warning: 1, critical: 0, offline: 1 });
  assert.equal(b.agents.total, 4);
  assert.equal(b.alerts.critical, 3);
  assert.equal(b.values["server-offline"], 1);
  assert.equal(b.values.updates, 6);
  assert.equal(b.values["wu-fehler"], 1);
  assert.equal(b.values.freigabe, 1);
  assert.equal(b.values.inventar, 1);
  assert.deepEqual(b.customers.map((c) => c.name), ["Alpha", "Beta"], "Warnung (Alpha) vor offline (Beta)");
  assert.equal(typeof b.generatedAt, "string");
});

test("ein Kunde: nur seine Zahlen", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/fleet-summary?customer=1");
  assert.equal(r.status, 200);
  assert.equal(r.body.customerId, 1);
  assert.equal(r.body.customers, undefined);
  assert.equal(r.body.agentDevices, 2);
  assert.equal(r.body.values.updates, 6);
  assert.equal(r.body.values["server-offline"], 0);
  assert.equal(r.body.devices, 8);
});

test("Kunde ohne Agent, aber vorhanden: Nullen statt 404", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/fleet-summary?customer=9");
  assert.equal(r.status, 200);
  assert.equal(r.body.agentDevices, 0);
  assert.equal(r.body.values.updates, 0);
});

test("zweiter Aufruf innerhalb von 30 s liest den Zwischenspeicher", { skip: SKIP }, async () => {
  await get("/api/rmm/fleet-summary");
  const n = calls.length;
  await get("/api/rmm/fleet-summary?customer=1");
  assert.equal(calls.length, n, "keine neue Abfrage");
});

test("tab-counts: ohne rmm.view 403, sonst drei Zahlen ohne den ganzen Aufbau", { skip: SKIP }, async () => {
  assert.equal((await get("/api/rmm/tab-counts", { "x-perms": "doku.write" })).status, 403);
  calls.length = 0;
  const r = await get("/api/rmm/tab-counts");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.deepEqual(r.body, { customers: 2, devices: 14, alerts: 8 });
  assert.equal(calls.length, 1, "eine Abfrage, kein Lagebild");
});

test("fleet-summary?frisch=1 wird angenommen (gedrosselt, gleiche Antwortform); andere Werte gelten nicht als frisch", { skip: SKIP }, async () => {
  await get("/api/rmm/fleet-summary");
  const n = calls.length;
  const again = await get("/api/rmm/fleet-summary?frisch=1");
  assert.equal(again.status, 200);
  assert.equal(calls.length, n, "keine 5 s alt: aus dem Speicher");
  const other = await get("/api/rmm/fleet-summary?frisch=ja");
  assert.equal(other.status, 200);
  assert.equal(calls.length, n);
});
