// Regel „Neuer Kunde → Vorlage“ (2026-09-29, Auftrag „offene Punkte aus Automatisierungen“):
// startet für jeden NEUEN Kunden einmal einen Durchlauf (Onboarding) und hält ihn beim Kunden
// sichtbar offen (Kundenakte über /summary, „Heute“ über /attention), bis er erledigt ist.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-customer-rules-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");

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
async function call(method, p, body, { user, headers: extra } = {}) {
  const headers = { "content-type": "application/json", "X-Internal-Auth": "test", ...userHeaders(user), ...(extra || {}) };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
// Absender, den runbooks für den Pfad zulässt (server.js internalAuthOk, lib/exercise-api.js).
function issFor(p) {
  if (/exercise|\/runs\/[^/?]+\/summary/.test(p)) return "emergency";
  if (/\/rules|\/api\/internal\/runs(\?|$)|\/tickets\//.test(p)) return "tickets";
  if (/offboarding|devices\/runs/.test(p)) return "doku";
  return "customers";
}
async function callInternal(method, p) {
  // Dienst-Token des Absenders, den runbooks für diesen Pfad zulässt (seit vf-w3b-auth).
  const res = await fetch(base + p, { method, headers: require("@emha/stack-core/service-auth-testkit").headers(issFor(p), "runbooks") });
  return { status: res.status, data: await res.json().catch(() => null) };
}
function addCustomer(name, central, { createdAt = Date.now(), active = 1 } = {}) {
  return Number(db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, ?)").run(name, createdAt, central, active).lastInsertRowid);
}

before(async () => {
  app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let templateId;
let ruleId;
let oldCustomer;

test("Vorbereitung: Onboarding-Vorlage und ein Bestandskunde", async () => {
  const tpl = await call("POST", "/api/templates", { name: "Neukunden-Onboarding", steps: [{ title: "Zugänge dokumentieren", required: true }, { title: "Monitoring einrichten" }] });
  assert.equal(tpl.status, 201);
  templateId = tpl.data.id;
  oldCustomer = addCustomer("Bestand GmbH", "central-cr-old", { createdAt: Date.now() - 1000 });
});

test("POST /api/customer-rules: prüft Eingaben und legt die Regel an", async () => {
  const noTpl = await call("POST", "/api/customer-rules", { dueDays: 5 });
  assert.equal(noTpl.status, 400);
  assert.match(noTpl.data.error, /Vorlage/);
  const badDue = await call("POST", "/api/customer-rules", { templateId, dueDays: 0 });
  assert.equal(badDue.status, 400);
  assert.match(badDue.data.error, /Frist/);
  // Recht „runbooks.automatik“: Regeltabelle, geprüft in permissions.test.js.

  const created = await call("POST", "/api/customer-rules", { templateId, assignee: "tool-runbooks", assigneeKind: "group", dueDays: 10 });
  assert.equal(created.status, 201);
  ruleId = created.data.id;
  assert.equal(created.data.templateName, "Neukunden-Onboarding");
  assert.equal(created.data.dueDays, 10);
  assert.equal(created.data.active, true);
});

test("Job: Bestandskunde bekommt nichts, neuer Kunde genau EINEN Durchlauf, Papierkorb-Kunde keinen", async () => {
  const now = Date.now() + 5;
  const fresh = addCustomer("Neu GmbH", "central-cr-new", { createdAt: now });
  addCustomer("Neu im Papierkorb", "central-cr-trash", { createdAt: now, active: 0 });

  const started = await app.runCustomerRules(now);
  assert.equal(started.length, 1);
  assert.equal(started[0].customerName, "Neu GmbH");
  const again = await app.runCustomerRules(now + 1000);
  assert.equal(again.length, 0, "kein zweiter Durchlauf für denselben Kunden");

  const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(started[0].runId);
  assert.equal(run.source, "new_customer");
  assert.equal(run.customer_id, fresh);
  assert.equal(run.title, "Neukunden-Onboarding – Neu GmbH");
  assert.equal(run.assignee, "");
  assert.equal(run.assignee_group, "tool-runbooks");
  assert.equal(run.due_at, now + 10 * 24 * 60 * 60 * 1000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE customer_id = ?").get(oldCustomer).n, 0);

  const list = await call("GET", "/api/customer-rules");
  const rule = list.data.rules.find((r) => r.id === ruleId);
  assert.equal(rule.startedCount, 1);
  assert.equal(rule.openCount, 1);
});

test("Sichtbar beim Kunden: Kundenakte (summary) und „Heute“ (attention) zeigen den offenen Durchlauf", async () => {
  const summary = await callInternal("GET", "/api/internal/customers/central-cr-new/summary");
  assert.equal(summary.status, 200);
  const auto = summary.data.items.find((i) => /^Automatisch \(neuer Kunde\): Neukunden-Onboarding/.test(i.label));
  assert.ok(auto, "offener Automatik-Durchlauf steht einzeln in der Kundenakte");
  assert.match(auto.value, /^– Offen · fällig \d{2}\.\d{2}\.\d{4}$/, "Status mit Zeichen und Wort");
  assert.match(auto.url, /#\/runs\/\d+\?customer=central-cr-new$/);

  const att = await callInternal("GET", "/api/internal/attention");
  const item = att.data.items.find((i) => i.customer && i.customer.id === "central-cr-new" && i.id.startsWith("runbooks:run-auto-"));
  assert.ok(item, "steht in „Heute“ und der Glocke");
  assert.equal(item.severity, "info");
  assert.match(item.problem, /noch offen/);
  assert.equal(item.ownerName, "Gruppe tool-runbooks");

  // Erledigt → verschwindet aus beidem.
  const runId = Number(item.id.replace("runbooks:run-auto-", ""));
  db.prepare("UPDATE runs SET status = 'erledigt', completed_at = ? WHERE id = ?").run(Date.now(), runId);
  const summary2 = await callInternal("GET", "/api/internal/customers/central-cr-new/summary");
  assert.ok(!summary2.data.items.some((i) => /^Automatisch/.test(i.label)));
  const att2 = await callInternal("GET", "/api/internal/attention");
  assert.ok(!att2.data.items.some((i) => i.id === item.id));
});

test("PATCH: ausschalten stoppt, wieder einschalten holt in der Pause Angelegte NICHT nach", async () => {
  const off = await call("PATCH", `/api/customer-rules/${ruleId}`, { active: false });
  assert.equal(off.status, 200);
  assert.equal(off.data.active, false);
  const t = Date.now() + 10;
  addCustomer("Pause GmbH", "central-cr-pause", { createdAt: t });
  assert.equal((await app.runCustomerRules(t)).length, 0);

  const on = await call("PATCH", `/api/customer-rules/${ruleId}`, { active: true, dueDays: 3 });
  assert.equal(on.data.active, true);
  assert.equal(on.data.dueDays, 3);
  assert.equal((await app.runCustomerRules(Date.now() + 20)).length, 0, "Pause-Kunde bekommt nichts nachgeliefert");

  const t2 = Date.now() + 30;
  addCustomer("Danach GmbH", "central-cr-after", { createdAt: t2 });
  const started = await app.runCustomerRules(t2);
  assert.deepEqual(started.map((s) => s.customerName), ["Danach GmbH"]);
});

test("Archivierte Vorlage: Regel wartet ohne zu beanspruchen; Protokoll und Löschen", async () => {
  await call("PATCH", `/api/templates/${templateId}/archive`, { archived: true });
  const t = Date.now() + 40;
  addCustomer("Wartet GmbH", "central-cr-wait", { createdAt: t });
  assert.equal((await app.runCustomerRules(t)).length, 0);
  await call("PATCH", `/api/templates/${templateId}/archive`, { archived: false });
  const started = await app.runCustomerRules(t + 1);
  assert.deepEqual(started.map((s) => s.customerName), ["Wartet GmbH"], "nach dem Wiederherstellen startet der wartende Kunde");

  const log = await call("GET", "/api/audit-log?limit=50");
  const actions = log.data.events.filter((e) => e.entity === "customer_rule").map((e) => e.action);
  assert.ok(actions.includes("customer_rule_created"));
  assert.ok(actions.includes("customer_rule_disabled"));
  assert.ok(actions.includes("customer_rule_enabled"));

  const del = await call("DELETE", `/api/customer-rules/${ruleId}`);
  assert.equal(del.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_rule_runs WHERE rule_id = ?").get(ruleId).n, 0);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE source = 'new_customer'").get().n >= 3, "gestartete Durchläufe bleiben");
});
