// Projekte light (Welle 4, Migration 43): Budgetrechnung, Zuordnung von Tickets, Rechte,
// Autosave-Feld „Projekt“ in der Ticketakte, Aufgaben, Kundenakte-Zeilen und die Anzeige im
// Abrechnungslauf.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-projects-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const ROLES = {
  "p.viewer": ["tickets.alle-sehen", "tickets.bearbeiten", "projekte.sehen"],
  "p.editor": ["tickets.alle-sehen", "tickets.bearbeiten", "projekte.sehen", "projekte.bearbeiten"],
  "p.pricer": ["tickets.alle-sehen", "tickets.bearbeiten", "projekte.sehen", "projekte.bearbeiten", "preise.sehen"],
  "p.none": ["tickets.alle-sehen", "tickets.bearbeiten"],
  "p.nobearb": ["tickets.alle-sehen", "tickets.bearbeiten", "projekte.sehen"],
};
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const PROJECTS = require("../lib/projects");
const P = require("../lib/permissions");
const VIS = require("../lib/visibility");

const who = (username, groups = "tool-tickets") => ({
  "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups,
});
const ADMIN = who("a.schmidt", "admins");
let server;
let base;
let customerId;
let otherCustomerId;
let contractId;
let t1;
let t2;
let foreign;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const addTime = (ticketId, minutes, workedOn = "2026-03-10") => call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes, description: "Projektarbeit", activityType: "AZ0", workedOn } });

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Projekt GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Anderer Kunde" } })).data.id;
  // Einzelabrechnung 100 € je Stunde: 1 h = 10.000 Cent.
  contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Nach Aufwand", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000 } })).data.id;
  t1 = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Server einrichten" } })).data.id;
  t2 = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Daten migrieren" } })).data.id;
  foreign = (await call("POST", "/api/tickets", { body: { customerId: otherCustomerId, title: "Fremdes Ticket" } })).data.id;
});
after(() => {
  server.close();
  settings.close();
});

// --- Budgetrechnung (rein) -------------------------------------------------------------------------
test("Budgetrechnung: Prozent abgerundet, Warnung ab 80, Überschreitung ab 100, ohne Budget keine Stufe", () => {
  const p = (usedMinutes, extra = {}) => PROJECTS.progress({ budgetMinutes: 600, usedMinutes, ...extra });
  assert.equal(p(0).state, "ok");
  assert.equal(p(478).percent, 79, "79,67 % zählt als 79");
  assert.equal(p(478).state, "ok");
  assert.equal(p(480).percent, 80);
  assert.equal(p(480).state, "warn");
  assert.equal(p(599).state, "warn");
  assert.equal(p(600).percent, 100);
  assert.equal(p(600).state, "over");
  assert.equal(p(900).percent, 150);
  assert.equal(p(900).word, "Budget überschritten");
  assert.equal(p(480).sign, "!");
  assert.equal(PROJECTS.progress({ usedMinutes: 500 }).state, "none");
  assert.equal(PROJECTS.progress({ budgetMinutes: 0, usedMinutes: 5 }).percent, null);
  // Stunden UND Betrag: der höhere Wert bestimmt die Stufe.
  const both = PROJECTS.progress({ budgetMinutes: 600, budgetCents: 100000, usedMinutes: 120, usedCents: 90000 });
  assert.equal(both.hours.percent, 20);
  assert.equal(both.euro.percent, 90);
  assert.equal(both.percent, 90);
  assert.equal(both.driver, "amount");
  assert.equal(both.state, "warn");
  // Nur Betrag
  assert.equal(PROJECTS.progress({ budgetCents: 50000, usedCents: 50000, usedMinutes: 1 }).state, "over");
});

test("Validierung: Pflichtfelder, Zeitraum, Budgets, Betrag nur mit Preisrecht", () => {
  const v = (b, o) => PROJECTS.validateProject(b, o);
  assert.match(v({ name: "x" }).error, /Kunde/);
  assert.match(v({ customerId: 1 }).error, /Projektname/);
  assert.match(v({ customerId: 1, name: "x", status: "kaputt" }).error, /Status/);
  assert.match(v({ customerId: 1, name: "x", startDate: "2026-05-02", endDate: "2026-05-01" }).error, /Ende liegt vor dem Start/);
  assert.match(v({ customerId: 1, name: "x", startDate: "2026-13-01" }).error, /Start/);
  assert.match(v({ customerId: 1, name: "x", budgetHours: -1 }).error, /Stundenbudget/);
  assert.equal(v({ customerId: 1, name: "x", budgetHours: 12.5 }).value.budgetMinutes, 750);
  assert.equal(v({ customerId: 1, name: "x", budgetHours: "" }).value.budgetMinutes, null);
  const noPrice = v({ customerId: 1, name: "x", budgetCents: 100 }, { canPrice: false });
  assert.equal(noPrice.forbidden, true);
  assert.equal(v({ customerId: 1, name: "x", budgetCents: 100 }, { canPrice: true }).value.budgetCents, 100);
  assert.match(v({ customerId: 1, name: "x", budgetCents: 1.5 }).error, /Betragsbudget/);
  assert.equal(v({ customerId: 1, name: "  Umzug \n neu ", status: "" }).value.name, "Umzug neu");
  assert.match(PROJECTS.validateTask({ title: "  " }).error, /Aufgabentitel/);
  assert.match(PROJECTS.validateTask({ title: "x", dueDate: "gestern" }).error, /Fälligkeit/);
});

// --- Migration --------------------------------------------------------------------------------------
test("Migration 43: Tabellen, Spalte tickets.project_id, Kundenbezug für Löschen/Zusammenführen", () => {
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 43").get());
  assert.ok(db.prepare("PRAGMA table_info(projects)").all().some((c) => c.name === "budget_minutes"));
  assert.ok(db.prepare("PRAGMA table_info(project_tasks)").all().some((c) => c.name === "done"));
  assert.ok(db.prepare("PRAGMA table_info(tickets)").all().some((c) => c.name === "project_id"));
  assert.ok(VIS.CUSTOMER_REFS.some(([t, c]) => t === "projects" && c === "customer_id"));
});

// --- Projekt, Zuordnung, Fortschritt -----------------------------------------------------------------
let projectId;

test("Projekt anlegen, Zuordnung von Tickets und Fortschritt gegen das Budget (Stunden und Betrag)", async () => {
  const bad = await call("POST", "/api/projects", { body: { customerId, name: "" } });
  assert.equal(bad.status, 400);
  const r = await call("POST", "/api/projects", { body: { customerId, name: "Serverumzug", owner: "a.schmidt", status: "aktiv", startDate: "2026-03-01", endDate: "2026-04-30", budgetHours: 10, budgetCents: 100000, description: "Umzug" } });
  assert.equal(r.status, 201);
  projectId = r.data.id;

  assert.equal((await call("PATCH", `/api/tickets/${t1}`, { body: { projectId } })).status, 200);
  assert.equal((await call("PATCH", `/api/tickets/${t2}`, { body: { projectId } })).status, 200);
  await addTime(t1, 240);
  await addTime(t2, 120);
  const d = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(d.tickets.length, 2);
  assert.equal(d.usedMinutes, 360);
  assert.equal(d.usedCents, 60000, "6 h zu 100 € aus dem Vertrag des Eintrags");
  assert.equal(d.progress.hours.percent, 60);
  assert.equal(d.progress.euro.percent, 60);
  assert.equal(d.progress.state, "ok");
  assert.equal(d.budgetMinutes, 600);
  assert.equal(d.customerName, "Projekt GmbH");

  // ab 80 % Warnung
  await addTime(t1, 130);
  let g = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(g.usedMinutes, 490);
  assert.equal(g.progress.percent, 81);
  assert.equal(g.progress.state, "warn");
  // ab 100 % Überschreitung
  await addTime(t2, 110);
  g = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(g.usedMinutes, 600);
  assert.equal(g.progress.percent, 100);
  assert.equal(g.progress.state, "over");

  const list = (await call("GET", "/api/projects")).data.projects;
  const row = list.find((x) => x.id === projectId);
  assert.equal(row.ticketCount, 2);
  assert.equal(row.progress.state, "over");
});

test("Nicht abrechenbare Zeit zählt als erfasste Zeit, aber nicht im Betrag", async () => {
  const t3 = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Kulanz" } })).data.id;
  await call("PATCH", `/api/tickets/${t3}`, { body: { projectId } });
  const before = (await call("GET", `/api/projects/${projectId}`)).data;
  await call("POST", `/api/tickets/${t3}/time`, { body: { minutes: 60, description: "Kulanz", activityType: "AZOB", workedOn: "2026-03-11" } });
  const after2 = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(after2.usedMinutes, before.usedMinutes + 60);
  assert.equal(after2.usedCents, before.usedCents, "ohne Berechnung: kein Betrag");
  await call("PATCH", `/api/tickets/${t3}`, { body: { projectId: null } });
});

test("Zuordnung: nur Tickets desselben Kunden, nicht in abgeschlossene Projekte, Herauslösen nimmt die Zeit mit", async () => {
  const other = await call("PATCH", `/api/tickets/${foreign}`, { body: { projectId } });
  assert.equal(other.status, 400);
  assert.match(other.data.error, /anderen Kunden/);
  assert.equal((await call("PATCH", `/api/tickets/${t1}`, { body: { projectId: 99999 } })).status, 400);
  assert.equal((await call("PATCH", `/api/tickets/${t1}`, { body: { projectId: "abc" } })).status, 400);

  const done = (await call("POST", "/api/projects", { body: { customerId, name: "Altprojekt", status: "abgeschlossen" } })).data.id;
  const t4 = (await call("POST", "/api/tickets", { body: { customerId, title: "Neues Ticket" } })).data.id;
  const closed = await call("PATCH", `/api/tickets/${t4}`, { body: { projectId: done } });
  assert.equal(closed.status, 400);
  assert.match(closed.data.error, /abgeschlossen/);

  // Kandidatenliste: Tickets des Kunden ohne Projekt
  const cands = (await call("GET", `/api/projects/${projectId}/ticket-candidates`)).data.tickets;
  assert.ok(cands.some((c) => c.id === t4));
  assert.ok(!cands.some((c) => c.id === t1 || c.id === foreign));
  assert.ok((await call("GET", `/api/projects/${projectId}/ticket-candidates?q=Neues`)).data.tickets.every((c) => c.title.includes("Neues")));

  // Herauslösen: Zeit läuft nicht mehr ins Budget
  const before = (await call("GET", `/api/projects/${projectId}`)).data.usedMinutes;
  assert.equal((await call("PATCH", `/api/tickets/${t2}`, { body: { projectId: null } })).status, 200);
  const after2 = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(after2.tickets.length, 1);
  assert.ok(after2.usedMinutes < before);
  await call("PATCH", `/api/tickets/${t2}`, { body: { projectId } });
});

test("Ticketakte: Feld „Projekt“ (Auswahl, Name, Verlauf) und Wechsel des Kunden löst die Zuordnung", async () => {
  const akte = (await call("GET", `/api/tickets/${t1}`)).data;
  assert.equal(akte.projectId, projectId);
  assert.equal(akte.project.name, "Serverumzug");
  assert.ok(akte.projectChoices.some((c) => c.id === projectId));
  assert.ok(!akte.projectChoices.some((c) => c.name === "Altprojekt"), "abgeschlossene Projekte stehen nicht zur Wahl");
  const ev = akte.events.filter((e) => e.kind === "project");
  assert.ok(ev.length >= 1);
  assert.equal(ev[0].payload.to, "Serverumzug");

  const t5 = (await call("POST", "/api/tickets", { body: { customerId, title: "Wandert" } })).data.id;
  await call("PATCH", `/api/tickets/${t5}`, { body: { projectId } });
  const moved = await call("PUT", `/api/tickets/${t5}`, { body: { customerId: otherCustomerId, title: "Wandert" } });
  assert.equal(moved.status, 200);
  const after2 = (await call("GET", `/api/tickets/${t5}`)).data;
  assert.equal(after2.projectId, null, "das Projekt gehört dem alten Kunden");
  assert.ok(after2.events.some((e) => e.kind === "project" && e.payload.customerChanged));
});

test("Autosave-Feld: die Auswahl „Projekt“ speichert sofort wie Zuständig (Quelltext-Prüfung)", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /id="td-project"/);
  assert.match(app, /getElementById\("td-project"\)\?\.addEventListener\("change"[\s\S]{0,200}patch\(\{ projectId:/);
  assert.match(app, /e\.kind === "project"/);
  const idx = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(idx, /projects\.js\?v=[\w.-]+"/);
  const proj = fs.readFileSync(path.join(__dirname, "..", "public", "projects.js"), "utf8");
  assert.match(proj, /wireAutosaveDialog\(overlay, "#project-form"/);
  assert.doesNotMatch(proj, /(^|[^.\w])(alert|confirm|prompt)\(|onclick=/m);
});

// --- Aufgaben ---------------------------------------------------------------------------------------
test("Aufgaben: anlegen, erledigen (mit Zeitstempel), Zähler, überfällig, ändern, löschen", async () => {
  const mk = (b) => call("POST", `/api/projects/${projectId}/tasks`, { body: b });
  assert.equal((await mk({ title: "" })).status, 400);
  const a = (await mk({ title: "Bestandsaufnahme", assignee: "a.schmidt", dueDate: "2020-01-01" })).data.id;
  const b = (await mk({ title: "Cutover", dueDate: "2999-01-01" })).data.id;
  let d = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(d.taskList.length, 2);
  assert.deepEqual({ open: d.tasks.open, done: d.tasks.done, overdue: d.tasks.overdue }, { open: 2, done: 0, overdue: 1 });
  assert.equal(d.taskList.find((t) => t.id === a).overdue, true);

  assert.equal((await call("PUT", `/api/project-tasks/${a}`, { body: { done: true } })).status, 200);
  d = (await call("GET", `/api/projects/${projectId}`)).data;
  const doneTask = d.taskList.find((t) => t.id === a);
  assert.equal(doneTask.done, true);
  assert.ok(doneTask.doneAt);
  assert.equal(doneTask.overdue, false, "Erledigtes ist nie überfällig");
  assert.deepEqual({ open: d.tasks.open, done: d.tasks.done, overdue: d.tasks.overdue }, { open: 1, done: 1, overdue: 0 });
  assert.equal(d.taskList[0].id, b, "Offenes steht vor Erledigtem");

  assert.equal((await call("PUT", `/api/project-tasks/${b}`, { body: { title: "Cutover und Abnahme", assignee: "b.keller", dueDate: null } })).status, 200);
  d = (await call("GET", `/api/projects/${projectId}`)).data;
  const upd = d.taskList.find((t) => t.id === b);
  assert.equal(upd.title, "Cutover und Abnahme");
  assert.equal(upd.assignee, "b.keller");
  assert.equal(upd.dueDate, null);
  assert.equal((await call("PUT", `/api/project-tasks/${b}`, { body: { title: "" } })).status, 400);
  assert.equal((await call("PUT", "/api/project-tasks/99999", { body: { done: true } })).status, 404);

  assert.equal((await call("DELETE", `/api/project-tasks/${b}`)).status, 200);
  d = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(d.taskList.length, 1);
});

// --- Termine ----------------------------------------------------------------------------------------
test("Nächste Termine: geplante Termine der Projekt-Tickets, zukünftige zuerst", async () => {
  const at = Date.now() + 2 * 86400000;
  const r = await call("POST", `/api/tickets/${t1}/appointments`, { body: { startsAt: at, endsAt: at + 3600000, location: "vor_ort", username: "a.schmidt" } });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.data));
  const d = (await call("GET", `/api/projects/${projectId}`)).data;
  assert.equal(d.appointments.length, 1);
  assert.equal(d.appointments[0].ticketId, t1);
});

// --- Rechte -----------------------------------------------------------------------------------------
test("Regeltabelle: Lesen braucht „Projekte sehen“, Schreiben „Projekte bearbeiten“", () => {
  assert.deepEqual(P.ruleFor("GET", "/api/projects"), ["projekte.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/projects/5/ticket-candidates"), ["projekte.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/projects"), ["projekte.bearbeiten"]);
  assert.deepEqual(P.ruleFor("PUT", "/api/projects/5"), ["projekte.bearbeiten"]);
  assert.deepEqual(P.ruleFor("DELETE", "/api/projects/5/"), ["projekte.bearbeiten"]);
  assert.deepEqual(P.ruleFor("POST", "/api/projects/5/tasks"), ["projekte.bearbeiten"]);
  assert.deepEqual(P.ruleFor("PUT", "/api/project-tasks/7"), ["projekte.bearbeiten"]);
  assert.deepEqual(P.ruleFor("DELETE", "/api/project-tasks/7"), ["projekte.bearbeiten"]);
  const perms = require("@emha/stack-core/stack-perms");
  assert.ok(perms.ALL_KEYS.includes("projekte.sehen") && perms.ALL_KEYS.includes("projekte.bearbeiten"));
  assert.ok(perms.STANDARD_KEYS.includes("projekte.sehen") && perms.STANDARD_KEYS.includes("projekte.bearbeiten"));
  assert.ok(perms.READ_KEYS.includes("projekte.sehen") && !perms.READ_KEYS.includes("projekte.bearbeiten"));
  assert.deepEqual(P.stripPrices({ budgetCents: 5, usedCents: 3, progress: { euro: { budgetCents: 5, percent: 60 } }, name: "x" }), { progress: { euro: { percent: 60 } }, name: "x" });
});

test("Rechte: ohne „Projekte sehen“ gesperrt, Nur-Lesen darf nichts ändern, Beträge nur mit Preisrecht", async () => {
  const none = who("p.none");
  const viewer = who("p.viewer");
  const editor = who("p.editor");
  const pricer = who("p.pricer");
  assert.equal((await call("GET", "/api/projects", { headers: none })).status, 403);
  assert.equal((await call("GET", `/api/projects/${projectId}`, { headers: none })).status, 403);
  // Die Ticketakte zeigt ohne „Projekte sehen“ weder Name noch Auswahl.
  const akteNone = (await call("GET", `/api/tickets/${t1}`, { headers: none })).data;
  assert.equal(akteNone.project, undefined);
  assert.equal(akteNone.projectChoices, undefined);

  assert.equal((await call("GET", "/api/projects", { headers: viewer })).status, 200);
  const seen = (await call("GET", `/api/projects/${projectId}`, { headers: viewer })).data;
  assert.equal(seen.budgetCents, undefined, "ohne Preisrecht kein Betragsbudget");
  assert.equal(seen.usedCents, undefined);
  assert.equal(seen.progress.euro, null, "ohne Preisrecht kein Betragsteil, auch kein Betragsprozent");
  assert.equal(seen.progress.driver, "hours", "Prozent und Stufe nur aus den Stunden");
  assert.equal(seen.progress.percent, seen.progress.hours.percent);
  const listed = (await call("GET", "/api/projects", { headers: viewer })).data.projects;
  assert.ok(listed.every((x) => x.progress.euro === null), "auch die Liste ohne Betragsprozent");
  assert.equal(seen.budgetMinutes, 600, "Stunden sind kein Preis");
  const priced = (await call("GET", `/api/projects/${projectId}`, { headers: pricer })).data;
  assert.equal(priced.budgetCents, 100000);

  assert.equal((await call("POST", "/api/projects", { headers: viewer, body: { customerId, name: "Nein" } })).status, 403);
  assert.equal((await call("PUT", `/api/projects/${projectId}`, { headers: viewer, body: { name: "Nein" } })).status, 403);
  assert.equal((await call("POST", `/api/projects/${projectId}/tasks`, { headers: viewer, body: { title: "Nein" } })).status, 403);
  assert.equal((await call("DELETE", `/api/projects/${projectId}`, { headers: viewer })).status, 403);
  // Zuordnung: „Tickets bearbeiten“ allein reicht nicht.
  const t6 = (await call("POST", "/api/tickets", { body: { customerId, title: "Recht prüfen" } })).data.id;
  const denied = await call("PATCH", `/api/tickets/${t6}`, { headers: viewer, body: { projectId } });
  assert.equal(denied.status, 403);
  assert.match(denied.data.error, /Projekte/);
  assert.equal((await call("PATCH", `/api/tickets/${t6}`, { headers: viewer, body: { priority: "hoch" } })).status, 200, "andere Felder gehen weiter");
  assert.equal((await call("PATCH", `/api/tickets/${t6}`, { headers: editor, body: { projectId } })).status, 200);

  // Betragsbudget nur mit „Preise sehen“: der Bearbeiter ohne Preisrecht bekommt 403, Stunden gehen.
  const noPrice = await call("POST", "/api/projects", { headers: editor, body: { customerId, name: "Ohne Preis", budgetCents: 5000 } });
  assert.equal(noPrice.status, 403);
  const ok = await call("POST", "/api/projects", { headers: editor, body: { customerId, name: "Mit Stunden", budgetHours: 4 } });
  assert.equal(ok.status, 201);
  const put = await call("PUT", `/api/projects/${ok.data.id}`, { headers: editor, body: { status: "aktiv" } });
  assert.equal(put.status, 200);
  const kept = await call("PUT", `/api/projects/${projectId}`, { headers: editor, body: { description: "geändert" } });
  assert.equal(kept.status, 200);
  assert.equal((await call("GET", `/api/projects/${projectId}`, { headers: pricer })).data.budgetCents, 100000, "Budget bleibt, wenn es nicht mitgeschickt wird");
  assert.equal((await call("PUT", `/api/projects/${projectId}`, { headers: pricer, body: { budgetCents: 120000 } })).status, 200);
  assert.equal((await call("GET", `/api/projects/${projectId}`, { headers: pricer })).data.budgetCents, 120000);
  assert.equal((await call("PUT", `/api/projects/${projectId}`, { headers: pricer, body: { budgetCents: 100000 } })).status, 200);
});

test("Filter: Kunde, Status und Suche in der Liste", async () => {
  const all = (await call("GET", "/api/projects")).data.projects;
  assert.ok(all.length >= 3);
  const byCustomer = (await call("GET", `/api/projects?customerId=${otherCustomerId}`)).data.projects;
  assert.equal(byCustomer.length, 0);
  const open = (await call("GET", "/api/projects?status=offen")).data.projects;
  assert.ok(open.every((p) => p.status !== "abgeschlossen"));
  const closed = (await call("GET", "/api/projects?status=abgeschlossen")).data.projects;
  assert.deepEqual(closed.map((p) => p.name), ["Altprojekt"]);
  assert.deepEqual((await call("GET", "/api/projects?q=serverum")).data.projects.map((p) => p.name), ["Serverumzug"]);
  assert.equal((await call("GET", "/api/projects?q=%25")).data.projects.length, 0, "Prozentzeichen ist kein Platzhalter");
});

// --- Kundenakte -------------------------------------------------------------------------------------
test("Kundenakte-Kachel: laufende Projekte gezählt, die stärksten mit Prozent, Wort und Stufe", () => {
  const db = getDb();
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  const items = PROJECTS.summaryItems(db, customer, { url: "https://tickets.example/#/projekte" });
  assert.equal(items[0].kind, "count");
  assert.equal(items[0].label, "Laufende Projekte");
  assert.ok(items[0].value >= 2, "Altprojekt (abgeschlossen) zählt nicht");
  const line = items.find((i) => i.label === "Projekt: Serverumzug");
  assert.ok(line);
  assert.match(line.value, /100 % vom Budget \(Budget überschritten\)/);
  assert.equal(line.severity, "critical");
  assert.ok(!items.some((i) => /€/.test(String(i.value))), "keine Beträge in der Kachel");
  const none = PROJECTS.summaryItems(db, db.prepare("SELECT * FROM customers WHERE id = ?").get(otherCustomerId), { url: "x" });
  assert.deepEqual(none, []);
  const con = require("../lib/console");
  const all = con.summaryItems(db, { customer, baseUrl: "https://tickets.example", projects: { withPrices: true } });
  assert.ok(all.slice(0, 5).some((i) => i.label === "Laufende Projekte"));
  // Aufrufer ohne „projekte.sehen": keine Projektzeilen in der Kundenakte.
  const blind = con.summaryItems(db, { customer, baseUrl: "https://tickets.example", projects: null });
  assert.ok(!blind.some((i) => i.label === "Laufende Projekte" || String(i.label).startsWith("Projekt: ")), "ohne Projektrecht keine Projektzeilen");
});

test("Budget ohne Preisrecht: nur das Stunden-Prozent zählt, ein reines Betragsbudget bleibt verborgen", () => {
  const both = PROJECTS.progress({ budgetMinutes: 600, budgetCents: 100000, usedMinutes: 120, usedCents: 90000, withPrices: false });
  assert.equal(both.euro, null);
  assert.equal(both.percent, 20, "20 % der Stunden, nicht 90 % des Betrags");
  assert.equal(both.state, "ok");
  assert.equal(both.driver, "hours");
  const onlyAmount = PROJECTS.progress({ budgetCents: 50000, usedCents: 60000, usedMinutes: 30, withPrices: false });
  assert.equal(onlyAmount.percent, null);
  assert.equal(onlyAmount.state, "none");
  assert.equal(onlyAmount.amountHidden, true);
  assert.match(onlyAmount.word, /Preisrecht/);
  const db = getDb();
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  const items = PROJECTS.summaryItems(db, customer, { url: "x", withPrices: false });
  const line = items.find((i) => i.label === "Projekt: Serverumzug");
  assert.ok(line);
  const p = db.prepare("SELECT * FROM projects WHERE name = 'Serverumzug'").get();
  const usage = PROJECTS.usageFor(db, [p.id]).get(p.id);
  const hoursPct = PROJECTS.percentOf(usage.minutes, p.budget_minutes);
  assert.match(String(line.value), new RegExp(`${hoursPct} % vom Budget`), "Kachel ohne Preisrecht rechnet nur mit Stunden");
});

// --- Abrechnung: nur Anzeige --------------------------------------------------------------------------
test("Abrechnungsvorschau: Projekt je Position als Anzeige, Beträge und Summen unverändert", async () => {
  const month = "2026-03";
  const draftOf = async () => (await call("GET", `/api/billing/preview?month=${month}&customerId=${customerId}`)).data;
  const withProject = await draftOf();
  assert.ok(withProject.items.length > 0);
  const zeit = withProject.items.filter((it) => it.kind === "zeit" && it.ticketId);
  assert.ok(zeit.some((it) => it.projectName === "Serverumzug" && it.projectId === projectId));
  // Ticket herauslösen → Anzeige weg, Betrag je verbleibender Position gleich.
  await call("PATCH", `/api/tickets/${t1}`, { body: { projectId: null } });
  const without = await draftOf();
  const t1Items = without.items.filter((it) => it.ticketId === t1);
  assert.ok(t1Items.length > 0 && t1Items.every((it) => it.projectName === null));
  const strip = (items) => items.map((it) => ({ position: it.position, text: it.text, qtyMilli: it.qtyMilli, amountCents: it.amountCents }));
  assert.deepEqual(strip(without.items), strip(withProject.items), "das Projekt ändert keine Position");
  assert.equal(without.totals.netCents, withProject.totals.netCents);
  await call("PATCH", `/api/tickets/${t1}`, { body: { projectId } });

  // Der Lauf: das Projekt kommt nur als Anzeige aus dem aktuellen Ticket dazu (nie in den Beleg).
  const run = (await call("POST", "/api/billing/runs", { body: { customerId, from: "2026-03-01", to: "2026-03-31" } })).data.run;
  const detail = (await call("GET", `/api/billing/runs/${run.id}`)).data;
  assert.ok(detail.items.some((it) => it.projectName === "Serverumzug"));
  const billing = fs.readFileSync(path.join(__dirname, "..", "public", "billing.js"), "utf8");
  assert.match(billing, /billingByProjectHtml\(run\.items\)/);
  assert.match(billing, /billingProjectBadge\(it\)/);
});

// --- Löschen ----------------------------------------------------------------------------------------
test("Projekt löschen: Tickets bleiben, verlieren nur die Zuordnung; Aufgaben gehen mit", async () => {
  const id = (await call("POST", "/api/projects", { body: { customerId, name: "Kurzlebig" } })).data.id;
  const t7 = (await call("POST", "/api/tickets", { body: { customerId, title: "Bleibt" } })).data.id;
  await call("PATCH", `/api/tickets/${t7}`, { body: { projectId: id } });
  await call("POST", `/api/projects/${id}/tasks`, { body: { title: "Weg" } });
  assert.equal((await call("DELETE", `/api/projects/${id}`)).status, 200);
  assert.equal((await call("GET", `/api/projects/${id}`)).status, 404);
  const t = (await call("GET", `/api/tickets/${t7}`)).data;
  assert.equal(t.projectId, null);
  assert.ok(t.events.some((e) => e.kind === "project" && e.payload.deleted));
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM project_tasks WHERE project_id = ?").get(id).n, 0);
});

test("Kunde im Papierkorb: Projekte verschwinden aus Liste und Direktaufruf", async () => {
  const cid = (await call("POST", "/api/customers", { body: { name: "Papierkorb AG" } })).data.id;
  const pid = (await call("POST", "/api/projects", { body: { customerId: cid, name: "Unsichtbar" } })).data.id;
  getDb().prepare("UPDATE customers SET active = 0 WHERE id = ?").run(cid);
  assert.ok(!(await call("GET", "/api/projects")).data.projects.some((p) => p.id === pid));
  assert.equal((await call("GET", `/api/projects/${pid}`)).status, 404);
  getDb().prepare("UPDATE customers SET active = 1 WHERE id = ?").run(cid);
});

test("Betrag: Vertrag des Tickets, wenn die Buchung keinen trägt; enthaltene Zeit wird als solche gemeldet", async () => {
  const pr = (await call("POST", "/api/projects", { body: { customerId, name: "Satz-Fallback", status: "aktiv" } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Buchung ohne Vertrag" } })).data.id;
  assert.equal((await call("PATCH", `/api/tickets/${t}`, { body: { projectId: pr } })).status, 200);
  await addTime(t, 60);
  getDb().prepare("UPDATE time_entries SET contract_id = NULL WHERE ticket_id = ?").run(t);
  const d = (await call("GET", `/api/projects/${pr}`)).data;
  assert.equal(d.usedCents, 10000, "1 h zu 100 € vom Vertrag des Tickets");
  assert.equal(d.includedMinutes, 0);

  const flat = (await call("POST", "/api/contracts", { body: { customerId, name: "Flatrate", kind: "flatrate", period: "monat", periodStart: "2026-01-01", hoursIncluded: 40 } })).data.id;
  const pr2 = (await call("POST", "/api/projects", { body: { customerId, name: "Zeit enthalten", status: "aktiv" } })).data.id;
  const t2b = (await call("POST", "/api/tickets", { body: { customerId, contractId: flat, title: "Im Vertrag enthalten" } })).data.id;
  assert.equal((await call("PATCH", `/api/tickets/${t2b}`, { body: { projectId: pr2 } })).status, 200);
  await addTime(t2b, 90);
  const d2 = (await call("GET", `/api/projects/${pr2}`)).data;
  assert.equal(d2.usedCents, 0);
  assert.equal(d2.includedMinutes, 90, "die Oberfläche kann erklären, warum 0,00 € dasteht");
  assert.equal(d2.openPriceEntries, 0);
});
