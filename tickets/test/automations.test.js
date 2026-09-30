// Automatisierungsregeln: reine Auswertung (lib/automations.js) und beide Auslöser über HTTP.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-automations-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const AU = require("../lib/automations");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PLAIN = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-tickets" };
let app;
let server;
let base;
let customerId;
let otherCustomerId;
let tagId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

const DAY = 24 * 3600 * 1000;

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: PLAIN });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  tagId = (await call("POST", "/api/tags", { body: { name: "Eskalation", color: "rot" } })).data.id;
});
after(() => server.close());

// --- Reine Auswertung ---------------------------------------------------------------------------

const ticket = (over = {}) => ({ id: 1, customer_id: 5, category: "Störung", priority: "normal", source: "formular", assignee: null, updated_at: 0, ...over });

test("matches: eine leere Bedingung trifft jedes Ticket, jede gesetzte schränkt ein", () => {
  const rule = { trigger: "anlage", conditions: {}, actions: {}, active: true };
  assert.equal(AU.matches(rule, ticket()), true);
  assert.equal(AU.matches({ ...rule, conditions: { customerId: 5 } }, ticket()), true);
  assert.equal(AU.matches({ ...rule, conditions: { customerId: 6 } }, ticket()), false);
  assert.equal(AU.matches({ ...rule, conditions: { priority: "hoch" } }, ticket()), false);
  assert.equal(AU.matches({ ...rule, conditions: { source: "formular" } }, ticket()), true);
  // Kategorie vergleicht ohne Rücksicht auf Groß-/Kleinschreibung und Leerzeichen.
  assert.equal(AU.matches({ ...rule, conditions: { category: " störung " } }, ticket()), true);
});

test("matches: „inaktiv“ braucht Tage und zählt ab der letzten Änderung", () => {
  const now = 100 * DAY;
  const rule = { trigger: "inaktiv", conditions: { days: 7 }, actions: {}, active: true };
  assert.equal(AU.matches(rule, ticket({ updated_at: now - 8 * DAY }), { now }), true);
  assert.equal(AU.matches(rule, ticket({ updated_at: now - 6 * DAY }), { now }), false);
  assert.equal(AU.matches({ ...rule, conditions: {} }, ticket({ updated_at: 0 }), { now }), false);
});

test("dryRun: nur echte Änderungen, bereits vorhandene Tags und gleicher Zuständiger fallen weg", () => {
  const rule = { id: 3, name: "Eskalation", trigger: "anlage", active: true, conditions: {}, actions: { assignee: "a.schmidt", priority: "hoch", addTags: [7, 8], comment: "  " } };
  const first = AU.dryRun(rule, ticket(), {}, { tagIds: [8] });
  assert.deepEqual(first.steps.map((s) => s.effect), ["wirkt", "wirkt", "wirkt", "ohne_wirkung"], "Zuständig, Priorität, Tag 7 wirken; Tag 8 hat das Ticket schon");
  assert.equal(first.steps.length, 4, "ein Kommentar aus Leerzeichen ist keine Aktion");
  const second = AU.dryRun(rule, ticket({ assignee: "a.schmidt", priority: "hoch" }), {}, { tagIds: [7, 8] });
  assert.ok(second.steps.every((s) => s.effect === "ohne_wirkung"), "nichts zu tun");
});

test("describe: jede Regel bekommt einen deutschen Satz", () => {
  const rule = { name: "X", trigger: "inaktiv", conditions: { days: 5, priority: "hoch" }, actions: { assignee: "a.schmidt" } };
  const text = AU.describe(rule);
  assert.match(text, /Bei Inaktivität/);
  assert.match(text, /seit 5 Tag/);
  assert.match(text, /Zuständig setzen auf a.schmidt/);
});

// --- Verwaltung ----------------------------------------------------------------------------------

test("Regel anlegen: Pflichtfelder, nur Administratoren, „inaktiv“ braucht Tage", async () => {
  assert.equal((await call("POST", "/api/automations", { body: { trigger: "anlage", actions: { priority: "hoch" } } })).status, 400);
  assert.equal((await call("POST", "/api/automations", { body: { name: "X", trigger: "quatsch", actions: { priority: "hoch" } } })).status, 400);
  assert.equal((await call("POST", "/api/automations", { body: { name: "X", trigger: "anlage" } })).status, 400, "ohne Aktion ist eine Regel sinnlos");
  const noDays = await call("POST", "/api/automations", { body: { name: "X", trigger: "inaktiv", actions: { priority: "hoch" } } });
  assert.equal(noDays.status, 400);
  assert.match(noDays.data.error, /Tage/);
  assert.equal((await call("POST", "/api/automations", { body: { name: "X", trigger: "anlage", actions: { priority: "hoch" } }, headers: PLAIN })).status, 403);
  assert.equal((await call("POST", "/api/automations", { body: { name: "X", trigger: "anlage", conditions: { customerId: 999999 }, actions: { priority: "hoch" } } })).status, 404);
});

test("Auslöser „anlage“: greift beim Anlegen, auch über das öffentliche Meldeformular", async () => {
  const rule = await call("POST", "/api/automations", {
    body: { name: "Formular eskalieren", trigger: "anlage", conditions: { customerId, source: "formular" }, actions: { assignee: "b.keller", priority: "hoch", addTags: [tagId], comment: "Automatisch eskaliert." } },
  });
  assert.equal(rule.status, 201);

  // Internes Ticket: die Quelle passt nicht, die Regel bleibt stumm.
  const intern = (await call("POST", "/api/tickets", { body: { customerId, title: "Intern angelegt" } })).data.id;
  const internTicket = (await call("GET", `/api/tickets/${intern}`)).data;
  assert.equal(internTicket.assignee, null);
  assert.equal(internTicket.priority, "normal");

  // Ticket über das Meldeformular: die Regel greift.
  await call("POST", `/api/customers/${customerId}/form-token`, { body: { action: "enable" } });
  const token = (await call("GET", `/api/customers/${customerId}`)).data.formToken;
  const posted = await call("POST", `/api/public/form/${token}`, {
    headers: { "X-Internal-Auth": "test" },
    body: { name: "Klara Melder", email: "klara@musterbau.example", subject: "Alles steht", description: "Nichts geht mehr." },
  });
  assert.equal(posted.status, 201);
  const list = (await call("GET", "/api/tickets?q=Alles steht")).data.tickets;
  const t = (await call("GET", `/api/tickets/${list[0].id}`)).data;
  assert.equal(t.assignee, "b.keller");
  assert.equal(t.priority, "hoch");
  assert.equal(t.tags.length, 1);
  assert.equal(t.comments.length, 1);
  assert.equal(t.comments[0].internal, true);
  assert.ok(t.events.some((e) => e.kind === "automation" && e.payload.name === "Formular eskalieren"));
});

test("Auslöser „anlage“: eine Regel eines anderen Kunden greift nicht", async () => {
  const id = (await call("POST", "/api/tickets", { body: { customerId: otherCustomerId, title: "Anderer Kunde" } })).data.id;
  const t = (await call("GET", `/api/tickets/${id}`)).data;
  assert.equal(t.assignee, null);
});

test("Auslöser „inaktiv“: greift im Minutenjob genau einmal je Ticket", async () => {
  const ticketId = (await call("POST", "/api/tickets", { body: { customerId: otherCustomerId, title: "Liegt seit Wochen" } })).data.id;
  await call("POST", "/api/automations", {
    body: { name: "Liegengebliebene melden", trigger: "inaktiv", conditions: { customerId: otherCustomerId, days: 14 }, actions: { priority: "hoch", comment: "Seit 14 Tagen nichts passiert." } },
  });

  // Frisches Ticket: noch nichts zu tun.
  const first = await app.runMinuteJob();
  assert.equal(first.automations.filter((a) => a.ticketId === ticketId).length, 0);

  // updated_at künstlich zurückdatieren.
  const db = require("../lib/db").getDb();
  db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now() - 20 * DAY, ticketId);

  const second = await app.runMinuteJob();
  assert.equal(second.automations.filter((a) => a.ticketId === ticketId).length, 1);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.priority, "hoch");
  assert.ok(t.comments.some((c) => c.internal && c.body.includes("14 Tagen")));

  // Zweiter Lauf: die Regel hat für dieses Ticket bereits gegriffen.
  db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now() - 20 * DAY, ticketId);
  const third = await app.runMinuteJob();
  assert.equal(third.automations.filter((a) => a.ticketId === ticketId).length, 0);
});

test("Regel ändern setzt das Gedächtnis zurück, Löschen geht nur als Administrator", async () => {
  const rules = (await call("GET", "/api/automations")).data.automations;
  const rule = rules.find((r) => r.name === "Liegengebliebene melden");
  assert.ok(rule.summary.includes("Bei Inaktivität"));
  const db = require("../lib/db").getDb();
  const before = db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(rule.id).n;
  assert.ok(before > 0);
  const upd = await call("PUT", `/api/automations/${rule.id}`, { body: { name: "Liegengebliebene melden", trigger: "inaktiv", conditions: { customerId: otherCustomerId, days: 30 }, actions: { priority: "kritisch" } } });
  assert.equal(upd.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(rule.id).n, 0);

  assert.equal((await call("DELETE", `/api/automations/${rule.id}`, { headers: PLAIN })).status, 403);
  assert.equal((await call("DELETE", `/api/automations/${rule.id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/automations/${rule.id}`)).status, 404);
});
