// Kundenkreis in status (Spec 2026-12-07 „Rechte je Kunde", Abschnitt 5): Matrix über alle Routen.
// Die App läuft mit Testdatenbank auf Port 0; settings wird über das Testkit nachgebildet (der echte
// Weg stack-perms → req.scope). Kunde A = „nur A", jeder Datensatz von B trägt eine Markierung.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "tickets"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const kit = require("@emha/stack-core/scope-testkit");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-scope-matrix-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.SCOPE_ENFORCE = "on";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const buildMap = require("../lib/scope-map");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();
const markB = kit.marker("B");
const markA = kit.marker("A");
const markG = kit.marker("G"); // Fenster „für alle“: darf jeder sehen
const now = Date.now();

let stub;
let app;
let server;
let base;
const ids = {};

function customer(name, central) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, NULL, 1, ?)").run(name, central, now).lastInsertRowid;
}
function monitor(customerId, name, { kind = "heartbeat", state = "up", dependsOn = null } = {}) {
  const info = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, created_at, updated_at)
       VALUES (?, ?, ?, NULL, '{"heartbeatToken":"tok","heartbeatIntervalSec":3600,"heartbeatGraceSec":300}', 300, 2, 1, 0, 0, ?, ?, ?)`
    )
    .run(kind, name, customerId, dependsOn, now, now);
  db.prepare("INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at, last_detail) VALUES (?, ?, ?, ?, ?)").run(info.lastInsertRowid, state, now - 60000, now - 1000, `Detail ${name}`);
  return info.lastInsertRowid;
}
function windowRow(monitorId, customerId, title) {
  return db
    .prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, weekday, start_minute, duration_minutes, tz, created_at) VALUES (?, ?, ?, 'weekly', 2, 60, 30, 'UTC', ?)")
    .run(monitorId, customerId, title, now).lastInsertRowid;
}
function incident(customerId, title) {
  const id = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, 'investigating', ?, ?)").run(customerId, title, now, now).lastInsertRowid;
  db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, 'investigating', ?, ?)").run(id, `Text ${title}`, now);
  return id;
}
let tokenSeq = 0;
function page(customerId, title, monitorIds = []) {
  const id = db.prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, ?, ?, ?)").run(customerId, `scope-token-${(tokenSeq += 1)}`, title, now).lastInsertRowid;
  for (const m of monitorIds) db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, NULL)").run(id, m);
  return id;
}

before(() => {
  ids.a = customer(`Kunde ${markA}`, "c-a");
  ids.b = customer(`Kunde ${markB}`, "c-b");
  ids.monA = monitor(ids.a, `Monitor ${markA}`);
  ids.monB = monitor(ids.b, `Monitor ${markB}`, { state: "down" });
  ids.monGlobal = monitor(null, `Gemeinsam ${markB}`);
  // A hängt von B ab (Altbestand/Fehlbedienung): der Name von B darf in A nicht auftauchen.
  ids.monA2 = monitor(ids.a, `Zweiter ${markA}`, { state: "down", dependsOn: ids.monB });
  db.prepare("INSERT INTO incidents (monitor_id, started_at, cause) VALUES (?, ?, ?)").run(ids.monB, now - 60000, `Ursache ${markB}`);
  ids.winA = windowRow(null, ids.a, `Fenster ${markA}`);
  ids.winB = windowRow(null, ids.b, `Fenster ${markB}`);
  ids.winGlobal = windowRow(null, null, `Fenster für alle ${markG}`);
  ids.winOfMonB = windowRow(ids.monB, null, `Fenster ${markB} Monitor`);
  ids.winOfGlobalMon = windowRow(ids.monGlobal, null, `Fenster ${markB} gemeinsam`);
  ids.incA = incident(ids.a, `Meldung ${markA}`);
  ids.incB = incident(ids.b, `Meldung ${markB}`);
  ids.pageA = page(ids.a, `Seite ${markA}`, [ids.monA, ids.monB]); // zweiter Eintrag: Altbestand
  ids.pageB = page(ids.b, `Seite ${markB}`, [ids.monB]);
  db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, 'ack', ?, 1, ?)").run(ids.monB, now, `Protokoll ${markB}`);
  // Weitere Kunden-Kennungen im Kreis von A: für die Wegwerf-Kunden (central_id ist eindeutig).
  stub = kit.settingsStub({ app: "status", centralA: ["c-a", ...Array.from({ length: 16 }, (_, i) => `c-a-${i}`)] });
  app = createApp();
  server = app.listen(0, "127.0.0.1");
  return new Promise((resolve) => server.once("listening", () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); }));
});
after(() => {
  stub.restore();
  server.close();
});

async function call(account, method, p, body) {
  const headers = { "X-Internal-Auth": "app-secret", ...kit.headersFor(account) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  return kit.capture(res);
}
const jsonOf = (r) => JSON.parse(r.body.toString("utf8"));

// --- 1. Einordnung ist vollständig ----------------------------------------------------------------
const routes = () => kit.listRoutes(app);
const SAMPLES = { token: "scope-token-1", centralId: "c-a" };
const PATHS = { "GET *": "/monitors" };
const classify = () => kit.checkScopeMap(routes(), buildMap(db), { samples: SAMPLES, paths: PATHS });

test("jede Route ist eingeordnet, jede Regel trifft eine Route", () => {
  const classified = kit.assertScopeMapComplete(routes(), buildMap(db), { samples: SAMPLES, paths: PATHS, noUnused: true });
  const byClass = {};
  for (const c of classified) byClass[c.cls] = (byClass[c.cls] || 0) + 1;
  assert.ok(classified.length >= 70, `nur ${classified.length} Routen gefunden`);
  assert.ok(byClass.kunde >= 20 && byClass.liste >= 8 && byClass["nur-unbeschraenkt"] >= 8, JSON.stringify(byClass));
  console.log("Einordnung:", JSON.stringify(byClass), "Summe", classified.length);
});

test("nicht eingeordnete /api/-Route: für beschränkte Konten 404, sonst Oberfläche wie bisher", async () => {
  for (const acct of ["leer", "nurA"]) {
    const r = await call(acct, "GET", "/api/diese-route-gibt-es-nicht");
    assert.equal(r.status, 404, acct);
    assert.deepEqual(jsonOf(r), { error: "Nicht gefunden" });
  }
  assert.equal((await call("unbeschraenkt", "GET", "/api/diese-route-gibt-es-nicht")).status, 200, "SPA-Auffangroute für Unbeschränkte unverändert");
});

// --- 2. Klasse liste: nichts von B, Zähler stimmen -------------------------------------------------
const LISTS = ["/api/attention", "/api/monitors", "/api/monitors?customerId=__B__", "/api/monitors?summary=0&limit=50", "/api/customers", "/api/maintenance", "/api/incidents/manual", "/api/incidents/manual?customerId=__B__", "/api/public-pages"];
const withB = (url) => url.replace("__B__", ids.b);

test("Klasse liste: nurA sieht keine Markierung von B, aber die eigenen Daten; Zähler zählen nur A", async () => {
  for (const url of LISTS) {
    const r = await call("nurA", "GET", withB(url));
    assert.equal(r.status, 200, url);
    kit.assertNoMarker(r, [markB]);
    if (!url.includes("__B__")) assert.ok(kit.markersIn(r, [markA]).length, `${url}: keine eigenen Daten`);
  }
  const mon = jsonOf(await call("nurA", "GET", "/api/monitors"));
  assert.equal(mon.total, 2);
  assert.deepEqual(mon.monitors.map((m) => m.id).sort(), [ids.monA, ids.monA2].sort());
  const own = jsonOf(await call("nurA", "GET", `/api/monitors?customerId=${ids.b}`));
  assert.equal(own.total, 0, "?customerId= eines fremden Kunden liefert nichts");
  const cust = jsonOf(await call("nurA", "GET", "/api/customers"));
  assert.deepEqual(cust.customers.map((c) => c.id), [ids.a]);
  const win = jsonOf(await call("nurA", "GET", "/api/maintenance")).windows.map((w) => w.id).sort();
  assert.deepEqual(win, [ids.winA, ids.winGlobal].sort(), "eigenes Fenster und „für alle“; nichts von B, nichts an Monitoren ohne Kunde");
  const pages = jsonOf(await call("nurA", "GET", "/api/public-pages")).pages;
  assert.deepEqual(pages.map((p) => p.id), [ids.pageA]);
  assert.deepEqual(pages[0].monitors.map((m) => m.monitorId), [ids.monA], "verknüpfter Monitor von B bleibt verborgen");
});

test("beschränkt und leer: jede Liste leer (außer dem Fenster „für alle“)", async () => {
  assert.equal(jsonOf(await call("leer", "GET", "/api/monitors")).total, 0);
  assert.deepEqual(jsonOf(await call("leer", "GET", "/api/customers")).customers, []);
  assert.deepEqual(jsonOf(await call("leer", "GET", "/api/incidents/manual")).incidents, []);
  assert.deepEqual(jsonOf(await call("leer", "GET", "/api/public-pages")).pages, []);
  assert.deepEqual(jsonOf(await call("leer", "GET", "/api/attention")).groups, []);
  assert.deepEqual(jsonOf(await call("leer", "GET", "/api/maintenance")).windows.map((w) => w.id), [ids.winGlobal]);
});

test("Eltern-Monitor von B bleibt in A verborgen (Liste, Detail, Alarme)", async () => {
  const list = jsonOf(await call("nurA", "GET", "/api/monitors")).monitors.find((m) => m.id === ids.monA2);
  assert.equal(list.dependsOnId, null);
  assert.equal(list.dependsOnName, null);
  const detail = jsonOf(await call("nurA", "GET", `/api/monitors/${ids.monA2}`));
  assert.equal(detail.dependsOnId, null);
  assert.equal(detail.dependsOnName, null);
  const att = jsonOf(await call("nurA", "GET", "/api/attention"));
  const item = att.groups.flatMap((g) => [g, ...g.others]).find((a) => a.monitorId === ids.monA2);
  assert.ok(item, "Alarm von A ist da");
  assert.equal(item.causedBy.name, "übergeordneter Monitor");
  assert.equal(item.dependsOn, null);
  // Unbeschränkt sieht die Beziehung wie bisher.
  const all = jsonOf(await call("unbeschraenkt", "GET", `/api/monitors/${ids.monA2}`));
  assert.equal(all.dependsOnId, ids.monB);
  assert.ok(all.dependsOnName.includes(markB));
});

test("Unbeschränkt und Superuser: Antworten wie ohne Kundenkreis (SCOPE_ENFORCE=off)", async () => {
  const norm = (r) => JSON.stringify(jsonOf(r), (k, v) => (k === "generatedAt" ? undefined : v));
  for (const url of LISTS) {
    const path_ = withB(url);
    const alle = norm(await call("unbeschraenkt", "GET", path_));
    assert.equal(norm(await call("superuser", "GET", path_)), alle, `${url}: Superuser`);
    process.env.SCOPE_ENFORCE = "off";
    try {
      assert.equal(norm(await call("nurA", "GET", path_)), alle, `${url}: off`);
    } finally {
      process.env.SCOPE_ENFORCE = "on";
    }
  }
  const mon = jsonOf(await call("unbeschraenkt", "GET", "/api/monitors"));
  assert.ok(mon.monitors.some((m) => m.id === ids.monB) && mon.monitors.some((m) => m.id === ids.monGlobal));
  assert.ok(kit.markersIn(await call("unbeschraenkt", "GET", "/api/monitors"), [markB]).length);
});

test("Probebetrieb (log): beschränkte Konten sehen alles, nichts wird verweigert", async () => {
  process.env.SCOPE_ENFORCE = "log";
  try {
    const r = await call("nurA", "GET", `/api/monitors/${ids.monB}`);
    assert.equal(r.status, 200);
    assert.ok(kit.markersIn(await call("nurA", "GET", "/api/monitors"), [markB]).length);
    assert.equal((await call("nurA", "GET", "/api/alert-log")).status, 200);
  } finally {
    process.env.SCOPE_ENFORCE = "on";
  }
});

// --- 3. nur-unbeschraenkt, öffentliche Wege ---------------------------------------------------------
test("kundenübergreifende Verwaltung: beschränkt = 404, unbeschränkt wie bisher", async () => {
  const reads = ["/api/alert-log", "/api/alert-rules", "/api/alert-channels"];
  const writes = [["POST", "/api/alert-rules", {}], ["PUT", "/api/alert-rules/1", {}], ["DELETE", "/api/alert-rules/1"], ["DELETE", "/api/customers/1"], ["POST", "/api/alert-channels/x/test", {}], ["POST", "/api/customers", { name: "Neu" }]];
  const unknown = await call("nurA", "GET", "/api/diese-route-gibt-es-nicht");
  for (const acct of ["nurA", "leer"]) {
    for (const p of reads) kit.assertSame404(await call(acct, "GET", p), unknown);
    for (const [m, p, b] of writes) kit.assertSame404(await call(acct, m, p, b), unknown);
  }
  for (const acct of ["unbeschraenkt", "superuser"]) for (const p of reads) assert.equal((await call(acct, "GET", p)).status, 200, `${acct} ${p}`);
  assert.ok(kit.markersIn(await call("unbeschraenkt", "GET", "/api/alert-log"), [markB]).length, "Alarmprotokoll für Unbeschränkte unverändert");
});

test("öffentliche Statusseite, Heartbeat und Konstanten bleiben für alle erreichbar", async () => {
  const bare = async (p, method = "GET") => kit.capture(await fetch(base + p, { method, headers: { "X-Internal-Auth": "app-secret" } }));
  const callsBefore = stub.calls.length;
  const pubPage = await bare("/api/public/scope-token-unbekannt");
  assert.equal(pubPage.status, 404);
  assert.deepEqual(jsonOf(pubPage), { error: "Nicht gefunden" });
  assert.equal((await bare("/h/scope-token-unbekannt")).status, 404);
  // Ohne gültigen Token gibt es die Seite nicht (404 mit der gemeinsamen Seite); die Rechte-Abfrage bleibt aus.
  const unknownPage = await bare("/p/scope-token-unbekannt");
  assert.equal(unknownPage.status, 404, "Seite zu unbekanntem Token: 404");
  assert.match(unknownPage.headers["content-type"], /text\/html/);
  assert.equal(stub.calls.length, callsBefore, "ohne Benutzer keine Rechte-Abfrage");
  for (const p of ["/api/kinds", "/api/stack-extra", "/api/me", "/api/alerts/email-available", "/api/assistant/profile"]) {
    assert.equal((await call("nurA", "GET", p)).status, 200, p);
    assert.equal((await call("leer", "GET", p)).status, 200, p);
  }
});

// --- 4. Klasse kunde: fremde ID = 404, byte-gleich zur unbekannten --------------------------------
const freshMonitor = () => monitor(ids.a, "Wegwerf");
let seq = 0;
const freshCustomer = () => customer(`Wegwerf ${(seq += 1)}`, `c-a-${seq}`);
const CASES = {
  "GET /api/monitors/:id": { own: () => ({ p: `/api/monitors/${ids.monA}` }), other: (n) => `/api/monitors/${n}` },
  "PUT /api/monitors/:id": { own: () => ({ p: `/api/monitors/${freshMonitor()}`, body: { name: "x", customerId: ids.a } }), other: (n) => `/api/monitors/${n}` },
  "DELETE /api/monitors/:id": { own: () => ({ p: `/api/monitors/${freshMonitor()}` }), other: (n) => `/api/monitors/${n}` },
  "POST /api/monitors/:id/test": { own: () => ({ p: `/api/monitors/${freshMonitor()}/test` }), other: (n) => `/api/monitors/${n}/test` },
  "POST /api/monitors/:id/rebaseline": { own: () => ({ p: `/api/monitors/${freshMonitor()}/rebaseline` }), other: (n) => `/api/monitors/${n}/rebaseline` },
  "GET /api/monitors/:id/heartbeat-url": { own: () => ({ p: `/api/monitors/${freshMonitor()}/heartbeat-url` }), other: (n) => `/api/monitors/${n}/heartbeat-url` },
  "POST /api/monitors/:id/ack": { own: () => ({ p: `/api/monitors/${freshMonitor()}/ack`, body: { untilMinutes: 10 } }), other: (n) => `/api/monitors/${n}/ack` },
  "POST /api/monitors/:id/unack": { own: () => ({ p: `/api/monitors/${freshMonitor()}/unack` }), other: (n) => `/api/monitors/${n}/unack` },
  "POST /api/monitors/:id/assign": { own: () => ({ p: `/api/monitors/${freshMonitor()}/assign`, body: { owner: "" } }), other: (n) => `/api/monitors/${n}/assign` },
  "POST /api/monitors/:id/escalate": { own: () => ({ p: `/api/monitors/${freshMonitor()}/escalate`, body: { to: "Chef" } }), other: (n) => `/api/monitors/${n}/escalate` },
  "POST /api/monitors/:id/link-ticket": { own: () => ({ p: `/api/monitors/${freshMonitor()}/link-ticket`, body: { ticketRef: "T-1" } }), other: (n) => `/api/monitors/${n}/link-ticket` },
  "PUT /api/customers/:id": { own: () => ({ p: `/api/customers/${freshCustomer()}`, body: { name: `Neu ${seq}` } }), other: (n) => `/api/customers/${n}` },
  "POST /api/maintenance/:id/localize": { own: () => ({ p: `/api/maintenance/${windowRow(null, ids.a, "Wegwerf")}/localize` }), other: (n) => `/api/maintenance/${n}/localize` },
  "DELETE /api/maintenance/:id": { own: () => ({ p: `/api/maintenance/${windowRow(null, ids.a, "Wegwerf")}` }), other: (n) => `/api/maintenance/${n}` },
  "POST /api/incidents/manual/:id/updates": { own: () => ({ p: `/api/incidents/manual/${ids.incA}/updates`, body: { status: "monitoring", message: "m" } }), other: (n) => `/api/incidents/manual/${n}/updates` },
  "PUT /api/public-pages/:id": { own: () => ({ p: `/api/public-pages/${page(ids.a, "Wegwerf")}`, body: { title: "x" } }), other: (n) => `/api/public-pages/${n}` },
  "DELETE /api/public-pages/:id": { own: () => ({ p: `/api/public-pages/${page(ids.a, "Wegwerf")}` }), other: (n) => `/api/public-pages/${n}` },
  "GET /api/sla": { own: () => ({ p: `/api/sla?customerId=${ids.a}&from=0&to=1000` }), other: (n) => `/api/sla?customerId=${n}&from=0&to=1000` },
  "GET /api/automation": { own: () => ({ p: `/api/automation?customerId=${ids.a}` }), other: (n) => `/api/automation?customerId=${n}` },
  "GET /api/branding/customer-logo/:centralId": { own: () => ({ p: "/api/branding/customer-logo/c-a" }), other: (n) => `/api/branding/customer-logo/${n}` },
};
function foreignOf(key) {
  if (key.includes("/api/monitors/")) return ids.monB;
  if (key.includes("/api/customers/")) return ids.b;
  if (key.includes("/api/maintenance/")) return ids.winB;
  if (key.includes("/api/incidents/")) return ids.incB;
  if (key.includes("/api/public-pages/")) return ids.pageB;
  if (key.includes("customer-logo")) return "c-b";
  return ids.b; // sla, automation: customerId aus der Abfrage
}
const unknownOf = (key) => (key.includes("customer-logo") ? "c-gibt-es-nicht" : 999999);

test("Klasse kunde: jede Route hat einen Fall, fremde ID = 404 wie unbekannte, eigene ID kommt durch", async () => {
  const kundeKeys = classify().classified.filter((c) => c.cls === "kunde").map((c) => c.key);
  assert.deepEqual(Object.keys(CASES).sort(), [...kundeKeys].sort(), "Testfälle und Einordnung müssen übereinstimmen (kein stilles Überspringen)");
  for (const key of kundeKeys) {
    const method = key.split(" ")[0];
    const c = CASES[key];
    const empty = method === "GET" || method === "DELETE" ? undefined : {};
    const bodyOf = (req) => (req.body !== undefined ? req.body : empty);
    const fremd = await call("nurA", method, c.other(foreignOf(key)), empty);
    const unbekannt = await call("nurA", method, c.other(unknownOf(key)), empty);
    kit.assertSame404(fremd, unbekannt);
    assert.deepEqual(jsonOf(fremd), { error: "Nicht gefunden" }, key);
    kit.assertNoMarker(fremd, [markB]);
    // Beschränkt und leer: auch die eigene ID (A) ist zu.
    const forLeer = c.own();
    kit.assertSame404(await call("leer", method, forLeer.p, bodyOf(forLeer)), unbekannt);
    // Eigene ID: nicht vom Riegel abgewiesen (200/201/204 oder eine Fachmeldung des Handlers).
    const mine = c.own();
    const r = await call("nurA", method, mine.p, bodyOf(mine));
    assert.ok(r.status !== 404 && r.status < 500, `${key} mit eigener ID: ${r.status} ${r.body.toString().slice(0, 120)}`);
    // Unbeschränkt: der Riegel greift nicht (Wegwerf-Datensatz von A, nie die gemeinsamen Zeilen).
    const free = c.own();
    const alle = await call("unbeschraenkt", method, free.p, bodyOf(free));
    assert.ok(alle.status !== 403 && alle.status !== 404 && alle.status < 500, `${key} unbeschränkt: ${alle.status}`);
  }
});

// --- 5. Kunde im Rumpf ------------------------------------------------------------------------------
test("Kunde im Rumpf: fremd, unbekannt, leer und Monitore von B = dieselbe 404; eigener Kunde geht", async () => {
  const baseline = await call("nurA", "GET", "/api/diese-route-gibt-es-nicht");
  const hb = { kind: "heartbeat", name: "Neu" };
  const win = { title: "Neu", kind: "weekly", weekday: 1, startMinute: 0, durationMinutes: 60 };
  const own = freshMonitor();
  const denied = [
    ["POST", "/api/monitors", { ...hb, customerId: ids.b }],
    ["POST", "/api/monitors", { ...hb, customerId: 999999 }],
    ["POST", "/api/monitors", { ...hb, customerId: null }],
    ["POST", "/api/monitors", { ...hb, customerId: ids.a, dependsOnId: ids.monB }],
    ["POST", "/api/monitors", { ...hb, customerId: ids.a, dependsOnId: 999999 }],
    ["PUT", `/api/monitors/${own}`, { name: "x", customerId: ids.b }],
    ["PUT", `/api/monitors/${own}`, { name: "x" }],
    ["PUT", `/api/monitors/${own}`, { name: "x", customerId: ids.a, dependsOnId: ids.monGlobal }],
    ["POST", "/api/maintenance", { ...win, customerId: ids.b }],
    ["POST", "/api/maintenance", { ...win, customerId: ids.a, monitorId: ids.monB }],
    ["POST", "/api/maintenance", { ...win, monitorId: ids.monGlobal }],
    ["POST", "/api/maintenance", { ...win, monitorId: 999999 }],
    ["POST", "/api/maintenance", { ...win }],
    ["POST", "/api/incidents/manual", { title: "Neu", status: "investigating", customerId: ids.b }],
    ["POST", "/api/incidents/manual", { title: "Neu", status: "investigating", customerId: null }],
    ["POST", "/api/incidents/manual", { title: "Neu", status: "investigating", customerId: 999999 }],
    ["POST", "/api/public-pages", { title: "Neu", customerId: ids.b }],
    ["POST", "/api/public-pages", { title: "Neu", customerId: ids.a, monitorIds: [ids.monB] }],
    ["POST", "/api/public-pages", { title: "Neu", customerId: ids.a, monitorIds: [ids.monA, ids.monGlobal] }],
    ["POST", "/api/public-pages", { title: "Neu", customerId: ids.a, monitorIds: [999999] }],
    ["PUT", `/api/public-pages/${ids.pageA}`, { monitorIds: [ids.monA, ids.monB] }],
  ];
  for (const [m, p, b] of denied) {
    const r = await call("nurA", m, p, b);
    assert.equal(r.status, 404, `${m} ${p} ${JSON.stringify(b)} → ${r.status}`);
    kit.assertSame404(r, baseline);
  }
  assert.equal(db.prepare("SELECT customer_id FROM monitors WHERE id = ?").get(own).customer_id, ids.a, "abgewiesenes PUT ändert nichts");
  const ok = [
    ["POST", "/api/monitors", { ...hb, customerId: ids.a }],
    ["POST", "/api/monitors", { ...hb, customerId: ids.a, dependsOnId: ids.monA }],
    ["PUT", `/api/monitors/${own}`, { name: "y", customerId: ids.a }],
    ["POST", "/api/maintenance", { ...win, customerId: ids.a }],
    ["POST", "/api/maintenance", { ...win, monitorId: ids.monA }],
    ["POST", "/api/incidents/manual", { title: "Neu", status: "investigating", customerId: ids.a }],
    ["POST", "/api/public-pages", { title: "Neu", customerId: ids.a, monitorIds: [ids.monA] }],
  ];
  for (const [m, p, b] of ok) {
    const r = await call("nurA", m, p, b);
    assert.ok(r.status === 200 || r.status === 201, `${m} ${p} ${JSON.stringify(b)} → ${r.status} ${r.body.toString().slice(0, 100)}`);
  }
  // Statusseite von A ändern: die für A unsichtbare Verknüpfung zu B bleibt stehen.
  const put = await call("nurA", "PUT", `/api/public-pages/${ids.pageA}`, { monitorIds: [ids.monA] });
  assert.equal(put.status, 200);
  const links = db.prepare("SELECT monitor_id FROM public_page_monitors WHERE public_page_id = ?").all(ids.pageA).map((r) => r.monitor_id).sort();
  assert.deepEqual(links, [ids.monA, ids.monB].sort());
  // Unbeschränkt: Fachmeldung wie bisher (400), kein Riegel.
  const alle = await call("unbeschraenkt", "POST", "/api/monitors", { ...hb, customerId: 999999 });
  assert.equal(alle.status, 400);
  assert.equal((await call("unbeschraenkt", "POST", "/api/monitors", { ...hb, customerId: ids.b, dependsOnId: ids.monB })).status, 201);
});
