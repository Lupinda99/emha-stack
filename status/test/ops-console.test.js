// Operations-Console-Umbau (docs/superpowers/specs/2026-09-22-ops-console-design.md 2.2/2.4 und
// docs/superpowers/plans/2026-09-22-auftrag-umsetzung-status.md): interne Endpunkte
// `attention`/`search`, Alarmbearbeitung (Quittieren/Zuweisen/Eskalieren/Ticket) samt Eintrag im
// Änderungslog, Assistent-Profil, Deep-Link-Konvention.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-ops-console-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // wird in diesen Tests nie angesprochen
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const { collectAlerts, groupAlerts, hostOf } = require("../lib/attention");
const { startFakeSettings } = require("./fake-settings");
const { INTERNAL_NAMES } = require("../lib/internal-checks");

const db = getDb();
// Die fest eingerichteten Monitore (Stack-Dienste, Zertifikate, Backup-Heartbeat) würden jeden
// Erwartungswert verrauschen — hier geht es um die Bewertungslogik, nicht um die Seed-Daten.
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

const MINUTE = 60 * 1000;

function insertCustomer(name, centralId, number) {
  return db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run(name, centralId, number, Date.now()).lastInsertRowid;
}
function insertMonitor({ kind = "http", name, target = null, customerId = null, config = "{}" }) {
  const now = Date.now();
  return db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 300, 1, 1, 0, 0, ?, ?)`
    )
    .run(kind, name, customerId, target, config, now, now).lastInsertRowid;
}
function setState(monitorId, { state = "up", lastChangeAt = null, lastDetail = null, lastMeta = null, lastOkAt = null }) {
  db.prepare(
    `INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at, last_detail, last_meta, last_ok_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET state = excluded.state, last_change_at = excluded.last_change_at,
       last_check_at = excluded.last_check_at, last_detail = excluded.last_detail, last_meta = excluded.last_meta,
       last_ok_at = excluded.last_ok_at`
  ).run(monitorId, state, lastChangeAt, Date.now(), lastDetail, lastMeta, lastOkAt);
}

async function listenApp() {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { app, server, base: `http://127.0.0.1:${server.address().port}` };
}
function adminHeaders() {
  return {
    "X-Internal-Auth": "app-secret",
    "X-Authentik-Username": "m.haeberle",
    // Bewusst ASCII: headerUtf8() rechnet latin1→utf8 wie hinter Caddy; fetch() im Test codiert
    // anders, und die Umlaut-Dekodierung ist in test/customers-trash.test.js bereits abgedeckt.
    "X-Authentik-Name": "Moritz Haeberle",
    "X-Authentik-Email": "m@example.test",
    "X-Authentik-Groups": "admins",
  };
}
async function callApp(base, method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: body ? { ...adminHeaders(), "content-type": "application/json" } : adminHeaders(),
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data, headers: res.headers };
}
async function callConsole(base, p, secret = "cust-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "cust-secret" ? require("@emha/stack-core/service-auth-testkit").headers(/monitors\/(by-target|states)/.test(p) ? "doku" : "customers", "status") : v ? { "X-Internal-Auth": v } : {});
  const res = await fetch(base + p, { headers: { ...authOf(secret) } });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

// --- Testdaten -------------------------------------------------------------------------------
const kundeId = insertCustomer("Beispiel GmbH", "11111111-2222-3333-4444-555555555555", "K-1001");
const downId = insertMonitor({ name: "Website Beispiel", target: "https://beispiel.test/health", customerId: kundeId });
setState(downId, { state: "down", lastChangeAt: Date.now() - 4 * MINUTE, lastDetail: "HTTP 502", lastOkAt: Date.now() - 5 * MINUTE });

const secondDownId = insertMonitor({ name: "Mailserver Beispiel", kind: "smtp", target: "beispiel.test:25", customerId: kundeId });
setState(secondDownId, { state: "down", lastChangeAt: Date.now() - 4 * MINUTE + 30 * 1000, lastDetail: "Port zu" });

const hbId = insertMonitor({ name: "Backup Beispiel", kind: "heartbeat", customerId: kundeId, config: '{"heartbeatToken":"geheim","heartbeatIntervalSec":86400,"heartbeatGraceSec":3600}' });
setState(hbId, { state: "down", lastChangeAt: Date.now() - 90 * MINUTE, lastDetail: "überfällig — letztes Signal vor 26 h" });

const certSoonId = insertMonitor({ name: "Zertifikat kurz.test", kind: "tls", target: "kurz.test:443" });
setState(certSoonId, { state: "up", lastDetail: "läuft in 2 Tagen ab", lastMeta: JSON.stringify({ warn: true, daysRemaining: 2 }) });

const certLaterId = insertMonitor({ name: "Zertifikat spaeter.test", kind: "tls", target: "spaeter.test:443" });
setState(certLaterId, { state: "up", lastDetail: "läuft in 10 Tagen ab", lastMeta: JSON.stringify({ warn: true, daysRemaining: 10 }) });

const blacklistId = insertMonitor({ name: "Blacklist Beispiel", kind: "blacklist", target: "203.0.113.10", customerId: kundeId });
setState(blacklistId, { state: "up", lastDetail: "2 Listen antworten nicht", lastMeta: JSON.stringify({ warn: true }) });

const healthyId = insertMonitor({ name: "Ohne Befund", target: "https://gesund.test/" });
setState(healthyId, { state: "up", lastDetail: "HTTP 200", lastOkAt: Date.now() });

db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, 'investigating', ?, ?)").run(
  kundeId,
  "Glasfaserstörung Standort Ulm",
  Date.now() - 30 * MINUTE,
  Date.now()
);

// --- Tests -----------------------------------------------------------------------------------

test("hostOf normalisiert URL, host:port und nackte Domain auf denselben Schlüssel", () => {
  assert.equal(hostOf("https://beispiel.test/health"), "beispiel.test");
  assert.equal(hostOf("beispiel.test:443"), "beispiel.test");
  assert.equal(hostOf("BEISPIEL.test"), "beispiel.test");
  assert.equal(hostOf(null), null);
});

test("collectAlerts bewertet jede Sorte Befund nach dem Vertrag", () => {
  const alerts = collectAlerts(db, { now: Date.now(), baseUrl: "https://status.example.test" });
  const by = Object.fromEntries(alerts.map((a) => [a.label, a]));

  assert.equal(by["Website Beispiel"].severity, "critical");
  assert.equal(by["Website Beispiel"].objectType, "monitor");
  assert.ok(by["Website Beispiel"].lastOkAt, "letzte erfolgreiche Prüfung wird mitgeführt");

  assert.equal(by["Backup Beispiel"].severity, "critical");
  assert.equal(by["Backup Beispiel"].objectType, "backup", "Heartbeat-Ausfall ist ein Backup-Befund");

  assert.equal(by["Zertifikat kurz.test"].severity, "critical", "≤ 3 Tage ist kritisch");
  assert.equal(by["Zertifikat spaeter.test"].severity, "warning", "≤ 14 Tage ist eine Warnung");
  assert.equal(by["Blacklist Beispiel"].severity, "warning", "Domain-/Blacklist-Warnung ist eine Warnung");
  assert.equal(by["Glasfaserstörung Standort Ulm"].severity, "warning", "offener Vorfall ist eine Warnung");

  assert.ok(!by["Ohne Befund"], "ein gesunder Monitor taucht gar nicht auf");
  assert.ok(by["Website Beispiel"].url.startsWith("https://status.example.test/#/monitors?monitor="), "absolute URL");
  assert.ok(by["Website Beispiel"].url.includes("customer=11111111-2222-3333-4444-555555555555"), "Deep-Link trägt die uuid");
});

test("groupAlerts fasst gleiche Ursache (gleicher Host, ±2 Minuten) zu einer Karte zusammen", () => {
  const now = Date.now();
  const alerts = [
    { id: "a", label: "A", severity: "critical", since: now, host: "gleich.test", customer: null },
    { id: "b", label: "B", severity: "critical", since: now + 60 * 1000, host: "gleich.test", customer: null },
    { id: "c", label: "C", severity: "critical", since: now + 10 * MINUTE, host: "gleich.test", customer: null },
    { id: "d", label: "D", severity: "critical", since: now, host: "anders.test", customer: null },
  ];
  const groups = groupAlerts(alerts);
  assert.equal(groups.length, 3, "A+B werden eine Karte, C und D je eine eigene");
  assert.equal(groups[0].others.length, 1);
  assert.equal(groups[0].others[0].label, "B");
  assert.equal(groups[1].others.length, 0);
});

test("GET /api/internal/attention: falsches Secret ist 404, richtiges liefert AttentionItems", async () => {
  const { app, server, base } = await listenApp();
  try {
    assert.equal((await callConsole(base, "/api/internal/attention", "app-secret")).status, 404, "App-Secret öffnet die Console-Route nicht");
    assert.equal((await callConsole(base, "/api/internal/attention", "")).status, 404);

    const ok = await callConsole(base, "/api/internal/attention");
    assert.equal(ok.status, 200);
    const item = ok.data.items.find((i) => i.object.label === "Website Beispiel");
    assert.equal(item.module, "status");
    assert.equal(item.severity, "critical");
    assert.equal(item.customer.id, "11111111-2222-3333-4444-555555555555");
    assert.equal(item.action.label, "Monitor öffnen");
    assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(item.since), "since ist ISO-8601");
    const backup = ok.data.items.find((i) => i.object.label === "Backup Beispiel");
    assert.equal(backup.object.type, "backup");
    // Kein Geheimnis in der Antwort — das Heartbeat-Token steht in der config des Monitors.
    assert.ok(!JSON.stringify(ok.data).includes("geheim"), "keine Konfigurationsgeheimnisse im Fan-out");
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

// --- Geräteakte (doku, Paket T 2026-09-24): GET /api/internal/monitors/by-target ----------------

test("GET /api/internal/monitors/by-target: falsches Secret 404, ohne targets leere Liste", async () => {
  const { app, server, base } = await listenApp();
  try {
    assert.equal((await callConsole(base, "/api/internal/monitors/by-target?targets=10.0.0.5", "app-secret")).status, 404);
    assert.equal((await callConsole(base, "/api/internal/monitors/by-target?targets=10.0.0.5", "")).status, 404);
    const leer = await callConsole(base, "/api/internal/monitors/by-target");
    assert.equal(leer.status, 200);
    assert.deepEqual(leer.data, { items: [] });
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("GET /api/internal/monitors/by-target: findet Monitore über mehrere Ziele, nur id/name/kind/target/state/url", async () => {
  const geraetId = insertMonitor({ kind: "http", name: "Gerät SRV-01", target: "https://10.0.0.9/health", customerId: kundeId });
  setState(geraetId, { state: "up" });
  const dnsId = insertMonitor({ kind: "domain", name: "Ohne Ziel-Treffer", target: "anderes.test", customerId: kundeId });
  setState(dnsId, { state: "unknown" });
  const { app, server, base } = await listenApp();
  try {
    // Groß-/Kleinschreibung ist egal (Ziel wird kleingeschrieben verglichen); ein Ziel ohne
    // Treffer (svr-99) liefert einfach keine zusätzliche Zeile.
    const r = await callConsole(base, "/api/internal/monitors/by-target?targets=HTTPS://10.0.0.9/HEALTH,svr-99");
    assert.equal(r.status, 200);
    assert.equal(r.data.items.length, 1);
    const item = r.data.items[0];
    assert.deepEqual(Object.keys(item).sort(), ["id", "kind", "name", "state", "target", "url"].sort());
    assert.equal(item.name, "Gerät SRV-01");
    assert.equal(item.state, "up");
    assert.ok(item.url.includes(`monitor=${item.id}`));
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("GET /api/internal/monitors/by-target: mehr als 200 Ziele werden gekappt, kein Absturz (Paket T2: Geräteliste)", async () => {
  const { app, server, base } = await listenApp();
  try {
    const targets = Array.from({ length: 250 }, (_, i) => `ziel-${i}.test`).join(",");
    const r = await callConsole(base, `/api/internal/monitors/by-target?targets=${targets}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.items, []);
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("GET /api/internal/search: kurze Anfrage leer, sonst Monitore, Domains und Vorfälle", async () => {
  const { app, server, base } = await listenApp();
  try {
    assert.deepEqual((await callConsole(base, "/api/internal/search?q=a")).data.results, [], "q < 2 Zeichen liefert nichts");

    const hits = await callConsole(base, "/api/internal/search?q=beispiel&limit=20");
    assert.equal(hits.status, 200);
    const types = new Set(hits.data.results.map((r) => r.type));
    assert.ok(types.has("monitor"), "Monitore werden gefunden");
    assert.ok(types.has("domain"), "Domains werden gefunden");
    const monitorHit = hits.data.results.find((r) => r.type === "monitor");
    assert.ok(monitorHit.url.includes("customer=11111111-2222-3333-4444-555555555555"));
    assert.ok(typeof monitorHit.score === "number");

    const incident = await callConsole(base, "/api/internal/search?q=Glasfaser");
    assert.equal(incident.data.results[0].type, "incident");

    const limited = await callConsole(base, "/api/internal/search?q=e&limit=99");
    assert.equal(limited.status, 200); // „e" ist zu kurz — aber kein Fehler
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Quittieren macht aus der Störung einen Hinweis und nennt den Quittierer", async () => {
  const { app, server, base } = await listenApp();
  try {
    const ack = await callApp(base, "POST", `/api/monitors/${downId}/ack`, { note: "Techniker unterwegs" });
    assert.equal(ack.status, 200);
    assert.equal(ack.data.ackedBy, "m.haeberle", "gespeichert wird der Username");
    assert.equal(ack.data.ackedByName, "Moritz Haeberle", "daneben der Anzeigename");
    const stored = db.prepare("SELECT acked_by, acked_by_name FROM alert_acks WHERE monitor_id = ?").get(downId);
    assert.deepEqual(stored, { acked_by: "m.haeberle", acked_by_name: "Moritz Haeberle" });

    const after = await callConsole(base, "/api/internal/attention");
    const item = after.data.items.find((i) => i.object.label === "Website Beispiel");
    assert.equal(item.severity, "info", "quittiert heißt leiser, nicht weg");
    assert.match(item.problem, /\(quittiert von Moritz Haeberle\)/, "im Text steht der Anzeigename");
    // Befund 2 der Korrekturrunde: `owner` MUSS der Username sein, sonst bleibt „Meine Arbeit"
    // in der Attention Queue immer leer (dort wird gegen X-Authentik-Username verglichen).
    assert.equal(item.owner, "m.haeberle");
    assert.equal(item.ownerUsername, "m.haeberle");
    assert.equal(item.ownerName, "Moritz Haeberle");

    const logged = db.prepare("SELECT * FROM alert_log WHERE monitor_id = ? AND kind = 'ack'").get(downId);
    assert.ok(logged, "die Quittierung steht im Änderungslog");
    assert.match(logged.detail, /Techniker unterwegs/);

    const unack = await callApp(base, "POST", `/api/monitors/${downId}/unack`, {});
    assert.equal(unack.status, 200);
    const back = await callConsole(base, "/api/internal/attention");
    assert.equal(back.data.items.find((i) => i.object.label === "Website Beispiel").severity, "critical");
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Zuweisen, Eskalieren und Ticketbezug schreiben Monitorfelder und Änderungslog", async () => {
  const { app, server, base } = await listenApp();
  try {
    // Ohne `owner` im Rumpf heißt „Übernehmen": der angemeldete Nutzer wird zuständig, mit
    // Username UND Anzeigename.
    const taken = await callApp(base, "POST", `/api/monitors/${secondDownId}/assign`, {});
    assert.equal(taken.status, 200);
    assert.deepEqual(
      db.prepare("SELECT owner, owner_name FROM monitors WHERE id = ?").get(secondDownId),
      { owner: "m.haeberle", owner_name: "Moritz Haeberle" }
    );
    const mine = await callConsole(base, "/api/internal/attention");
    const item = mine.data.items.find((i) => i.object.label === "Mailserver Beispiel");
    assert.equal(item.owner, "m.haeberle", "der Fan-out liefert den Username");
    assert.equal(item.ownerName, "Moritz Haeberle");

    assert.equal((await callApp(base, "POST", `/api/monitors/${secondDownId}/assign`, { owner: "Anna Schmidt" })).status, 200);
    assert.equal(db.prepare("SELECT owner FROM monitors WHERE id = ?").get(secondDownId).owner, "Anna Schmidt");

    const escalateEmpty = await callApp(base, "POST", `/api/monitors/${secondDownId}/escalate`, { to: "" });
    assert.equal(escalateEmpty.status, 400, "eskalieren ohne Ziel wird abgelehnt, nicht stillschweigend gespeichert");

    assert.equal((await callApp(base, "POST", `/api/monitors/${secondDownId}/escalate`, { to: "Rufbereitschaft" })).status, 200);
    const row = db.prepare("SELECT escalated_at, escalated_to FROM monitors WHERE id = ?").get(secondDownId);
    assert.equal(row.escalated_to, "Rufbereitschaft");
    assert.ok(row.escalated_at > 0);

    assert.equal((await callApp(base, "POST", `/api/monitors/${secondDownId}/link-ticket`, { ticketRef: "T-1042" })).status, 200);
    assert.equal(db.prepare("SELECT ticket_ref FROM monitors WHERE id = ?").get(secondDownId).ticket_ref, "T-1042");

    const tooLong = await callApp(base, "POST", `/api/monitors/${secondDownId}/link-ticket`, { ticketRef: "x".repeat(201) });
    assert.equal(tooLong.status, 400);

    const kinds = db.prepare("SELECT kind FROM alert_log WHERE monitor_id = ?").all(secondDownId).map((r) => r.kind);
    for (const kind of ["assign", "escalate", "ticket"]) assert.ok(kinds.includes(kind), `${kind} steht im Änderungslog`);

    // Ein fremder Name bleibt Freitext und steht dann in beiden Spalten — mehr weiß status
    // über ihn nicht.
    const attention = await callConsole(base, "/api/internal/attention");
    const foreign = attention.data.items.find((i) => i.object.label === "Mailserver Beispiel");
    assert.equal(foreign.owner, "Anna Schmidt");
    assert.equal(foreign.ownerName, "Anna Schmidt");
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Alarmbearbeitung braucht das Recht „status.quittieren“ und kennt keine fremden Monitore", async () => {
  // Seit dem Rechte-Katalog 2026-09-26 nicht mehr nur Gruppe admins: eine Rolle ohne das Recht
  // bekommt 403 (settings nachgebildet), Admins dürfen weiter alles.
  const { app, server, base } = await listenApp();
  const PERMS = require("@emha/stack-core/stack-perms");
  const savedEnv = { ...process.env };
  const fake = await startFakeSettings(PERMS);
  try {
    fake.set("leser", ["status.monitore"]);
    const res = await fetch(`${base}/api/monitors/${downId}/ack`, {
      method: "POST",
      headers: { "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "tool-status", "X-Authentik-Username": "leser", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).permission, "status.quittieren");

    // Mit dem Recht: befristet ja (höchstens 7 Tage), ohne Frist nur Admins (Review M2).
    fake.set("tech", ["status.quittieren"]);
    const asTech = (body) =>
      fetch(`${base}/api/monitors/${downId}/ack`, {
        method: "POST",
        headers: { "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "tool-status", "X-Authentik-Username": "tech", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const endless = await asTech({ untilMinutes: null });
    assert.equal(endless.status, 400);
    assert.match((await endless.json()).error, /Ohne Frist/);
    assert.equal((await asTech({ untilMinutes: 8 * 24 * 60 })).status, 400, "mehr als 7 Tage");
    assert.equal((await asTech({ untilMinutes: 60 })).status, 200);
    assert.equal((await callApp(base, "POST", `/api/monitors/${downId}/unack`, {})).status, 200, "Zustand zurück");

    const unknown = await callApp(base, "POST", "/api/monitors/999999/ack", {});
    assert.equal(unknown.status, 404);
  } finally {
    await fake.close();
    for (const k of ["SETTINGS_URL", "SETTINGS_PERMS_SECRET", "SETTINGS_INTERNAL_SECRET"]) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    PERMS.clearCache();
    app.locals.sync?.stop();
    server.close();
  }
});

test("GET /api/attention liefert der eigenen Oberfläche die gruppierten, reichen Alarme", async () => {
  const { app, server, base } = await listenApp();
  try {
    const r = await callApp(base, "GET", "/api/attention");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.groups));
    const website = r.data.groups.find((g) => g.label === "Website Beispiel" || (g.others || []).some((o) => o.label === "Website Beispiel"));
    assert.ok(website, "der gestörte Monitor ist in einer Gruppe");
    assert.ok("maintenanceActive" in website && "lastOkAt" in website, "Felder der Alarmkarte sind dabei");
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Assistent: Profil vorhanden, aber kein interpret-Backend (Widget bleibt aus)", async () => {
  const { app, server, base } = await listenApp();
  try {
    const profile = await callApp(base, "GET", "/api/assistant/profile");
    assert.equal(profile.status, 200);
    assert.equal(profile.data.title, "Monitoring-Assistent");
    assert.equal(profile.data.examples.length, 4);
    assert.ok(profile.data.examples.some((e) => e.startsWith("Gruppiere die aktuellen Alarme")));

    const options = await fetch(`${base}/api/assistant/interpret`, { method: "OPTIONS", headers: adminHeaders() });
    assert.ok(!(options.headers.get("allow") || "").includes("POST"), "es gibt kein Assistent-Backend in status");
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Die vier neuen Module stehen in der Prüfliste und bekommen einen festen Monitor", () => {
  for (const name of ["customers", "tickets", "runbooks", "emergency", "settings"]) {
    assert.ok(INTERNAL_NAMES.includes(name), `${name} wird überwacht`);
    const row = db.prepare("SELECT id FROM monitors WHERE kind = 'internal' AND target = ?").get(name);
    assert.ok(row, `${name} hat einen fest eingerichteten Monitor`);
  }
});

test("Suche findet Monitore auch über den Kundennamen", async () => {
  // Staging-Beobachtung der Korrekturrunde: `q=mu` lieferte 0 Treffer, obwohl „Musterbau GmbH"
  // im Bestand steht — die Monitore heißen „Website"/„Mailserver", der Kundenname wurde nicht
  // durchsucht.
  const { app, server, base } = await listenApp();
  try {
    const hits = await callConsole(base, "/api/internal/search?q=beispiel%20gmbh&limit=20");
    const labels = hits.data.results.filter((r) => r.type === "monitor").map((r) => r.label);
    assert.ok(labels.includes("Website Beispiel"), "der Kundenname führt zu seinen Monitoren");
    assert.ok(labels.includes("Mailserver Beispiel"));
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});

test("Ein Host mehrerer Kunden gehört keinem allein", () => {
  const zweiter = insertCustomer("Zweitkunde GmbH", "99999999-8888-7777-6666-555555555555", "K-1002");
  const mId = insertMonitor({ name: "Zertifikat geteilt", kind: "tls", target: "geteilt.test:443", customerId: kundeId });
  const m2Id = insertMonitor({ name: "Domain geteilt", kind: "domain", target: "geteilt.test", customerId: zweiter });
  setState(mId, { state: "up" });
  setState(m2Id, { state: "up" });
  const { search } = require("../lib/search");
  const { SYSTEM } = require("@emha/stack-core/stack-scope");
  const domain = search(db, "geteilt.test", 20, { baseUrl: "https://status.example.test", scope: SYSTEM }).results.find((r) => r.type === "domain");
  assert.ok(domain);
  assert.equal(domain.customer, null, "kein Kunde wird stillschweigend bevorzugt");
  assert.match(domain.sub, /2 Monitore · 2 Kunden/);
});

test("collectAlerts mit customerId liest nur die Monitore dieses Kunden", () => {
  const nurKunde = collectAlerts(db, { now: Date.now(), baseUrl: "https://status.example.test", customerId: kundeId });
  assert.ok(nurKunde.length > 0);
  assert.ok(
    nurKunde.every((a) => a.customer && a.customer.localId === kundeId),
    "kein fremder Befund in der eingeengten Abfrage"
  );
  const alle = collectAlerts(db, { now: Date.now(), baseUrl: "https://status.example.test" });
  assert.ok(alle.length > nurKunde.length, "ohne Einengung kommen die stackinternen Befunde dazu");
});

test("Deep-Link-Parser der Oberfläche akzeptiert keine reine Ziffernfolge mehr", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.ok(!/#\\\/monitors\\\?customer=\(\\d\+\)/.test(source), "die alte Regex, die jede uuid verschluckt hat, ist weg");
  assert.match(source, /UUID_RE\s*=\s*\/\^\[0-9a-f\]\{8\}/, "uuid wird als solche erkannt");
  assert.match(source, /new URLSearchParams\(location\.search\)/, "?customer= wird auch aus location.search gelesen");
  assert.match(source, /addEventListener\("stack:customer"/, "der Kundenwechsel der Shell setzt den Filter");
});

// --- Abgleich mit lookup (L-9): GET /api/internal/monitors/states -----------------------------

test("GET /api/internal/monitors/states: nur mit Konsolen-Geheimnis, meldet aktiv/inaktiv, Gelöschte fehlen", async () => {
  const aktivId = insertMonitor({ kind: "tls", name: "L9 aktiv", target: "l9-aktiv.test" });
  const pausiertId = insertMonitor({ kind: "domain", name: "L9 pausiert", target: "l9-pausiert.test" });
  db.prepare("UPDATE monitors SET active = 0 WHERE id = ?").run(pausiertId);
  const geloeschtId = insertMonitor({ kind: "tls", name: "L9 gelöscht", target: "l9-weg.test" });
  db.prepare("DELETE FROM monitors WHERE id = ?").run(geloeschtId);
  const { app, server, base } = await listenApp();
  try {
    assert.equal((await callConsole(base, `/api/internal/monitors/states?ids=${aktivId}`, "app-secret")).status, 404);
    const leer = await callConsole(base, "/api/internal/monitors/states?ids=abc,-1");
    assert.deepEqual(leer.data, { items: [] });
    const r = await callConsole(base, `/api/internal/monitors/states?ids=${aktivId},${pausiertId},${geloeschtId},${aktivId}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.items, [
      { id: Number(aktivId), name: "L9 aktiv", active: true },
      { id: Number(pausiertId), name: "L9 pausiert", active: false },
    ]);
  } finally {
    app.locals.sync?.stop();
    server.close();
  }
});
