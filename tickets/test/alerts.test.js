// Alarm → Ticket (Paket alarm-ticket): POST /api/internal/alerts mit eigenem Geheimnis, Dedupe je
// (Quelle, externe ID), „erneut ausgelöst", Erholung, Auto-Lösen, Sturmschutz/Sammelticket,
// Einstellungen und die Anzeige in der Ticketakte.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-alerts-"));
process.env.INTERNAL_SECRET = "test";
process.env.TICKETS_ALERTS_SECRET = "alerts-test-secret";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ALERTS = require("../lib/alerts");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
const ALERT_AUTH = { "X-Internal-Auth": "alerts-test-secret" };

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
const alert = (body) => call("POST", "/api/internal/alerts", { body, headers: ALERT_AUTH });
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
  assert.match(t.description, /Zum Alarm: https:\/\/doku\.example\.test/);
  assert.ok(db.prepare("SELECT 1 FROM categories WHERE name = 'Alarm'").get(), "Kategorie beim ersten Alarm angelegt");

  const detail = await call("GET", `/api/tickets/${t.id}`);
  assert.equal(detail.data.alerts.length, 1);
  assert.equal(detail.data.alerts[0].sourceLabel, "RMM (doku)");
  assert.equal(detail.data.alerts[0].state, "firing");
  assert.equal(detail.data.alerts[0].url, "https://doku.example.test/#/rmm/alarme?alert=11");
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
  await call("PUT", "/api/settings/alerts", { body: { ...cur } });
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
