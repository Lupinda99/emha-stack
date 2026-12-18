// Alarm → Ticket (Paket alarm-ticket): POST /api/internal/alerts mit eigenem Geheimnis, Dedupe je
// (Quelle, externe ID), „erneut ausgelöst", Erholung, Auto-Lösen, Sturmschutz/Sammelticket,
// Einstellungen und die Anzeige in der Ticketakte.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-alerts-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "doku");
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ALERTS = require("../lib/alerts");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
// Dienst-Token des Dienstes, zu dem die Quelle gehört (Quelle ist an den Absender gebunden, Audit A6).
const ALERT_ISS = { status: "status", "doku-rmm": "doku", lookup: "lookup" };
const ALERT_AUTH = (body) => require("@emha/stack-core/service-auth-testkit").headers(ALERT_ISS[body && body.source] || "status", "tickets");

let server;
let base;
let db;
let custA;
let custB;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const alert = (body) => call("POST", "/api/internal/alerts", { body, headers: ALERT_AUTH(body) });
const comments = (ticketId) => db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? ORDER BY id").all(ticketId).map((r) => r.body);

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  custA = (await call("POST", "/api/customers", { body: { name: "Alarm Kunde A" } })).data.id;
  custB = (await call("POST", "/api/customers", { body: { name: "Alarm Kunde B" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cent-a", custA);
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cent-b", custB);
  // Vertrag mit SLA, damit das Alarm-Ticket sichtbar den Vertrag und dessen Fristen bekommt.
  db.prepare(`INSERT INTO contracts (customer_id, name, kind, period, period_start, sla_response_hours, sla_resolve_hours, active, created_at)
              VALUES (?, 'Wartung A', 'pauschal', 'monat', '2026-01-01', '{"kritisch":1}', '{"kritisch":4}', 1, ?)`).run(custA, Date.now());
});

after(() => server.close());

test("Eingang: ohne oder mit falschem Geheimnis 404, kaputter Rumpf 400", async () => {
  const body = { source: "status", externalId: "monitor:1", title: "Web down" };
  assert.equal((await call("POST", "/api/internal/alerts", { body, headers: {} })).status, 404);
  assert.equal((await call("POST", "/api/internal/alerts", { body, headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  // Auch das App-Gate-Geheimnis öffnet den Eingang nicht.
  assert.equal((await call("POST", "/api/internal/alerts", { body, headers: { "X-Internal-Auth": "test" } })).status, 404);
  assert.equal((await alert({ ...body, source: "fremd" })).status, 400);
  assert.equal((await alert({ ...body, externalId: "a b" })).status, 400);
  assert.equal((await alert({ ...body, title: "" })).status, 400);
  assert.equal((await alert({ ...body, state: "kaputt" })).status, 400);
  assert.equal((await alert({ ...body, severity: "egal" })).status, 400);
  assert.equal((await alert({ ...body, url: "javascript:alert(1)" })).status, 400);
  // Deep-Link nur auf die eigene Domain.
  assert.equal((await alert({ ...body, url: "https://evil.example.org/x" })).status, 400);
  assert.equal((await alert({ ...body, url: "https://example.test.evil.org/x" })).status, 400);
  assert.equal((await alert({ ...body, url: "https://user:pw@status.example.test/" })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_alerts").get().n, 0, "nichts gespeichert");
});

test("validateAlert: Standardwerte und Gerät nur mit Kunde", () => {
  const v = ALERTS.validateAlert({ source: "lookup", alertId: "watch:1:expiry", title: "Zertifikat" });
  assert.equal(v.value.state, "firing");
  assert.equal(v.value.severity, "warning");
  assert.equal(v.value.externalId, "watch:1:expiry");
  assert.ok(ALERTS.validateAlert({ source: "doku-rmm", externalId: "x", title: "t", deviceRef: { deviceId: 1, name: "PC" } }, { sanitizeDevice: () => ({}) }).error);
});

test("firing legt ein Ticket an: Kunde, Kategorie Alarm, Quelle monitoring, Priorität aus der Schwere, Vertrag/SLA, Gerät", async () => {
  const r = await alert({
    source: "doku-rmm", externalId: "rmm:alert:11", customerCentralId: "cent-a", severity: "critical",
    title: "Festplatte C: fast voll", text: "Wert: 4 %", url: "https://doku.example.test/#/rmm/alarme?alert=11",
    deviceRef: { deviceId: 42, key: "g42", name: "SRV-01" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.action, "created");
  assert.match(r.data.ticket.label, /^T-\d+$/);
  assert.equal(r.data.ticket.url, `https://tickets.example.test/#/tickets/${r.data.ticket.id}`);
  const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(r.data.ticket.id);
  assert.equal(t.customer_id, custA);
  assert.equal(t.category, "Alarm");
  assert.equal(t.source, "monitoring");
  assert.equal(t.priority, "kritisch");
  assert.ok(t.contract_id, "Vertrag des Kunden gezogen");
  assert.ok(t.sla_resolve_due_at, "SLA-Frist gesetzt");
  assert.equal(JSON.parse(t.device_ref_json).key, "g42");
  assert.doesNotMatch(t.description, /https?:\/\//, "kein interner Link in der (portalsichtbaren) Beschreibung");
  assert.equal(t.portal_hidden, 1, "Alarm-Tickets sind im Portal standardmäßig verborgen");
  assert.ok(db.prepare("SELECT 1 FROM categories WHERE name = 'Alarm'").get(), "Kategorie beim ersten Alarm angelegt");

  const detail = await call("GET", `/api/tickets/${t.id}`);
  assert.equal(detail.data.alerts.length, 1);
  assert.equal(detail.data.alerts[0].sourceLabel, "Dokumentation (RMM)");
  assert.equal(detail.data.alerts[0].state, "firing");
  assert.equal(detail.data.alerts[0].url, "https://doku.example.test/#/rmm/alarme?alert=11");
});

test("Schwere steigt bei offenem Alarm: Notiz „Schwere erhöht“, kein neues Ticket", async () => {
  const base = { source: "lookup", externalId: "watch:sev:expiry", customerCentralId: "cent-a", severity: "warning", title: "Zertifikat läuft ab" };
  const first = await alert(base);
  const up = await alert({ ...base, severity: "critical" });
  assert.equal(up.data.action, "escalated");
  assert.equal(up.data.ticket.id, first.data.ticket.id);
  assert.match(comments(first.data.ticket.id)[0], /^Schwere erhöht .*Warnung → kritisch/);
  assert.equal((await alert({ ...base, severity: "warning" })).data.action, "duplicate", "sinkende Schwere ohne Notiz");
});

test("Eindeutigkeit: höchstens eine aktive Zeile je (Quelle, externe ID)", () => {
  assert.throws(() => db.prepare("INSERT INTO ticket_alerts (ticket_id, source, external_id, title, first_at, last_at) SELECT ticket_id, source, external_id, title, 0, 0 FROM ticket_alerts WHERE active = 1 LIMIT 1").run(), /UNIQUE/);
});

test("Dedupe: doppeltes firing zählt nur, resolved schreibt „Erholt um …“, erneutes firing „erneut ausgelöst (n×)“", async () => {
  const base = { source: "status", externalId: "monitor:7", customerCentralId: "cent-a", severity: "warning", title: "Website erreichbar?" };
  const first = await alert(base);
  assert.equal(first.data.action, "created");
  const id = first.data.ticket.id;
  assert.equal(db.prepare("SELECT priority FROM tickets WHERE id = ?").get(id).priority, "normal");

  const dup = await alert(base);
  assert.equal(dup.data.action, "duplicate");
  assert.equal(dup.data.ticket.id, id);
  assert.equal(comments(id).length, 0, "Wiederholung ohne Erholung schreibt keine Notiz");

  const rec = await alert({ ...base, state: "resolved", at: Date.parse("2026-09-26T12:30:00Z") });
  assert.equal(rec.data.action, "resolved");
  assert.match(comments(id)[0], /^Erholt um 26\.09\.2026, 14:30/);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(id).status, "neu", "Vorgabe: nicht automatisch lösen");
  assert.equal((await alert({ ...base, state: "resolved" })).data.action, "duplicate");

  const again = await alert(base);
  assert.equal(again.data.action, "refired");
  assert.equal(again.data.ticket.id, id);
  assert.match(comments(id)[1], /^Alarm erneut ausgelöst \(3×\)/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_alerts WHERE source = 'status' AND external_id = 'monitor:7'").get().n, 1);
});

test("resolved ohne offenes Ticket wird ignoriert", async () => {
  const r = await alert({ source: "status", externalId: "monitor:999", state: "resolved", title: "x" });
  assert.equal(r.data.action, "ignored");
  assert.equal(r.data.ticket, null);
});

test("Auto-Lösen: löst das Ticket bei Erholung, ein neuer Alarm danach gibt ein neues, verknüpftes Ticket", async () => {
  const cur = ALERTS.readSettings(db);
  assert.equal((await call("PUT", "/api/settings/alerts", { body: { ...cur, autoResolve: true } })).status, 200);
  const base = { source: "lookup", externalId: "watch:abc:expiry", customerCentralId: "cent-a", severity: "error", title: "Zertifikat läuft ab" };
  const first = await alert(base);
  assert.equal(db.prepare("SELECT priority FROM tickets WHERE id = ?").get(first.data.ticket.id).priority, "hoch");
  const rec = await alert({ ...base, state: "resolved" });
  assert.equal(rec.data.action, "resolved-ticket");
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(first.data.ticket.id).status, "geloest");

  const second = await alert(base);
  assert.equal(second.data.action, "created");
  assert.notEqual(second.data.ticket.id, first.data.ticket.id);
  const link = db.prepare("SELECT kind FROM ticket_links WHERE a_id = ? AND b_id = ?").get(second.data.ticket.id, first.data.ticket.id);
  assert.equal(link && link.kind, "bezug");
  const rows = db.prepare("SELECT active FROM ticket_alerts WHERE source = 'lookup' AND external_id = 'watch:abc:expiry' ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.active), [0, 1], "die alte Zeile tritt zurück");
  await call("PUT", "/api/settings/alerts", { body: { ...cur, autoResolve: false } });
});

test("Sturmschutz: über der Grenze landen weitere Alarme im Sammelticket des Kunden", async () => {
  const cur = ALERTS.readSettings(db);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, stormLimit: 2, stormWindowMin: 5 } });
  const mk = (n) => alert({ source: "doku-rmm", externalId: `rmm:storm:${n}`, customerCentralId: "cent-b", severity: "warning", title: `Alarm ${n}` });
  const a1 = await mk(1);
  const a2 = await mk(2);
  assert.equal(a1.data.action, "created");
  assert.equal(a2.data.action, "created");
  const a3 = await mk(3);
  assert.equal(a3.data.action, "grouped");
  const storm = db.prepare("SELECT * FROM tickets WHERE id = ?").get(a3.data.ticket.id);
  assert.match(storm.title, /^Alarmsturm bei Alarm Kunde B/);
  assert.equal(storm.customer_id, custB);
  const a4 = await mk(4);
  assert.equal(a4.data.action, "grouped");
  assert.equal(a4.data.ticket.id, storm.id, "derselbe Sammelticket");
  assert.equal(comments(storm.id).filter((c) => c.startsWith("Weiterer Alarm")).length, 2);
  // Erneut ausgelöst und Erholung eines gesammelten Alarms gehen ins Sammelticket.
  const r3 = await alert({ source: "doku-rmm", externalId: "rmm:storm:3", state: "resolved", title: "Alarm 3" });
  assert.equal(r3.data.action, "resolved");
  assert.equal(r3.data.ticket.id, storm.id);
  // Ein anderer Kunde (hier der Sammelkunde) ist vom Sturm bei B nicht betroffen.
  const other = await alert({ source: "doku-rmm", externalId: "rmm:other:1", title: "Anderer Kunde" });
  assert.equal(other.data.action, "created");
  const detail = await call("GET", `/api/tickets/${storm.id}`);
  assert.equal(detail.data.alerts.length, 2);
  assert.ok(detail.data.alerts.every((x) => x.grouped));
  assert.equal(storm.portal_hidden, 1, "auch das Sammelticket ist im Portal verborgen");

  // Nächstes Zeitfenster: die Zählung wäre wieder frei, aber das offene Sammelticket gewinnt.
  db.prepare("UPDATE ticket_alerts SET first_at = first_at - 3600000 WHERE ticket_id IN (?, ?, ?)").run(a1.data.ticket.id, a2.data.ticket.id, storm.id);
  const a5 = await mk(5);
  assert.equal(a5.data.action, "grouped");
  assert.equal(a5.data.ticket.id, storm.id);
  // Sammelticket erledigt → wieder Einzeltickets (Fenster ist leer).
  db.prepare("UPDATE tickets SET status = 'geloest' WHERE id = ?").run(storm.id);
  const a6 = await mk(6);
  assert.equal(a6.data.action, "created");
  assert.notEqual(a6.data.ticket.id, storm.id);
  await call("PUT", "/api/settings/alerts", { body: { ...cur } });
});

test("Sturmschutz beim Sammelkunden „Unzugeordnet“ zählt je Quelle", async () => {
  const cur = ALERTS.readSettings(db);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, stormLimit: 1, stormWindowMin: 5 } });
  db.prepare("UPDATE ticket_alerts SET first_at = 0").run();
  const l1 = await alert({ source: "lookup", externalId: "watch:u1:expiry", title: "L1" });
  const l2 = await alert({ source: "lookup", externalId: "watch:u2:expiry", title: "L2" });
  assert.equal(l1.data.action, "created");
  assert.equal(l2.data.action, "grouped");
  const s1 = await alert({ source: "status", externalId: "monitor:u1", title: "S1" });
  assert.equal(s1.data.action, "created", "ein Sturm aus lookup hält status nicht auf");
  await call("PUT", "/api/settings/alerts", { body: { ...cur } });
});

test("Einstellung „im Kundenportal zeigen“: neue Alarm-Tickets nicht verborgen", async () => {
  const cur = ALERTS.readSettings(db);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, portalVisible: true } });
  const r = await alert({ source: "status", externalId: "monitor:portal", customerCentralId: "cent-a", title: "Sichtbar" });
  assert.equal(db.prepare("SELECT portal_hidden FROM tickets WHERE id = ?").get(r.data.ticket.id).portal_hidden, 0);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, portalVisible: false } });
  assert.equal(ALERTS.readSettings(db).portalVisible, false);
});

test("Unbekannter oder fehlender Kunde → Sammelkunde „Unzugeordnet“, Gerät wird nicht übernommen", async () => {
  const r = await alert({ source: "doku-rmm", externalId: "rmm:unk:1", customerCentralId: "gibt-es-nicht", title: "Ohne Kunde", deviceRef: { deviceId: 5, name: "PC-5" } });
  assert.equal(r.data.action, "created");
  const t = db.prepare("SELECT t.*, c.name AS cname FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE t.id = ?").get(r.data.ticket.id);
  assert.equal(t.cname, "Unzugeordnet");
  assert.equal(t.device_ref_json, null);
  assert.match(t.description, /Kunde nicht zugeordnet \(Kennung gibt-es-nicht unbekannt\)/);
});

test("Einstellungen: lesen, prüfen, speichern", async () => {
  const s = await call("GET", "/api/settings");
  assert.equal(s.data.alerts.intake, true);
  assert.deepEqual(s.data.alerts.priorities, { critical: "kritisch", error: "hoch", warning: "normal", info: "niedrig" });
  assert.equal(s.data.alerts.autoResolve, false);
  assert.equal(s.data.alerts.portalVisible, false);
  assert.equal((await call("PUT", "/api/settings/alerts", { body: { ...s.data.alerts, portalVisible: "ja" } })).status, 400);
  const good = { priorities: { critical: "hoch", error: "hoch", warning: "normal", info: "niedrig" }, autoResolve: false, stormLimit: 10, stormWindowMin: 15 };
  assert.equal((await call("PUT", "/api/settings/alerts", { body: { ...good, stormLimit: 0 } })).status, 400);
  assert.equal((await call("PUT", "/api/settings/alerts", { body: { ...good, priorities: { ...good.priorities, info: "egal" } } })).status, 400);
  assert.equal((await call("PUT", "/api/settings/alerts", { body: { ...good, autoResolve: "ja" } })).status, 400);
  const ok = await call("PUT", "/api/settings/alerts", { body: good });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.alerts.stormLimit, 10);
  assert.equal(ALERTS.readSettings(db).priorities.critical, "hoch");
  // Kaputter gespeicherter Wert → Vorgabe statt Absturz.
  db.prepare("UPDATE settings SET value = '{kaputt' WHERE key = ?").run(ALERTS.SETTINGS_KEY);
  assert.equal(ALERTS.readSettings(db).stormLimit, 5);
});

// --- Re-Audit R1 (S4): Zustand unbekannt, Notiz, Rückkanal nach doku --------------------------------

test("N8: „stale“ ist keine Erholung — nur Notiz, kein Auto-Lösen; danach Erholung bzw. erneut ausgelöst wie gewohnt", async () => {
  const cur = ALERTS.readSettings(db);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, autoResolve: true } });
  try {
    const b = { source: "doku-rmm", externalId: "check:41:device:7", customerCentralId: "cent-a", severity: "error", title: "Platte voll" };
    const t = (await alert(b)).data.ticket.id;
    const st = await alert({ ...b, state: "stale" });
    assert.equal(st.data.action, "stale");
    assert.ok(!["geloest", "geschlossen"].includes(db.prepare("SELECT status FROM tickets WHERE id = ?").get(t).status), "nicht gelöst trotz „automatisch lösen“");
    assert.equal(db.prepare("SELECT state FROM ticket_alerts WHERE ticket_id = ?").get(t).state, "stale");
    assert.ok(comments(t).some((c) => /^Alarm ohne Erholung geschlossen um .*\nZustand unbekannt/.test(c)), comments(t).join(" | "));
    assert.equal((await alert({ ...b, state: "stale" })).data.action, "duplicate");
    // Kommt der Alarm wieder: erneut ausgelöst, dasselbe Ticket.
    const again = await alert(b);
    assert.equal(again.data.action, "refired");
    assert.equal(again.data.ticket.id, t);
    // Echte Erholung löst wie bisher.
    assert.equal((await alert({ ...b, state: "resolved" })).data.action, "resolved-ticket");
  } finally {
    await call("PUT", "/api/settings/alerts", { body: { ...cur, autoResolve: false } });
  }
});

test("N8: ein „stale“-Alarm hält das Ticket offen, auch wenn ein anderer Alarm desselben Tickets sich erholt", () => {
  const intake = ALERTS.createAlertIntake({
    db, createTicket: () => { throw new Error("nicht erwartet"); }, setStatus: () => { throw new Error("darf nicht lösen"); },
    addEvent: () => {}, unassignedCustomerId: () => custA, ticketLabel: (n) => `T-${n}`, ticketUrl: () => "",
  });
  const tid = db.prepare("SELECT id FROM tickets ORDER BY id DESC LIMIT 1").get().id;
  const now = Date.now();
  db.prepare(`INSERT INTO ticket_alerts (ticket_id, source, external_id, grouped, severity, title, state, fire_count, first_at, last_at)
              VALUES (?, 'doku-rmm', 'check:90:device:1', 0, 'error', 'A', 'stale', 1, ?, ?), (?, 'doku-rmm', 'check:91:device:1', 0, 'error', 'B', 'firing', 1, ?, ?)`)
    .run(tid, now, now, tid, now, now);
  db.prepare("UPDATE tickets SET status = 'offen' WHERE id = ?").run(tid);
  const cur = ALERTS.readSettings(db);
  ALERTS.writeSettings(db, { ...cur, autoResolve: true });
  try {
    const out = intake.handle({ source: "doku-rmm", externalId: "check:91:device:1", state: "resolved", title: "B", severity: "error" });
    assert.equal(out.action, "resolved");
  } finally {
    ALERTS.writeSettings(db, cur);
  }
});

test("Notiz des Senders: „Aufgelöst um …“ statt „Erholt“", async () => {
  const b = { source: "doku-rmm", externalId: "alert:4711", customerCentralId: "cent-a", title: "Dienst gestoppt" };
  const t = (await alert(b)).data.ticket.id;
  assert.equal((await alert({ ...b, state: "resolved", note: "x".repeat(501) })).status, 400);
  assert.equal((await alert({ ...b, state: "resolved", note: "Von Hand aufgelöst von anna: vor Ort erledigt" })).data.action, "resolved");
  assert.ok(comments(t).some((c) => /^Aufgelöst um .*\nVon Hand aufgelöst von anna: vor Ort erledigt$/.test(c)), comments(t).join(" | "));
});

test("N9 Rückkanal: Ticket von Hand gelöst → offene doku-Alarme an doku, Ergebnis als interne Notiz; Einstellung aus → nichts", async () => {
  const http = require("http");
  const got = [];
  let reply = { resolved: 1, skipped: [{ externalId: "site:1:0", title: "Standort offline", reason: "Standort offline: schließt von selbst" }] };
  const doku = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      got.push({ url: req.url, auth: req.headers["x-service-token"], body: JSON.parse(raw) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((r) => doku.listen(0, "127.0.0.1", r));
  process.env.DOKU_URL = `http://127.0.0.1:${doku.address().port}`;
  const waitFor = async (fn) => { for (let i = 0; i < 50; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
  const cur = ALERTS.readSettings(db);
  try {
    const mk = async (id) => (await alert({ source: "doku-rmm", externalId: id, customerCentralId: "cent-b", title: `Rückkanal ${id}` })).data.ticket.id;
    // Einstellung aus (seit W0-5 ist die Vorgabe AN, hier ausdrücklich abgeschaltet): kein Aufruf.
    await call("PUT", "/api/settings/alerts", { body: { ...cur, resolveSourceOnClose: false } });
    const off = await mk("alert:9001");
    assert.equal((await call("PATCH", `/api/tickets/${off}`, { body: { status: "geloest" } })).status, 200);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(got.length, 0);

    await call("PUT", "/api/settings/alerts", { body: { ...cur, resolveSourceOnClose: true } });
    assert.equal(ALERTS.readSettings(db).resolveSourceOnClose, true);
    const t = await mk("alert:9002");
    assert.equal((await call("PATCH", `/api/tickets/${t}`, { body: { status: "geloest" } })).status, 200);
    assert.ok(await waitFor(() => comments(t).some((c) => /in Dokumentation \(RMM\) aufgelöst/.test(c))), comments(t).join(" | "));
    assert.equal(got.length, 1);
    assert.equal(got[0].url, "/api/internal/rmm/alert-ticket-closed");
    assert.match(String(got[0].auth), /^v1\./);
    assert.deepEqual(got[0].body.externalIds, ["alert:9002"]);
    assert.equal(got[0].body.status, "geloest");
    assert.equal(got[0].body.actor, "a.schmidt");
    assert.match(got[0].body.ticketLabel, /\d/);
    const note = comments(t).find((c) => /in Dokumentation \(RMM\) aufgelöst/.test(c));
    assert.match(note, /1 Alarm\(e\) in Dokumentation \(RMM\) aufgelöst\.\nBleibt offen: Standort offline — Standort offline: schließt von selbst/);

    // doku nicht erreichbar → Notiz statt Fehler, Ticket bleibt gelöst.
    reply = null;
    doku.close();
    const t2 = await mk("alert:9003");
    assert.equal((await call("PATCH", `/api/tickets/${t2}`, { body: { status: "geschlossen" } })).status, 200);
    assert.ok(await waitFor(() => comments(t2).some((c) => /nicht aufgelöst/.test(c))), comments(t2).join(" | "));
  } finally {
    await call("PUT", "/api/settings/alerts", { body: { ...cur, resolveSourceOnClose: false } });
    delete process.env.DOKU_URL;
    doku.close();
  }
});
