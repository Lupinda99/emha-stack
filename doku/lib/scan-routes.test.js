// GET /api/scan/:token (lib/scan-routes.js) ohne Datenbank: Muster, 404 ohne Unterschied, Rechte
// (RMM-Angaben nur mit rmm.view), „nie Inhalte“. Die Abfragen gegen echte Zeilen prüft
// scan-seite-db.test.js. Läuft ohne node_modules (kein express nötig: die Route wird mit einer
// kleinen Attrappe der App registriert).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const scanRoutes = require("./scan-routes");

const TOKEN = "AbCdEfGhIjKlMnOpQrSt-_";
const GENERAL_ROW = {
  id: 12, name: "PC-12", kind: "Client", os: "Windows 11", ip: "10.0.0.12", location: "Büro", has_password: true,
  customer_id: 7, customer_name: "Musterbau GmbH", customer_central_id: "central-7",
};

// Pool-Attrappe: Antwort nach Stichwort im SQL, Aufrufe werden mitgeschrieben.
function fakePool(handlers = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of Object.entries(handlers)) {
        if (new RegExp(pattern).test(sql)) return { rows: typeof rows === "function" ? rows(params) : rows };
      }
      return { rows: [] };
    },
  };
}
const FOUND = {
  "gd\\.scan_token = \\$1": [GENERAL_ROW],
  "FROM rmm_agents WHERE general_device_id": [{ id: 5, hostname: "PC-12", status: "active", service_mode: true, last_heartbeat_at: "2026-10-01T10:00:00Z", last_seen_at: "2026-10-01T10:00:00Z", approval_pending_at: null, agent_version: "2.7.3" }],
  "FROM rmm_alerts": [{ id: 1, title: "Platte voll", severity: "warning", status: "open", opened_at: "2026-10-01T09:00:00Z", total: 3 }],
  "FROM rmm_device_secrets": [{ n: 2 }],
  "FROM audit_log": [
    { action: "updated", detail: "IP geändert", actor: "tech", created_at: "2026-10-01T08:00:00Z" },
  ],
};

function fakeApp() {
  const routes = [];
  return { routes, get(p, ...handlers) { routes.push({ method: "GET", path: p, handlers }); } };
}
function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.set = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
async function call(app, token, { rmm = true } = {}) {
  const route = app.routes[0];
  const handler = route.handlers[route.handlers.length - 1];
  const res = fakeRes();
  await handler({ params: { token }, path: `/api/scan/${token}`, method: "GET" }, res);
  return res;
}
const hasPerm = (allowed) => (req, name) => allowed.includes(name);
function register(pool, allowed = ["rmm.view"]) {
  const app = fakeApp();
  scanRoutes.register(app, { pool, hasPermission: hasPerm(allowed), rateLimit: { perUser: () => (req, res, next) => next() }, currentUser: () => "tester" });
  return app;
}

test("register: GET /api/scan/:token, mit Mengenbremse je Nutzer vor dem Handler", () => {
  const app = fakeApp();
  let limited = null;
  scanRoutes.register(app, { pool: fakePool(), hasPermission: hasPerm([]), rateLimit: { perUser: (n, name) => { limited = { n, name }; return (req, res, next) => next(); } }, currentUser: () => "x" });
  assert.equal(app.routes.length, 1);
  assert.equal(app.routes[0].path, "/api/scan/:token");
  assert.equal(app.routes[0].handlers.length, 2, "Bremse + Handler");
  assert.equal(limited.name, "scan");
  assert.ok(limited.n >= 30 && limited.n <= 120);
});

test("ungültiger Token: 404 ohne jede Abfrage", async () => {
  for (const bad of ["", "abc", "A".repeat(21), "A".repeat(23), `${"A".repeat(21)}+`, "../../etc/passwd", `${"A".repeat(21)}'`]) {
    const pool = fakePool(FOUND);
    const res = await call(register(pool), bad);
    assert.equal(res.statusCode, 404, bad);
    assert.deepEqual(res.body, { error: "Nicht gefunden" });
    assert.equal(pool.calls.length, 0, `${bad}: keine Abfrage vor der Prüfung`);
  }
});

test("unbekannter Token: 404 mit derselben Antwort wie ein ungültiger (nichts verrät, ob es ihn gibt)", async () => {
  const res = await call(register(fakePool()), TOKEN);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: "Nicht gefunden" });
});

test("Treffer: Gerät, Kunde, Standort, RMM, Zahl der Zugangsdaten, fünf Aktivitäten — nie im Zwischenspeicher", async () => {
  const pool = fakePool(FOUND);
  const res = await call(register(pool), TOKEN);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["cache-control"], /no-store/);
  const b = res.body;
  assert.deepEqual(b.device, { key: "g12", source: "general", id: 12, name: "PC-12", kind: "Client", os: "Windows 11", ip: "10.0.0.12" });
  assert.deepEqual(b.customer, { id: 7, name: "Musterbau GmbH", centralId: "central-7" });
  assert.equal(b.location, "Büro");
  assert.equal(b.rmm.agent.hostname, "PC-12");
  assert.deepEqual(b.rmm.alerts, { total: 3, items: [{ id: 1, title: "Platte voll", severity: "warning", status: "open", opened_at: "2026-10-01T09:00:00Z" }] });
  assert.deepEqual(b.credentials, { count: 3 }, "Gerätepasswort (1) + zwei Schlüssel, nur als Zahl");
  assert.equal(b.activity.length, 1);
  assert.equal(b.activity[0].label, "Geändert", "deutsche Überschrift aus derselben Quelle wie der Feed der Geräteseite");
  const audit = pool.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.match(audit.sql, /LIMIT 5\b/, "genau die letzten fünf");
});

test("ohne rmm.view: kein Zugriff auf Agent, Alarme und Schlüssel — und keine einzige RMM-Abfrage", async () => {
  const pool = fakePool(FOUND);
  const res = await call(register(pool, []), TOKEN);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.rmm, null);
  assert.deepEqual(res.body.credentials, { count: 1 }, "nur das Gerätepasswort");
  for (const c of pool.calls) assert.doesNotMatch(c.sql, /rmm_agents|rmm_alerts|rmm_device_secrets/, "RMM-Tabelle ohne Recht gelesen");
});

test("Verlauf nach Recht (Nachbesserung Welle H): mit rmm.view auch die Befehle am Gerät, ohne nur die Änderungen an den Feldern", async () => {
  const withRmm = fakePool(FOUND);
  await call(register(withRmm, ["rmm.view"]), TOKEN);
  const a = withRmm.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.match(a.sql, /device_id\s*=\s*\$3/, "RMM-Zweig (Befehle, Agenten, Wartung) mit dem Recht");
  assert.equal(a.params.length, 3);
  assert.match(a.sql, /LIMIT 5\b/);
  const without = fakePool(FOUND);
  const res = await call(register(without, []), TOKEN);
  const b = without.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.doesNotMatch(b.sql, /device_id/, "ohne Recht kein device_id-Zweig – Befehle werden nicht erst geladen");
  assert.equal(b.params.length, 2);
  assert.match(b.sql, /LIMIT 5\b/);
  assert.equal(res.body.activity.length, 1, "die Änderungen am Gerät bleiben");
});

test("Schrankgerät: Token aus devices, r<id>, Schrank als Zusatz, nie ein RMM-Agent", async () => {
  const pool = fakePool({
    "FROM devices d JOIN racks r": [{ id: 4, name: "SW-1", kind: "switch", rack_name: "Schrank 1", location: "Serverraum", customer_id: 7, customer_name: "Musterbau GmbH", customer_central_id: "central-7" }],
    "FROM audit_log": [],
  });
  const res = await call(register(pool), TOKEN);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.device.key, "r4");
  assert.equal(res.body.device.source, "rack");
  assert.equal(res.body.rack, "Schrank 1");
  assert.equal(res.body.location, "Serverraum");
  assert.deepEqual(res.body.rmm, { agent: null, alerts: { total: 0, items: [] } });
  assert.deepEqual(res.body.credentials, { count: 0 });
  for (const c of pool.calls) assert.doesNotMatch(c.sql, /rmm_agents|rmm_alerts|rmm_device_secrets/);
});

test("zusammengeführtes Gerät: der Token des entfernten Geräts löst über device_scan_aliases auf", async () => {
  const pool = fakePool({
    "WHERE gd\\.id = \\(SELECT new_id FROM device_scan_aliases": [GENERAL_ROW],
    "FROM audit_log": [],
  });
  const res = await call(register(pool, []), TOKEN);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.device.key, "g12");
  // Reihenfolge: erst die echte Zeile, dann das Schrankgerät, zuletzt die Weiterleitung.
  const order = pool.calls.map((c) => (/gd\.scan_token/.test(c.sql) ? "general" : /d\.scan_token/.test(c.sql) ? "rack" : /device_scan_aliases/.test(c.sql) ? "alias" : "other"));
  assert.deepEqual(order.filter((o) => o !== "other"), ["general", "rack", "alias"]);
});

test("Kunde im Papierkorb ist ausgeschlossen: Doku-Geräte (auch über die Weiterleitung) und Schrankgeräte", () => {
  const src = fs.readFileSync(path.join(__dirname, "scan-routes.js"), "utf8");
  assert.ok((src.match(/c\.deleted_at IS NULL/g) || []).length >= 2, "Auflösung ohne Papierkorbprüfung");
});

test("nie Inhalte: kein SELECT *, kein Benutzername, Passwort nur als Wahrheitswert, Schlüssel nur gezählt", () => {
  const src = fs.readFileSync(path.join(__dirname, "scan-routes.js"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\bgd\.\*|\bSELECT\s+\*/);
  assert.doesNotMatch(src, /\busername\b|secret_enc|\bbenutzer\b/);
  const pw = [...src.matchAll(/passwort[^\n]*/g)].map((m) => m[0]);
  assert.ok(pw.length >= 1);
  for (const line of pw) assert.match(line, /passwort <> ''/, `Passwort nur als „vorhanden“: ${line}`);
  assert.match(src, /SELECT count\(\*\)::int AS n FROM rmm_device_secrets/, "Schlüssel nur zählen");
});

test("loadScan reicht Datenbankfehler weiter (der Fehlerbehandler der App antwortet mit 500, nie mit Details)", async () => {
  const pool = { async query() { throw new Error("kaputt"); } };
  await assert.rejects(() => scanRoutes.loadScan(pool, TOKEN, { rmm: true }), /kaputt/);
});
