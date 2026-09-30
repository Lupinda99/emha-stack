// Workflow-Automationen (Migration 41, lib/automations.js): Bedingungsgruppen (UND/ODER), Schrittlisten,
// neue Auslöser, Schleifenschutz, verzögerte Schritte, Protokoll und der Probelauf.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-workflow-"));
process.env.INTERNAL_SECRET = "test";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_IMAP_HOST;

const AU = require("../lib/automations");
const V = require("../lib/validate");
const mail = require("../lib/mail");
const { createApp } = require("../server");
const { getDb, MIGRATIONS } = require("../lib/db");

const sent = [];
mail.setTransportFactory(() => ({
  sendMail: async (message) => {
    sent.push(message);
    return { messageId: `<wf-${sent.length}@example>` };
  },
}));

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PUBLIC = { "X-Internal-Auth": "test" };
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let app;
let server;
let base;
let customerId;
let otherCustomerId;
let teamId;
let tagId;
let templateId;
const db = () => getDb();

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  tagId = (await call("POST", "/api/tags", { body: { name: "Workflow", color: "rot" } })).data.id;
  teamId = (await call("POST", "/api/teams", { body: { name: "Notdienst", members: ["b.keller"] } })).data.id;
  templateId = (await call("POST", "/api/text-templates", { body: { kind: "reply", title: "Eingang", body: "Guten Tag {melder}, wir kümmern uns um {ticket} für {kunde}. {ich}" } })).data.id;
});
after(async () => {
  await app.settleFollowUps();
  server.close();
});

const ticket = (over = {}) => ({ id: 1, number: 1001, customer_id: 5, contract_id: null, team_id: null, title: "Drucker streikt", description: "Seit heute früh kein Ausdruck", category: "Störung", priority: "normal", source: "email", status: "offen", assignee: null, created_at: 0, updated_at: 0, ...over });
const rule = (trigger, groups, steps = [{ type: "note", text: "x" }], extra = {}) => ({ id: 1, name: "R", trigger, active: true, conditions: { v: 2, groups, once: false, ...extra }, actions: { v: 2, steps } });
const FLOW_CONSTS = { PRIORITIES: V.PRIORITIES, STATUSES: V.STATUSES, SOURCES: V.SOURCES };
const validRule = (over) => V.validateAutomation({ name: "Regel", trigger: "geaendert", conditions: { v: 2, groups: [] }, actions: { v: 2, steps: [{ type: "note", text: "Hallo" }] }, ...over });

async function newTicket(over = {}) {
  const r = await call("POST", "/api/tickets", { body: { customerId, title: `Ticket ${Math.random()}`, ...over } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
async function getTicket(id) {
  return (await call("GET", `/api/tickets/${id}`)).data;
}
async function makeRule(body) {
  const r = await call("POST", "/api/automations", { body: { active: true, ...body } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
const dropRules = () => db().prepare("DELETE FROM automations").run();

// --- Auswertung UND / ODER ------------------------------------------------------------------------

test("Gruppen: innerhalb UND, zwischen den Gruppen ODER; keine Gruppe trifft alles", () => {
  const groups = [
    [{ type: "priority", value: "hoch" }, { type: "source", value: "email" }],
    [{ type: "customer", customerId: 9 }],
  ];
  const r = rule("anlage", groups);
  assert.equal(AU.matches(r, ticket({ priority: "hoch", source: "email" })), true, "Gruppe 1 vollständig");
  assert.equal(AU.matches(r, ticket({ priority: "hoch", source: "portal" })), false, "Gruppe 1 nur halb, Kunde passt nicht");
  assert.equal(AU.matches(r, ticket({ priority: "normal", customer_id: 9 })), true, "Gruppe 2 allein reicht");
  assert.equal(AU.matches(rule("anlage", []), ticket()), true);
  assert.equal(AU.matches(rule("anlage", [[]]), ticket()), true, "eine leere Gruppe schränkt nicht ein");
  const detail = AU.evaluate(r, ticket({ priority: "hoch", source: "portal" }));
  assert.deepEqual(detail.groups.map((g) => g.ok), [false, false]);
  assert.deepEqual(detail.groups[0].conditions.map((c) => c.ok), [true, false]);
});

test("Bedingungstypen: Kunde, Vertrag, Kategorie, Priorität, Gruppe, Quelle, Text, NICHT", () => {
  const t = ticket({ contract_id: 3, team_id: 4 });
  const one = (c, ctx) => AU.matches(rule("anlage", [[c]]), t, ctx);
  assert.equal(one({ type: "customer", customerId: 5 }), true);
  assert.equal(one({ type: "contract", mode: "vorhanden" }), true);
  assert.equal(one({ type: "contract", mode: "keiner" }), false);
  assert.equal(one({ type: "contract", mode: "art", kind: "flatrate" }, { contract: { kind: "flatrate" } }), true);
  assert.equal(one({ type: "contract", mode: "art", kind: "stundenpaket" }, { contract: { kind: "flatrate" } }), false);
  assert.equal(AU.matches(rule("anlage", [[{ type: "contract", mode: "keiner" }]]), ticket()), true);
  assert.equal(one({ type: "category", value: " störung " }), true);
  assert.equal(one({ type: "team", teamId: 4 }), true);
  assert.equal(one({ type: "team", teamId: 0 }), false, "teamId 0 = ohne Gruppe");
  assert.equal(AU.matches(rule("anlage", [[{ type: "team", teamId: 0 }]]), ticket()), true);
  assert.equal(one({ type: "source", value: "email" }), true);
  assert.equal(one({ type: "text", field: "betreff", contains: "DRUCKER" }), true);
  assert.equal(one({ type: "text", field: "betreff", contains: "früh" }), false, "steht nur im Text");
  assert.equal(one({ type: "text", field: "text", contains: "früh" }), true);
  assert.equal(one({ type: "text", field: "beides", contains: "Ausdruck" }), true);
  assert.equal(one({ type: "text", field: "text", contains: "Kaffee" }, { commentBody: "Der Kaffee ist alle" }), true, "Text schließt den Kundenkommentar ein");
  assert.equal(one({ type: "priority", value: "normal", not: true }), false);
  assert.equal(one({ type: "priority", value: "hoch", not: true }), true);
});

test("Zeitbedingungen: Status seit x Stunden, SLA knapp/gerissen, Geschäftszeit und Wochentag", () => {
  const now = Date.UTC(2026, 8, 30, 10, 0, 0); // Mittwoch, 12:00 Berlin (Sommerzeit)
  const since = (hours) => ({ statusSince: now - hours * HOUR, now });
  const cond = { type: "status_since", status: "offen", hours: 4 };
  assert.equal(AU.matches(rule("zeit", [[cond]]), ticket(), since(5)), true);
  assert.equal(AU.matches(rule("zeit", [[cond]]), ticket(), since(3)), false);
  assert.equal(AU.matches(rule("zeit", [[cond]]), ticket({ status: "neu" }), since(9)), false, "anderer Status");
  const slaOf = (worst, paused) => ({ now, sla: { worst, paused } });
  assert.equal(AU.matches(rule("zeit", [[{ type: "sla", state: "knapp" }]]), ticket(), slaOf("bald_faellig")), true);
  assert.equal(AU.matches(rule("zeit", [[{ type: "sla", state: "knapp" }]]), ticket(), slaOf("ok")), false);
  assert.equal(AU.matches(rule("zeit", [[{ type: "sla", state: "gerissen" }]]), ticket(), slaOf("verletzt")), true);
  assert.equal(AU.matches(rule("zeit", [[{ type: "sla", state: "gerissen" }]]), ticket(), slaOf("verletzt", true)), false, "pausiert zählt nicht");
  const inBiz = (when, at, weekdays = []) => AU.matches(rule("zeit", [[{ type: "time", when, weekdays }]]), ticket(), { now: at });
  assert.equal(inBiz("geschaeftszeit", now), true, "Mittwoch 12 Uhr");
  assert.equal(inBiz("ausserhalb", now), false);
  assert.equal(inBiz("geschaeftszeit", Date.UTC(2026, 8, 30, 20, 0, 0)), false, "Mittwoch 22 Uhr");
  assert.equal(inBiz("ausserhalb", Date.UTC(2026, 9, 3, 10, 0, 0)), true, "Samstag");
  assert.equal(inBiz("", now, [3]), true, "nur Wochentag Mittwoch");
  assert.equal(inBiz("", now, [1, 2]), false);
  assert.equal(inBiz("geschaeftszeit", now, [4]), false, "Geschäftszeit UND Donnerstag");
});

// --- Migration ------------------------------------------------------------------------------------

test("Migration: alte Einzelbedingung wird eine Gruppe, alte Aktionen werden Schritte — Verhalten gleich", () => {
  const legacyC = { customerId: 5, category: "Störung", priority: "normal", source: "email", days: 7 };
  const legacyA = { assignee: "a.schmidt", priority: "hoch", addTags: [7, 8], comment: "Notiz" };
  const moved = AU.migrateStored("inaktiv", JSON.stringify(legacyC), JSON.stringify(legacyA));
  const c = JSON.parse(moved.conditionsJson);
  const a = JSON.parse(moved.actionsJson);
  assert.equal(c.v, 2);
  assert.equal(c.groups.length, 1, "eine Gruppe");
  assert.deepEqual(c.groups[0].map((x) => x.type), ["customer", "category", "priority", "source"]);
  assert.equal(c.days, 7);
  assert.equal(c.once, true, "zeitgesteuert: einmal je Ticket");
  assert.deepEqual(a.steps.map((s) => s.type), ["assignee", "priority", "tag", "tag", "note"], "Reihenfolge wie bisher");
  // Auswertung vor und nach dem Umschreiben ist dieselbe.
  const oldRule = { trigger: "inaktiv", conditions: legacyC, actions: legacyA };
  const newRule = { trigger: "inaktiv", conditions: c, actions: a };
  const now = 100 * DAY;
  for (const t of [ticket({ updated_at: now - 8 * DAY }), ticket({ updated_at: now - 1 * DAY }), ticket({ updated_at: 0, priority: "hoch" }), ticket({ updated_at: 0, customer_id: 6 })]) {
    assert.equal(AU.matches(newRule, t, { now }), AU.matches(oldRule, t, { now }));
  }
  assert.deepEqual(AU.flowOf(oldRule), AU.flowOf(newRule));
  assert.equal(AU.migrateStored("inaktiv", moved.conditionsJson, moved.actionsJson), null, "zweiter Lauf ändert nichts");
  assert.equal(AU.migrateStored("rmm_offline", "{}", "{}"), null, "RMM-Regeln bleiben");
  const empty = AU.migrateStored("anlage", "{}", '{"priority":"hoch"}');
  assert.deepEqual(JSON.parse(empty.conditionsJson).groups, [], "keine Bedingung = keine Gruppe");
});

test("Migration 41 auf der Datenbank: schreibt alte Zeilen um, lässt RMM-Regeln und das Gedächtnis in Ruhe", async () => {
  const d = db();
  const m41 = MIGRATIONS.find((m) => m.version === 41);
  assert.ok(m41);
  dropRules();
  const ins = d.prepare('INSERT INTO automations (name, "trigger", conditions_json, actions_json, active, created_at) VALUES (?, ?, ?, ?, 1, 1)');
  const legacyId = ins.run("Alt", "anlage", '{"source":"formular"}', '{"assignee":"b.keller","comment":"Hallo"}').lastInsertRowid;
  const rmmId = ins.run("Gerät", "rmm_offline", '{"minutes":20}', '{"priority":"kritisch"}').lastInsertRowid;
  const t = { id: await newTicket() };
  d.prepare("INSERT OR REPLACE INTO automation_runs (automation_id, ticket_id, run_at) VALUES (?, ?, 1)").run(legacyId, t.id);
  m41.up(d);
  const row = d.prepare("SELECT * FROM automations WHERE id = ?").get(legacyId);
  assert.equal(JSON.parse(row.conditions_json).v, 2);
  assert.deepEqual(JSON.parse(row.actions_json).steps.map((s) => s.type), ["assignee", "note"]);
  assert.equal(d.prepare("SELECT conditions_json FROM automations WHERE id = ?").get(rmmId).conditions_json, '{"minutes":20}');
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(legacyId).n, 1, "Gedächtnis bleibt");
  const before = d.prepare("SELECT conditions_json, actions_json FROM automations WHERE id = ?").get(legacyId);
  m41.up(d);
  assert.deepEqual(d.prepare("SELECT conditions_json, actions_json FROM automations WHERE id = ?").get(legacyId), before, "idempotent");
  dropRules();
});

test("Alte Regel unverändert speichern lässt das Gedächtnis stehen, echte Änderung leert es", async () => {
  dropRules();
  const d = db();
  const id = d.prepare('INSERT INTO automations (name, "trigger", conditions_json, actions_json, active, created_at) VALUES (?, ?, ?, ?, 1, 1)')
    .run("Alt liegen", "inaktiv", '{"days":14}', '{"priority":"hoch"}').lastInsertRowid;
  const t = { id: await newTicket() };
  d.prepare("INSERT OR REPLACE INTO automation_runs (automation_id, ticket_id, run_at) VALUES (?, ?, 1)").run(id, t.id);
  const same = await call("PUT", `/api/automations/${id}`, { body: { name: "Alt liegen", trigger: "inaktiv", conditions: { days: 14 }, actions: { priority: "hoch" }, active: true } });
  assert.equal(same.status, 200);
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(id).n, 1, "gleicher Inhalt, alte Form → nichts vergessen");
  const auto = await call("PUT", `/api/automations/${id}`, { body: { name: "Alt liegen", trigger: "inaktiv", conditions: { days: 30 }, actions: { priority: "hoch" }, active: true }, headers: { ...AUTH, "X-Autosave": "1" } });
  assert.equal(auto.status, 200);
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(id).n, 1, "Autosave einer AKTIVEN Regel leert nichts");
  const final = await call("PUT", `/api/automations/${id}`, { body: { name: "Alt liegen", trigger: "inaktiv", conditions: { days: 45 }, actions: { priority: "hoch" }, active: true } });
  assert.equal(final.status, 200);
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(id).n, 0, "„Fertig“ mit neuem Inhalt leert das Gedächtnis");
  dropRules();
});

// --- Prüfschritt ----------------------------------------------------------------------------------

test("Validierung: Antwort an den Kunden nur ausdrücklich, Wartezeit nie zuletzt, Grenzen, alte Form", () => {
  assert.equal(validRule().error, undefined);
  const withSteps = (steps, extra = {}) => validRule({ actions: { v: 2, steps }, ...extra });
  assert.match(withSteps([{ type: "reply", templateId: 1 }]).error, /ausdrücklich/);
  assert.match(withSteps([{ type: "reply", templateId: 1, toCustomer: "ja" }]).error, /ausdrücklich/);
  assert.equal(withSteps([{ type: "reply", templateId: 1, toCustomer: true }]).error, undefined);
  assert.match(withSteps([{ type: "note", text: "a" }, { type: "wait", minutes: 10 }]).error, /Wartezeit/);
  assert.match(withSteps([{ type: "wait", minutes: 10 }]).error, /Mindestens eine Aktion/);
  assert.match(withSteps([{ type: "wait", minutes: 0 }, { type: "note", text: "a" }]).error, /Wartezeit/);
  assert.match(withSteps([]).error, /Mindestens eine Aktion/);
  assert.match(withSteps([{ type: "flug" }]).error, /unbekannte Art/);
  assert.match(validRule({ conditions: { v: 2, groups: [[{ type: "text", field: "betreff", contains: "" }]] } }).error, /Suchtext/);
  assert.match(validRule({ conditions: { v: 2, groups: [[{ type: "sla", state: "rosa" }]] } }).error, /SLA/);
  assert.match(validRule({ conditions: { v: 2, groups: [[{ type: "time" }]] } }).error, /Geschäftszeit oder Wochentage/);
  assert.match(validRule({ conditions: { v: 2, groups: Array.from({ length: 9 }, () => [{ type: "sla", state: "knapp" }]) } }).error, /Höchstens 8/);
  assert.match(validRule({ trigger: "inaktiv" }).error, /Tage/);
  const legacy = V.validateAutomation({ name: "Alt", trigger: "anlage", conditions: { source: "formular" }, actions: { assignee: "b.keller" } });
  assert.equal(legacy.value.conditions.v, 2, "alte Form wird beim Speichern umgewandelt");
  assert.deepEqual(legacy.value.actions.steps, [{ type: "assignee", username: "b.keller" }]);
  const zeit = validRule({ trigger: "zeit", conditions: { v: 2, groups: [], once: false } });
  assert.equal(zeit.value.flow.once, true, "zeitgesteuerte Regeln laufen je Ticket höchstens einmal");
  assert.ok(FLOW_CONSTS.PRIORITIES.length);
});

// --- Ausführung: Auslöser, Schritte, Schleifenschutz ----------------------------------------------

test("Bei Änderung: ODER-Gruppen, mehrere Schritte in Reihenfolge, Protokoll und Verlauf", async () => {
  dropRules();
  const ruleId = await makeRule({
    name: "Kritisch oder Notdienst",
    trigger: "geaendert",
    conditions: { v: 2, groups: [[{ type: "priority", value: "kritisch" }], [{ type: "category", value: "Notfall" }, { type: "source", value: "intern" }]], once: true },
    actions: { v: 2, steps: [
      { type: "team", teamId },
      { type: "assignee", username: "b.keller" },
      { type: "category", value: "Eskaliert" },
      { type: "tag", tagId },
      { type: "note", text: "Automatisch eskaliert." },
      { type: "watcher", username: "c.watch" },
      { type: "status", value: "offen" },
      { type: "notify", username: "a.schmidt" },
    ] },
  });
  const id = await newTicket({ category: "Sonstiges" });
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "hoch" } });
  assert.equal((await getTicket(id)).assignee, null, "keine Gruppe trifft");
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "kritisch" } });
  const t = await getTicket(id);
  assert.equal(t.teamId, teamId);
  assert.equal(t.assignee, "b.keller");
  assert.equal(t.category, "Eskaliert");
  assert.equal(t.tags.length, 1);
  assert.equal(t.status, "offen");
  assert.ok(t.comments.some((c) => c.internal && c.body === "Automatisch eskaliert."));
  assert.ok(db().prepare("SELECT 1 FROM ticket_watchers WHERE ticket_id = ? AND username = 'c.watch'").get(id), "Beobachter ergänzt");
  assert.ok(db().prepare("SELECT 1 FROM notifications WHERE ticket_id = ? AND username = 'a.schmidt' AND kind = 'automation'").get(id), "Benachrichtigung");
  const ev = t.events.filter((e) => e.kind === "automation");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].payload.ergebnis, "ausgefuehrt");
  assert.ok(ev[0].payload.schritte.some((s) => /Gruppe setzen auf „Notdienst“/.test(s)));
  // Einmal je Ticket: eine weitere Änderung löst nichts mehr aus.
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "normal" } });
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "kritisch" } });
  assert.equal((await getTicket(id)).comments.filter((c) => c.body === "Automatisch eskaliert.").length, 1);
  // Protokoll der Regel.
  const log = (await call("GET", `/api/automations/${ruleId}/log`)).data;
  assert.equal(log.log.length, 1);
  assert.equal(log.log[0].outcome, "ausgefuehrt");
  assert.match(log.log[0].ticketLabel, /^T-/);
  assert.ok(log.log[0].details.length >= 8);
  const list = (await call("GET", "/api/automations")).data.automations.find((r) => r.id === ruleId);
  assert.equal(list.lastOutcome, "ausgefuehrt");
  assert.equal(list.flow.groups.length, 2);
  assert.match(list.summary, /oder/);
  dropRules();
});

test("Schleifenschutz: Änderungen durch eine Regel lösen keine Regel erneut aus", async () => {
  dropRules();
  // Regel A setzt die Priorität auf hoch, Regel B (Bei Änderung, jede Änderung) schreibt eine Notiz.
  const a = await makeRule({ name: "A", trigger: "geaendert", conditions: { v: 2, groups: [[{ type: "priority", value: "kritisch" }]], once: false }, actions: { v: 2, steps: [{ type: "priority", value: "hoch" }] } });
  await makeRule({ name: "B", trigger: "geaendert", conditions: { v: 2, groups: [], once: false }, actions: { v: 2, steps: [{ type: "note", text: "Änderung bemerkt" }] } });
  const id = await newTicket();
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "kritisch" } });
  const t = await getTicket(id);
  assert.equal(t.priority, "hoch", "Regel A hat gegriffen");
  // B lief genau einmal in derselben Runde — A's Prioritätswechsel hat KEINE zweite Runde gestartet.
  assert.equal(t.comments.filter((c) => c.body === "Änderung bemerkt").length, 1);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM automation_log WHERE automation_id = ?").get(a).n, 1);
  // Während eine Regel läuft, startet nichts eine weitere.
  assert.deepEqual(app.runMinuteJob ? (await app.runMinuteJob()).delayedAutomations : [], []);
  dropRules();
});

test("Rate-Bremse: höchstens 3 Ausführungen je Regel und Ticket in einer Stunde, Bremse steht im Protokoll und im Verlauf", async () => {
  dropRules();
  const ruleId = await makeRule({ name: "Dauernotiz", trigger: "geaendert", conditions: { v: 2, groups: [], once: false }, actions: { v: 2, steps: [{ type: "note", text: "Ping" }] } });
  const id = await newTicket();
  for (let i = 0; i < 6; i++) await call("PATCH", `/api/tickets/${id}`, { body: { priority: i % 2 ? "normal" : "hoch" } });
  const t = await getTicket(id);
  assert.equal(t.comments.filter((c) => c.body === "Ping").length, 3);
  const log = (await call("GET", `/api/automations/${ruleId}/log`)).data.log;
  assert.equal(log.filter((l) => l.outcome === "ausgefuehrt").length, 3);
  assert.equal(log.filter((l) => l.outcome === "gebremst").length, 1, "die Bremse meldet sich einmal, nicht bei jedem Versuch");
  assert.match(log.find((l) => l.outcome === "gebremst").details[0], /Rate-Bremse/);
  assert.ok(t.events.some((e) => e.kind === "automation" && e.payload.ergebnis === "gebremst"));
  // Regelweite Bremse: 30 Ausführungen in 10 Minuten.
  db().prepare("DELETE FROM automation_log").run();
  const ins = db().prepare('INSERT INTO automation_log (automation_id, ticket_id, "trigger", outcome, detail_json, created_at) VALUES (?, ?, \'geaendert\', \'ausgefuehrt\', \'[]\', ?)');
  for (let i = 0; i < 30; i++) ins.run(ruleId, id, Date.now() - 5 * MIN);
  const id2 = await newTicket();
  await call("PATCH", `/api/tickets/${id2}`, { body: { priority: "hoch" } });
  assert.equal((await getTicket(id2)).comments.filter((c) => c.body === "Ping").length, 0);
  assert.match(db().prepare("SELECT detail_json FROM automation_log WHERE automation_id = ? AND outcome = 'gebremst' ORDER BY id DESC").get(ruleId).detail_json, /30 Ausführungen in 10 Minuten/);
  dropRules();
});

test("Kunde antwortet: Auslöser mit Text im Kundenkommentar; Antwort-Vorlage geht nur mit Option an den Kunden", async () => {
  dropRules();
  sent.length = 0;
  await makeRule({
    name: "Eingang bestätigen",
    trigger: "kunden_kommentar",
    conditions: { v: 2, groups: [[{ type: "text", field: "text", contains: "dringend" }]], once: false },
    actions: { v: 2, steps: [{ type: "reply", templateId, toCustomer: true }, { type: "priority", value: "hoch" }] },
  });
  const id = await newTicket({ reporterName: "Klara Melder", reporterEmail: "klara@musterbau.example" });
  const token = (await getTicket(id)).statusUrl.split("/").pop();
  const number = (await getTicket(id)).number;
  const calm = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "Alles in Ordnung, danke." } });
  assert.equal(calm.status, 201);
  await app.settleFollowUps();
  assert.equal((await getTicket(id)).priority, "normal", "kein Treffer, nichts passiert");
  const urgent = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "Das ist dringend!" } });
  assert.equal(urgent.status, 201);
  await app.settleFollowUps();
  const t = await getTicket(id);
  assert.equal(t.priority, "hoch");
  const auto = t.comments.find((c) => c.author === "automatik" && !c.internal);
  assert.ok(auto, "öffentlicher Kommentar der Vorlage");
  assert.match(auto.body, new RegExp(`Guten Tag Klara Melder, wir kümmern uns um T-${number} für Musterbau GmbH\\. Ihr Support-Team`));
  assert.ok(sent.some((m) => /Klara|klara@musterbau/.test(JSON.stringify(m.to)) && /wir kümmern uns/.test(m.text || "")), "Mail an den Melder ging hinaus");
  assert.ok(t.events.some((e) => e.kind === "automation" && e.payload.trigger === "kunden_kommentar"));
  // Ohne Melder-Adresse: übersprungen, kein Kommentar, Grund im Protokoll.
  const id2 = await newTicket();
  const token2 = (await getTicket(id2)).statusUrl.split("/").pop();
  await call("POST", `/api/public/ticket/${token2}`, { headers: PUBLIC, body: { body: "dringend bitte" } });
  await app.settleFollowUps();
  const t2 = await getTicket(id2);
  assert.equal(t2.comments.filter((c) => c.author === "automatik").length, 0);
  assert.equal(t2.priority, "hoch", "die weiteren Schritte laufen trotzdem");
  const log = db().prepare("SELECT detail_json FROM automation_log WHERE ticket_id = ?").get(id2);
  assert.match(log.detail_json, /übersprungen: Das Ticket hat keine Melder-E-Mail/);
  dropRules();
});

test("Zeitgesteuert: Status seit x Stunden, genau einmal je Ticket", async () => {
  dropRules();
  const ruleId = await makeRule({
    name: "Zu lange offen",
    trigger: "zeit",
    conditions: { v: 2, groups: [[{ type: "status_since", status: "offen", hours: 4 }]] },
    actions: { v: 2, steps: [{ type: "priority", value: "hoch" }, { type: "note", text: "Seit Stunden offen." }] },
  });
  const id = await newTicket();
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "offen" } });
  const first = await app.runMinuteJob(Date.now() + 1 * HOUR);
  assert.equal(first.automations.filter((x) => x.ticketId === id).length, 0, "erst eine Stunde");
  const second = await app.runMinuteJob(Date.now() + 5 * HOUR);
  assert.equal(second.automations.filter((x) => x.ticketId === id && x.automationId === ruleId).length, 1);
  assert.equal((await getTicket(id)).priority, "hoch");
  const third = await app.runMinuteJob(Date.now() + 6 * HOUR);
  assert.equal(third.automations.filter((x) => x.ticketId === id).length, 0, "einmal je Ticket");
  dropRules();
});

test("Verzögerter Schritt: nach x Minuten, wenn die Bedingung noch gilt — sonst Abbruch mit Protokoll", async () => {
  dropRules();
  const ruleId = await makeRule({
    name: "Nachfassen",
    trigger: "anlage",
    conditions: { v: 2, groups: [[{ type: "priority", value: "normal" }]], once: false },
    actions: { v: 2, steps: [{ type: "note", text: "Schritt 1" }, { type: "wait", minutes: 30 }, { type: "note", text: "Schritt 3 nach Wartezeit" }] },
  });
  const stays = await newTicket();
  const moves = await newTicket();
  for (const id of [stays, moves]) {
    const t = await getTicket(id);
    assert.deepEqual(t.comments.map((c) => c.body), ["Schritt 1"], "nur der Schritt vor der Wartezeit");
    assert.ok(t.events.some((e) => e.kind === "automation" && e.payload.ergebnis === "wartet"));
  }
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM automation_delayed WHERE automation_id = ?").get(ruleId).n, 2);
  await call("PATCH", `/api/tickets/${moves}`, { body: { priority: "hoch" } }); // Bedingung „normal“ gilt nicht mehr
  const early = await app.runMinuteJob(Date.now() + 29 * MIN);
  assert.deepEqual(early.delayedAutomations, [], "noch nicht fällig");
  const late = await app.runMinuteJob(Date.now() + 31 * MIN);
  assert.deepEqual(late.delayedAutomations.map((x) => [x.ticketId, x.outcome]).sort(), [[stays, "fortgesetzt"], [moves, "abgebrochen"]].sort());
  assert.deepEqual((await getTicket(stays)).comments.map((c) => c.body), ["Schritt 1", "Schritt 3 nach Wartezeit"]);
  assert.deepEqual((await getTicket(moves)).comments.map((c) => c.body), ["Schritt 1"], "Bedingung galt nicht mehr — nichts weiter");
  const log = (await call("GET", `/api/automations/${ruleId}/log`)).data;
  assert.equal(log.pending, 0);
  assert.ok(log.log.some((l) => l.outcome === "abgebrochen" && /Bedingung gilt nicht mehr/.test(l.details[0])));
  assert.ok((await getTicket(moves)).events.some((e) => e.kind === "automation" && e.payload.ergebnis === "abgebrochen"));
  // Regel geändert → wartende Schritte der alten Fassung verfallen.
  const again = await newTicket();
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM automation_delayed WHERE ticket_id = ?").get(again).n, 1);
  await call("PUT", `/api/automations/${ruleId}`, { body: { name: "Nachfassen", trigger: "anlage", conditions: { v: 2, groups: [], once: false }, actions: { v: 2, steps: [{ type: "note", text: "Neu" }] }, active: true } });
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM automation_delayed WHERE ticket_id = ?").get(again).n, 0);
  dropRules();
});

test("Probelauf: zeigt Bedingungen und Schritte gegen ein Ticket und schreibt nichts", async () => {
  dropRules();
  const ruleId = await makeRule({
    name: "Probe",
    trigger: "geaendert",
    conditions: { v: 2, groups: [[{ type: "priority", value: "hoch" }, { type: "category", value: "Störung" }], [{ type: "customer", customerId: otherCustomerId }]], once: true },
    actions: { v: 2, steps: [{ type: "assignee", username: "b.keller" }, { type: "priority", value: "hoch" }, { type: "note", text: "Probe" }, { type: "wait", minutes: 10 }, { type: "tag", tagId }] },
  });
  const id = await newTicket({ priority: "hoch", category: "Störung" });
  const t = await getTicket(id);
  const count = () => ({
    events: db().prepare("SELECT COUNT(*) AS n FROM ticket_events").get().n,
    comments: db().prepare("SELECT COUNT(*) AS n FROM ticket_comments").get().n,
    log: db().prepare("SELECT COUNT(*) AS n FROM automation_log").get().n,
    delayed: db().prepare("SELECT COUNT(*) AS n FROM automation_delayed").get().n,
    runs: db().prepare("SELECT COUNT(*) AS n FROM automation_runs").get().n,
    updated: db().prepare("SELECT updated_at FROM tickets WHERE id = ?").get(id).updated_at,
    assignee: db().prepare("SELECT assignee FROM tickets WHERE id = ?").get(id).assignee,
  });
  const before = count();
  const r = await call("POST", "/api/automations/probe", { body: { id: ruleId, ticket: `T-${t.number}` } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.matched, true, "Gruppe 1 trifft");
  assert.deepEqual(r.data.groups.map((g) => g.ok), [true, false]);
  assert.deepEqual(r.data.groups[0].conditions.map((c) => c.ok), [true, true]);
  assert.match(r.data.groups[1].conditions[0].text, /Kunde ist „Kanzlei Muster & Partner“/);
  assert.deepEqual(r.data.steps.map((s) => s.effect), ["wirkt", "ohne_wirkung", "wirkt", "wartet", "spaeter"]);
  assert.match(r.data.steps[3].text, /Warten: nach 10 Minute/);
  assert.equal(r.data.alreadyRan, false);
  assert.match(r.data.note, /nichts geändert/);
  assert.deepEqual(count(), before, "der Probelauf schreibt nichts");
  // Entwurf aus dem Dialog (nicht gespeichert) und eine Regel, die nicht trifft.
  const draft = await call("POST", "/api/automations/probe", { body: { ticket: String(t.number), rule: { name: "Entwurf", trigger: "geaendert", conditions: { v: 2, groups: [[{ type: "priority", value: "niedrig" }]] }, actions: { v: 2, steps: [{ type: "note", text: "x" }] } } } });
  assert.equal(draft.status, 200);
  assert.equal(draft.data.matched, false);
  assert.deepEqual(count(), before);
  // Fehler: unbekanntes Ticket, ungültiger Entwurf, RMM-Regel, fehlende Rechte.
  assert.equal((await call("POST", "/api/automations/probe", { body: { id: ruleId, ticket: "999999" } })).status, 404);
  assert.equal((await call("POST", "/api/automations/probe", { body: { ticket: String(t.number), rule: { name: "x", trigger: "geaendert", actions: { v: 2, steps: [] } } } })).status, 400);
  assert.equal((await call("POST", "/api/automations/probe", { body: { id: ruleId, ticket: String(t.number) }, headers: { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-tickets" } })).status, 403);
  dropRules();
});

test("Referenzen: unbekannte Gruppe, Tag, Vorlage und Kunde werden abgelehnt", async () => {
  const post = (conditions, steps) => call("POST", "/api/automations", { body: { name: "Ref", trigger: "geaendert", conditions, actions: { v: 2, steps } } });
  const okC = { v: 2, groups: [] };
  const note = [{ type: "note", text: "x" }];
  assert.equal((await post({ v: 2, groups: [[{ type: "customer", customerId: 999999 }]] }, note)).status, 404);
  assert.equal((await post({ v: 2, groups: [[{ type: "team", teamId: 999999 }]] }, note)).status, 400);
  assert.equal((await post(okC, [{ type: "team", teamId: 999999 }])).status, 400);
  assert.equal((await post(okC, [{ type: "tag", tagId: 999999 }])).status, 400);
  assert.equal((await post(okC, [{ type: "reply", templateId: 999999, toCustomer: true }])).status, 400);
  assert.equal((await post(okC, [{ type: "notify", teamId: 999999 }])).status, 400);
  assert.equal((await post(okC, note)).status, 201);
  dropRules();
});

test("Beschreibungen lesen sich auf Deutsch", () => {
  const names = { customer: () => "Musterbau GmbH", team: () => "Notdienst", template: () => "Eingang", tag: () => "VIP", user: (u) => `Anna (${u})` };
  const text = AU.describe(rule("kunden_kommentar", [[{ type: "priority", value: "hoch" }, { type: "sla", state: "gerissen" }], [{ type: "time", when: "ausserhalb", weekdays: [6, 7] }]], [
    { type: "reply", templateId: 1, toCustomer: true }, { type: "wait", minutes: 15 }, { type: "notify", teamId: 2 },
  ]), names);
  assert.match(text, /^Kunde antwortet \(\(Priorität ist „hoch“ und SLA ist gerissen\) oder \(Jetzt ist außerhalb der Geschäftszeit \(Sa, So\)\)\): /);
  assert.match(text, /Vorlage „Eingang“ als Antwort an den Melder senden \(geht an den Kunden\)/);
  assert.match(text, /Warten: nach 15 Minute\(n\), wenn die Bedingung noch gilt/);
  assert.match(text, /Gruppe „Notdienst“ benachrichtigen/);
});

// --- Review Welle 3: Änderung nur bei echter Änderung, verzögerte Schritte, Protokoll-Rechte ------------

const noteRule = (name = "Bei Änderung melden") => makeRule({ name, trigger: "geaendert", conditions: { v: 2, groups: [], once: false }, actions: { v: 2, steps: [{ type: "note", text: "Geändert" }] } });
const notes = async (id) => (await getTicket(id)).comments.filter((c) => c.body === "Geändert").length;
const AUTOSAVE = { ...AUTH, "X-Autosave": "1" };

test("Bei Änderung: ohne echte Änderung passiert nichts, Autosave-Zwischenstände lösen erst nach stabiler Zeit oder beim „Fertig“ aus", async () => {
  dropRules();
  await noteRule();
  const id = await newTicket();
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "normal" } }); // schon so
  assert.equal(await notes(id), 0, "kein geänderter Wert, keine Regel");
  // Autosave: mehrere Zwischenstände, Auslösung erst nach der Ruhezeit — und nur einmal.
  app.changeStableMs = 80;
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "hoch" }, headers: AUTOSAVE });
  await call("PATCH", `/api/tickets/${id}`, { body: { priority: "kritisch" }, headers: AUTOSAVE });
  assert.equal(await notes(id), 0, "Zwischenstand löst nicht sofort aus");
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(await notes(id), 1, "nach der Ruhezeit genau einmal");
  // „Fertig“: Anfrage ohne X-Autosave (ohne neue Änderung) löst eine wartende Änderung sofort aus.
  app.changeStableMs = 60 * 1000;
  const id2 = await newTicket();
  await call("PATCH", `/api/tickets/${id2}`, { body: { priority: "hoch" }, headers: AUTOSAVE });
  assert.equal(await notes(id2), 0);
  await call("PATCH", `/api/tickets/${id2}`, { body: { priority: "hoch" } });
  assert.equal(await notes(id2), 1, "beim Fertig sofort");
  await call("PATCH", `/api/tickets/${id2}`, { body: { priority: "hoch" } });
  assert.equal(await notes(id2), 1, "danach ohne Änderung nichts mehr");
  app.changeStableMs = undefined;
  dropRules();
});

test("Verzögerter Schritt bricht auch bei „gelöst“ ab (keine Antwortvorlage nach dem Lösen)", async () => {
  dropRules();
  const ruleId = await makeRule({ name: "Nachfassen", trigger: "anlage", conditions: { v: 2, groups: [], once: false }, actions: { v: 2, steps: [{ type: "wait", minutes: 30 }, { type: "note", text: "Nach Wartezeit" }] } });
  const id = await newTicket();
  await call("PATCH", `/api/tickets/${id}`, { body: { status: "geloest" } });
  const out = await app.runMinuteJob(Date.now() + 31 * MIN);
  assert.deepEqual(out.delayedAutomations.map((x) => x.outcome), ["abgebrochen"]);
  assert.equal((await getTicket(id)).comments.filter((c) => c.body === "Nach Wartezeit").length, 0);
  const log = (await call("GET", `/api/automations/${ruleId}/log`)).data.log;
  assert.match(log.find((l) => l.outcome === "abgebrochen").details[0], /Ticket gelöst/);
  dropRules();
});

test("Regelprotokoll (mit Tickettiteln) nur für Verwalter der Regeln", async () => {
  dropRules();
  const ruleId = await noteRule("Protokoll-Recht");
  const plain = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-tickets" };
  assert.equal((await call("GET", `/api/automations/${ruleId}/log`, { headers: plain })).status, 403);
  assert.equal((await call("GET", `/api/automations/${ruleId}/log`)).status, 200);
  dropRules();
});
