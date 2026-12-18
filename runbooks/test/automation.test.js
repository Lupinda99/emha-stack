// Paket J (Ausbau-Runde 2026-09-24): Zeitpläne, Regeln Kategorie -> Vorlage, interne Endpunkte für
// tickets, und der Zeitplan-Job selbst (app.runDueSchedules — idempotent über schedule_runs).
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-automation-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
// Kein Dienst-Schlüssel für settings: die Benachrichtigung bei automatisch gestarteten
// Durchläufen bleibt in diesem Testlauf still (lib/notify.js centralEnabled() === false) — genau
// das wird unten mitgeprüft (der Job darf daran nie scheitern).

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let app;
let server;
let base;

function userHeaders({ username = "mmustermann", name = "Max Mustermann", groups = "admins|tool-runbooks" } = {}) {
  const enc = (v) => Buffer.from(v, "utf8").toString("latin1");
  return { "X-Authentik-Username": enc(username), "X-Authentik-Name": enc(name), "X-Authentik-Email": enc("max@example.com"), "X-Authentik-Groups": enc(groups) };
}
async function call(method, p, body, { auth = true, user } = {}) {
  const headers = { "content-type": "application/json", ...(auth ? { "X-Internal-Auth": "test" } : {}), ...userHeaders(user) };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function callInternal(method, p, body, secret = "central-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "central-secret" ? require("@emha/stack-core/service-auth-testkit").headers(/exercise|\/runs\/[^/?]+\/summary/.test(p) ? "emergency" : /\/rules|\/api\/internal\/runs(\?|$)|\/tickets\//.test(p) ? "tickets" : /offboarding|devices\/runs/.test(p) ? "doku" : "customers", "runbooks") : v ? { "X-Internal-Auth": v } : {});
  const headers = { "content-type": "application/json", ...authOf(secret) };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

before(async () => {
  app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let templateId;
let archivedTemplateId;
let customerAId;
let customerBId;
let inactiveCustomerId;
let customerACentral = "central-auto-a";

test("Vorbereitung: Vorlage, archivierte Vorlage, drei Kunden (einer inaktiv/Papierkorb)", async () => {
  const now = Date.now();
  const tpl = await call("POST", "/api/templates", { name: "Serverwartung", category: "Wartung", steps: [{ title: "Backup prüfen", required: true }] });
  templateId = tpl.data.id;
  const archived = await call("POST", "/api/templates", { name: "Alt", steps: [{ title: "x" }] });
  await call("PATCH", `/api/templates/${archived.data.id}/archive`, { archived: true });
  archivedTemplateId = archived.data.id;

  customerAId = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)").run("Kunde A GmbH", now, customerACentral).lastInsertRowid;
  customerBId = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)").run("Kunde B GmbH", now, "central-auto-b").lastInsertRowid;
  inactiveCustomerId = db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 0)").run("Kunde Papierkorb", now, "central-auto-c").lastInsertRowid;
});

// --- Zeitpläne (Oberfläche/API) -------------------------------------------------------------------
let scheduleId;

test("POST /api/templates/:id/schedules: 400 ohne Kunden/Takt, 201 mit gültigen Daten inkl. berechnetem nextRunAt", async () => {
  const bad = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "monatlich", dayOfMonth: 15, customerIds: [] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Kunde/);

  const badInterval = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "nie", dayOfMonth: 15, customerIds: [customerAId] });
  assert.equal(badInterval.status, 400);

  const r = await call("POST", `/api/templates/${templateId}/schedules`, {
    interval: "monatlich", dayOfMonth: 15, assignee: "mmustermann", assigneeKind: "user", customerIds: [customerAId, customerBId],
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.templateId, templateId);
  assert.equal(r.data.interval, "monatlich");
  assert.equal(r.data.active, true);
  assert.equal(r.data.customerIds.length, 2);
  assert.ok(r.data.nextRunAt > Date.now());
  scheduleId = r.data.id;
});

test("Archivierte Vorlage kann nicht geplant werden", async () => {
  const r = await call("POST", `/api/templates/${archivedTemplateId}/schedules`, { interval: "monatlich", dayOfMonth: 1, customerIds: [customerAId] });
  assert.equal(r.status, 400);
});

test("PATCH /api/schedules/:id: Pausieren allein (nur { active }) ändert nichts am Takt oder Termin", async () => {
  const prevState = (await call("GET", "/api/schedules")).data.schedules.find((s) => s.id === scheduleId);
  const r = await call("PATCH", `/api/schedules/${scheduleId}`, { active: false });
  assert.equal(r.status, 200);
  assert.equal(r.data.active, false);
  assert.equal(r.data.interval, prevState.interval);
  assert.equal(r.data.nextRunAt, prevState.nextRunAt, "reines Pausieren verschiebt den nächsten Termin nicht");
  // Wieder aktivieren für die folgenden Tests.
  await call("PATCH", `/api/schedules/${scheduleId}`, { active: true });
});

test("PATCH /api/schedules/:id: Takt ändern berechnet den Termin neu, unveränderter Takt lässt ihn stehen", async () => {
  const prevState = (await call("GET", "/api/schedules")).data.schedules.find((s) => s.id === scheduleId);
  const same = await call("PATCH", `/api/schedules/${scheduleId}`, { interval: "monatlich", dayOfMonth: 15 });
  assert.equal(same.data.nextRunAt, prevState.nextRunAt, "gleicher Takt -> Termin bleibt");
  const changed = await call("PATCH", `/api/schedules/${scheduleId}`, { interval: "woechentlich", weekday: 3 });
  assert.equal(changed.data.interval, "woechentlich");
  assert.notEqual(changed.data.nextRunAt, prevState.nextRunAt, "geänderter Takt -> Termin neu berechnet");
});

test("GET /api/templates/:id/schedules zeigt den Zeitplan mit Kundennamen", async () => {
  const r = await call("GET", `/api/templates/${templateId}/schedules`);
  assert.equal(r.status, 200);
  assert.equal(r.data.schedules.length, 1);
  assert.ok(r.data.schedules[0].customers.some((c) => c.name === "Kunde A GmbH"));
});

test("DELETE /api/schedules/:id entfernt den Zeitplan, spätere Läufe finden ihn nicht mehr", async () => {
  const r = await call("DELETE", `/api/schedules/${scheduleId}`);
  assert.equal(r.status, 200);
  const list = await call("GET", `/api/templates/${templateId}/schedules`);
  assert.equal(list.data.schedules.length, 0);
});

// --- Regeln Kategorie -> Vorlage ------------------------------------------------------------------
let ruleId;

test("POST /api/rules: 400 ohne Kategorie/Vorlage, 201 sonst; GET /api/internal/rules findet sie case-insensitiv", async () => {
  const bad = await call("POST", "/api/rules", { category: "" });
  assert.equal(bad.status, 400);

  const r = await call("POST", "/api/rules", { category: "Neuer Mitarbeiter", templateId });
  assert.equal(r.status, 201);
  ruleId = r.data.id;

  const noSecret = await callInternal("GET", "/api/internal/rules?category=Neuer%20Mitarbeiter", undefined, "falsch");
  assert.equal(noSecret.status, 404);

  const match = await callInternal("GET", "/api/internal/rules?category=neuer%20mitarbeiter");
  assert.equal(match.status, 200);
  assert.equal(match.data.templates.length, 1);
  assert.equal(match.data.templates[0].templateId, templateId);

  const noMatch = await callInternal("GET", "/api/internal/rules?category=Unbekannt");
  assert.equal(noMatch.data.templates.length, 0);
});

test("PATCH /api/rules/:id deaktiviert die Regel -> taucht in /api/internal/rules nicht mehr auf", async () => {
  await call("PATCH", `/api/rules/${ruleId}`, { active: false });
  const r = await callInternal("GET", "/api/internal/rules?category=Neuer%20Mitarbeiter");
  assert.equal(r.data.templates.length, 0);
  await call("PATCH", `/api/rules/${ruleId}`, { active: true });
});

// --- Interner Endpunkt: Durchlauf für ein Ticket anlegen ------------------------------------------
let ticketRunId;

test("POST /api/internal/runs: 404 ohne/mit falschem Secret, 400 ohne Vorlage/Ticket, 404 bei unbekanntem Kunden", async () => {
  const noSecret = await callInternal("POST", "/api/internal/runs", { templateId, ticket: { id: 1, number: "1001", url: "https://tickets.example.test/#/tickets/1" }, customerCentralId: customerACentral }, "");
  assert.equal(noSecret.status, 404);

  const noTemplate = await callInternal("POST", "/api/internal/runs", { ticket: { id: 1 }, customerCentralId: customerACentral });
  assert.equal(noTemplate.status, 400);

  const noTicket = await callInternal("POST", "/api/internal/runs", { templateId, customerCentralId: customerACentral });
  assert.equal(noTicket.status, 400);

  const unknownCustomer = await callInternal("POST", "/api/internal/runs", { templateId, ticket: { id: 1, number: "1001" }, customerCentralId: "unbekannt" });
  assert.equal(unknownCustomer.status, 404);
});

test("POST /api/internal/runs: legt einen Durchlauf an, ticketRef ist eine absolute URL (rendert automatisch als Link), source = ticket", async () => {
  const r = await callInternal("POST", "/api/internal/runs", {
    templateId,
    customerCentralId: customerACentral,
    ticket: { id: 42, number: "1042", title: "Neuer Mitarbeiter Musterfrau", url: "https://tickets.example.test/#/tickets/42" },
    requestedBy: "mmustermann",
  });
  assert.equal(r.status, 201);
  assert.ok(r.data.runId);
  assert.match(r.data.url, /\/#\/runs\/\d+\?customer=central-auto-a$/);
  ticketRunId = r.data.runId;

  const detail = await call("GET", `/api/runs/${ticketRunId}`);
  assert.equal(detail.data.source, "ticket");
  assert.equal(detail.data.ticketId, 42);
  assert.equal(detail.data.ticketRef, "https://tickets.example.test/#/tickets/42");
});

test("Archivierte Vorlage kann tickets nicht per internem Endpunkt starten", async () => {
  const r = await callInternal("POST", "/api/internal/runs", { templateId: archivedTemplateId, customerCentralId: customerACentral, ticket: { id: 2 } });
  assert.equal(r.status, 400);
});

test("GET /api/internal/tickets/:ticketId/runs: liefert den verknüpften Durchlauf mit Fortschritt, 404-Secret wie sonst", async () => {
  const noSecret = await callInternal("GET", "/api/internal/tickets/42/runs", undefined, "falsch");
  assert.equal(noSecret.status, 404);

  const r = await callInternal("GET", "/api/internal/tickets/42/runs");
  assert.equal(r.status, 200);
  assert.equal(r.data.runs.length, 1);
  assert.equal(r.data.runs[0].id, ticketRunId);
  assert.equal(r.data.runs[0].progress.total, 1);

  const none = await callInternal("GET", "/api/internal/tickets/999999/runs");
  assert.deepEqual(none.data, { runs: [] });
});

// --- Zeitplan-Job: idempotent, überspringt Papierkorb-Kunden -------------------------------------
test("app.runDueSchedules: legt je aktivem Kunden genau einen Durchlauf an, lässt Papierkorb-Kunden aus, ein zweiter Lauf für dieselbe Fälligkeit legt nichts doppelt an", async () => {
  const now = Date.now();
  const created = await call("POST", `/api/templates/${templateId}/schedules`, {
    interval: "woechentlich", weekday: 1, assignee: "tool-runbooks", assigneeKind: "group",
    customerIds: [customerAId, customerBId, inactiveCustomerId],
  });
  const schedRow = db.prepare("SELECT * FROM schedules WHERE id = ?").get(created.data.id);
  // Fälligkeit künstlich auf "jetzt" setzen, damit der Job sie sofort aufgreift (statt auf den
  // nächsten Montag zu warten).
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(now, schedRow.id);

  // app.runDueSchedules ist an der von createApp() zurückgegebenen App-Instanz registriert, nicht
  // am http.Server. server.listen() gibt den Server zurück, dessen `app` über Closure erreichbar
  // wäre -- hier stattdessen direkt über die REST-Schnittstelle prüfen, dass der Job lief: die Route
  // existiert nicht öffentlich, deshalb ruft dieser Test das Modul erneut über createApp() auf und
  // verifiziert stattdessen die Wirkung über die Datenbank (schedule_runs, runs).
  // (Siehe auch: internal-attention.test.js verifiziert Serverzustand ebenfalls über `db` direkt.)
  const countBefore = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE schedule_id = ?").get(schedRow.id).n;
  assert.equal(countBefore, 0);

  // app.runDueSchedules ist an der Express-App-Instanz registriert (server.js: app.runDueSchedules
  // = runDueSchedules), wie tickets es mit app.runMinuteJob macht — Tests rufen sie direkt auf,
  // statt auf den 15-Minuten-Timer zu warten (der ohnehin nur in start(), nicht in createApp() läuft).
  const started = await app.runDueSchedules(now);
  const startedForThisSchedule = started.filter((s) => s.templateName === "Serverwartung");
  assert.equal(startedForThisSchedule.length, 2, "zwei aktive Kunden, der Papierkorb-Kunde bleibt aus");

  const runsAfter = db.prepare("SELECT customer_id FROM runs WHERE schedule_id = ?").all(schedRow.id);
  assert.equal(runsAfter.length, 2);
  assert.ok(!runsAfter.some((r) => r.customer_id === inactiveCustomerId));
  assert.ok(runsAfter.some((r) => r.customer_id === customerAId));
  assert.ok(runsAfter.some((r) => r.customer_id === customerBId));

  // Zweiter Lauf für DIESELBE Fälligkeit (next_run_at wurde vom ersten Lauf bereits weitergeschaltet
  // -- hier künstlich wieder auf die alte Fälligkeit zurückgesetzt, um einen doppelten/verspäteten
  // Prozessstart zu simulieren): schedule_runs (UNIQUE schedule_id/customer_id/due_at) verhindert
  // einen zweiten Durchlauf für dieselben Kunden.
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(now, schedRow.id);
  const secondRun = await app.runDueSchedules(now);
  assert.equal(secondRun.filter((s) => s.templateName === "Serverwartung").length, 0, "schon gestartet -> kein zweiter Durchlauf für dieselbe Fälligkeit");
  const runsStill = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE schedule_id = ?").get(schedRow.id).n;
  assert.equal(runsStill, 2, "keine doppelten Durchläufe");

  const run = db.prepare("SELECT * FROM runs WHERE schedule_id = ? AND customer_id = ?").get(schedRow.id, customerAId);
  assert.equal(run.source, "schedule");
  // R1: eine Gruppe ist kein Benutzername — sie steht in assignee_group, assignee bleibt leer.
  assert.equal(run.assignee, "");
  assert.equal(run.assignee_group, "tool-runbooks");
  // R1: Frist = geplanter Termin + Vorgabe 7 Tage.
  assert.equal(run.due_at, now + 7 * 24 * 60 * 60 * 1000);
});

test("R1: Gruppen-Durchlauf erscheint unter „Meine Durchläufe“ für Mitglieder der Gruppe, nicht für andere", async () => {
  const member = await call("GET", "/api/dashboard", undefined, { user: { username: "gmitglied", name: "G Mitglied", groups: "tool-runbooks" } });
  assert.ok(member.data.mine.some((r) => r.assigneeGroup === "tool-runbooks"), "Gruppenmitglied sieht den Durchlauf");
  assert.ok(member.data.mine.every((r) => r.assigneeName === "Gruppe tool-runbooks" || r.assignee === "gmitglied"));
  const other = await call("GET", "/api/dashboard", undefined, { user: { username: "fremd", name: "Fremd", groups: "tool-doku" } });
  assert.ok(!other.data.mine.some((r) => r.assigneeGroup === "tool-runbooks"));
  const byGroup = member.data.byAssignee.find((a) => a.assignee === "group:tool-runbooks");
  assert.ok(byGroup, "Zuständigen-Übersicht führt die Gruppe als eigene Zeile");
  assert.equal(byGroup.assigneeName, "Gruppe tool-runbooks");
  const filtered = await call("GET", "/api/runs?assignee=group:tool-runbooks");
  assert.ok(filtered.data.runs.length >= 2);
});

test("R1: Frist je Zeitplan einstellbar, Zeitplan-Durchlauf wird überfällig und landet in der Attention-Liste", async () => {
  const bad = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "monatlich", dayOfMonth: 3, dueDays: 0, customerIds: [customerBId] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Frist/);
  const created = await call("POST", `/api/templates/${templateId}/schedules`, {
    interval: "monatlich", dayOfMonth: 3, dueDays: 2, assignee: "mmustermann", assigneeKind: "user", customerIds: [customerBId],
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.dueDays, 2);
  assert.equal(created.data.skipIfOpen, true, "Stapelschutz ist Vorgabe");
  const past = Date.now() - 5 * 24 * 60 * 60 * 1000;
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(past, created.data.id);
  const started = await app.runDueSchedules(Date.now());
  const mine = started.find((s) => s.customerName === "Kunde B GmbH" && s.assignee === "mmustermann");
  assert.ok(mine, "Durchlauf gestartet");
  const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(mine.runId);
  assert.equal(run.due_at, past + 2 * 24 * 60 * 60 * 1000);
  assert.equal(run.assignee, "mmustermann");
  const att = await callInternal("GET", "/api/internal/attention");
  const item = att.data.items.find((i) => i.id === `runbooks:run-overdue-${run.id}`);
  assert.ok(item, "überfälliger Zeitplan-Durchlauf erscheint in der Attention-Liste");
  assert.equal(item.owner, "mmustermann");
  // Gruppen-Durchläufe: owner leer, ownerName nennt die Gruppe.
  db.prepare("UPDATE runs SET due_at = ? WHERE assignee_group = 'tool-runbooks' AND status = 'offen'").run(Date.now() - 1000);
  const att2 = await callInternal("GET", "/api/internal/attention");
  const groupItem = att2.data.items.find((i) => i.ownerName === "Gruppe tool-runbooks");
  assert.ok(groupItem);
  assert.equal(groupItem.owner, null);
});

test("R1: Stapelschutz — kein zweiter Durchlauf, solange der vorige offen ist; Übersprung protokolliert und als Hinweis gemeldet", async () => {
  const created = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "woechentlich", weekday: 3, customerIds: [customerAId] });
  const schedId = created.data.id;
  const t1 = Date.now() - 14 * 24 * 60 * 60 * 1000;
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(t1, schedId);
  await app.runDueSchedules(t1);
  const first = db.prepare("SELECT * FROM runs WHERE schedule_id = ?").all(schedId);
  assert.equal(first.length, 1);

  const t2 = t1 + 7 * 24 * 60 * 60 * 1000;
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(t2, schedId);
  const second = await app.runDueSchedules(t2);
  assert.equal(second.filter((s) => s.runId && db.prepare("SELECT schedule_id FROM runs WHERE id = ?").get(s.runId).schedule_id === schedId).length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE schedule_id = ?").get(schedId).n, 1, "kein gestapelter Durchlauf");
  const claim = db.prepare("SELECT * FROM schedule_runs WHERE schedule_id = ? AND due_at = ?").get(schedId, t2);
  assert.equal(claim.skipped_open_run_id, first[0].id, "Termin beansprucht und als übersprungen markiert");
  const log = db.prepare("SELECT * FROM audit_log WHERE action = 'schedule_skipped' AND entity_id = ?").get(schedId);
  assert.equal(log.run_id, first[0].id);

  const att = await callInternal("GET", "/api/internal/attention");
  const hint = att.data.items.find((i) => i.id === `runbooks:schedule-skipped-${schedId}-${customerAId}`);
  assert.ok(hint);
  assert.equal(hint.severity, "warning");
  assert.match(hint.problem, /Vorheriger Durchlauf noch offen/);
  const list = await call("GET", `/api/templates/${templateId}/schedules`);
  assert.equal(list.data.schedules.find((s) => s.id === schedId).skipped.length, 1);

  // Ohne Stapelschutz entsteht der nächste Durchlauf trotzdem.
  const off = await call("PATCH", `/api/schedules/${schedId}`, { skipIfOpen: false });
  assert.equal(off.data.skipIfOpen, false);
  const t3 = t2 + 7 * 24 * 60 * 60 * 1000;
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(t3, schedId);
  await app.runDueSchedules(t3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE schedule_id = ?").get(schedId).n, 2);
  // Zeitplan-Änderung steht im Protokoll der Automatisierung.
  const auditLog = await call("GET", "/api/audit-log");
  assert.ok(auditLog.data.events.some((e) => e.action === "schedule_updated" && e.entityId === schedId && e.after.skipIfOpen === false));
  assert.ok(auditLog.data.events.filter((e) => e.entity === "schedule" && e.entityId === schedId).every((e) => typeof e.entityName === "string" && e.entityName.length > 0), "Protokoll nennt die Vorlage beim Namen (Nachlauf W3)");
  const denied = await call("GET", "/api/audit-log", undefined, { user: { username: "normal", name: "Normal", groups: "tool-runbooks" } });
  assert.equal(denied.status, 403, "Protokoll der Automatisierung nur für Administratoren");
});

test("app.runDueSchedules: fehlt SETTINGS_INTERNAL_SECRET, bleibt die Benachrichtigung aus, der Job schlägt deswegen nicht fehl", async () => {
  assert.equal(process.env.SETTINGS_INTERNAL_SECRET, undefined);
  const { notifyAutoStart } = require("../lib/notify");
  const result = await notifyAutoStart({ templateName: "T", customerName: "K", runId: 1, runUrl: "https://x", assignee: "", assigneeKind: "user" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "kein-secret");
});

test("app.runDueSchedules: eine archivierte Vorlage wird übersprungen, der Zeitplan aber trotzdem weitergeschaltet (kein ewiges Nachholen)", async () => {
  const now = Date.now();
  const created = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "monatlich", dayOfMonth: 1, customerIds: [customerAId] });
  const schedId = created.data.id;
  // Vorlage danach archivieren -- der Zeitplan existiert weiter, verweist aber auf eine tote Vorlage.
  await call("PATCH", `/api/templates/${templateId}/archive`, { archived: true });
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(now, schedId);
  const nextBefore = db.prepare("SELECT next_run_at FROM schedules WHERE id = ?").get(schedId).next_run_at;
  await app.runDueSchedules(now);
  const nextAfter = db.prepare("SELECT next_run_at FROM schedules WHERE id = ?").get(schedId).next_run_at;
  assert.ok(nextAfter > nextBefore, "auch bei archivierter Vorlage schaltet der Zeitplan weiter");
  await call("PATCH", `/api/templates/${templateId}/archive`, { archived: false });
});

test("app.runDueSchedules: 'monatlich am 31.' übersteht mehrere Läufe, ohne den Zieltag auf den geklemmten Vormonat zu verlieren", async () => {
  // Regressionstest: runDueSchedules() reicht die rohe DB-Zeile (snake_case day_of_month) an
  // schedule.catchUp()/advance() weiter -- ohne die camelCase-Umbenennung in server.js läse
  // advance() dort dayOfMonth als NaN und fiele auf den AKTUELLEN Tag des Datums zurück, aus dem
  // heraus geschaltet wird. Für den 31. würde das nach dem Februar-Sprung (auf den 28. geklemmt)
  // den ursprünglich gewünschten 31. dauerhaft "vergessen" -- der März stünde dann fälschlich auf
  // dem 28. statt dem 31.
  const created = await call("POST", `/api/templates/${templateId}/schedules`, { interval: "monatlich", dayOfMonth: 31, customerIds: [customerAId] });
  const schedId = created.data.id;
  // Auf den 31. Januar 2026 (00:05 UTC) verankern, damit der nächste Sprung auf Februar (28 Tage,
  // Klemmung) fällt und der übernächste bereits die Regression zeigen würde.
  const jan31 = Date.UTC(2026, 0, 31, 5, 0, 0);
  db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(jan31, schedId);

  await app.runDueSchedules(jan31); // Januar-Lauf -> schaltet auf Februar (geklemmt: 28.)
  const afterJan = db.prepare("SELECT next_run_at FROM schedules WHERE id = ?").get(schedId).next_run_at;
  assert.equal(new Date(afterJan).toISOString().slice(0, 10), "2026-02-28");

  await app.runDueSchedules(afterJan); // Februar-Lauf -> muss auf den 31. März zurückfinden
  const afterFeb = db.prepare("SELECT next_run_at FROM schedules WHERE id = ?").get(schedId).next_run_at;
  assert.equal(new Date(afterFeb).toISOString().slice(0, 10), "2026-03-31", "der ursprüngliche Zieltag (31.) darf nicht auf den geklemmten 28. einrasten");
});
