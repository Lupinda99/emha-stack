// Paket D3, Teil B: Ticketvorlagen mit Aufgaben (Migration 54). Die Aufgaben liegen weiter in
// ticket_checklist (je Ticket) bzw. checklist_json (in der Vorlage). Neu: Gruppe, „vor dem Schließen
// erledigen“ und aktiv an der Vorlage; Aufgaben nachträglich aus einer Vorlage; Verlaufseintrag beim
// Abhaken; Reihenfolge per Befehl; Rückfrage/Sperre beim Schließen; Portal sieht nichts davon;
// API v1 (GET /tickets/:id/tasks, POST /tickets/:id/tasks/:taskId/done).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-d3b-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3572";
process.env.API_RATE_MAX = "1000";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "settings", "know", "runbooks", "emergency", "share", "status");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "STACK_PERMS_STRICT"]) delete process.env[k];

const PERMS = require("@emha/stack-core/stack-perms");
const portalContext = require("@emha/stack-core/portal-context");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ALL = PERMS.ALL_KEYS;
const ROLES = {
  "v.verwalter": ALL,
  // Techniker: alles Übliche, aber keine Stammdatenverwaltung.
  "t.tech": ALL.filter((k) => k !== "stammdaten.verwalten"),
  // Lesende: sehen alle Tickets und dürfen kommentieren, aber nicht bearbeiten.
  "l.leser": ["tickets.alle-sehen", "tickets.kommentieren"],
};
const fakeSettings = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; return res.end("{}"); }
  const u = new URL(req.url, "http://x");
  const user = u.searchParams.get("user");
  if (u.pathname === "/api/internal/permissions") return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] || [] }));
  if (u.pathname === "/api/internal/user-security") return res.end(JSON.stringify({ username: user, active: true }));
  res.statusCode = 404;
  res.end("{}");
});

const H = (user, groups = "tool-tickets") => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": user, "X-Authentik-Groups": groups });
const ADMIN = H("a.admin", "admins|tool-tickets");
const VERW = H("v.verwalter");
const TECH = H("t.tech");
const LESER = H("l.leser");
const CADDY = { "X-Internal-Auth": "test" };

let app, server, base, db;
async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}
const api = (method, url, key, body) => call(method, `/api/public/v1${url}`, { body, headers: { ...CADDY, ...(key ? { Authorization: `Bearer ${key}` } : {}) } });
const getTicket = async (id) => (await call("GET", `/api/tickets/${id}`, { headers: VERW })).data;
const tasksOf = async (id) => (await getTicket(id)).checklist;

const NEWBIE = ["Benutzerkonto anlegen", "Postfach einrichten", "Notebook aufsetzen", "Telefon zuweisen", "Zugang zu Fachanwendungen", "Einweisung terminieren", "Übergabeprotokoll unterschreiben lassen", "Eintrag im Gerätebestand"];
let customerId, teamA, teamB, newbieId, plainId, inactiveId;

before(async () => {
  await new Promise((r) => fakeSettings.listen(3572, "127.0.0.1", r));
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  for (const u of ["a.admin", "v.verwalter", "t.tech", "l.leser"]) db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, 1)").run(u, u, `${u}@example.test`);
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = 'cust-central-1' WHERE id = ?").run(customerId);
  teamA = (await call("POST", "/api/teams", { body: { name: "Arbeitsplätze", members: ["t.tech"] } })).data.id;
  teamB = (await call("POST", "/api/teams", { body: { name: "Netzwerk", members: ["t.tech"] } })).data.id;
});
after(() => { server.close(); fakeSettings.close(); app.publicApi && app.publicApi.dispatcher.close(); });

test("Ticket-Vorlage: Gruppe, „vor dem Schließen erledigen“, aktiv; Prüfung vor dem Speichern", async () => {
  const mk = { name: "Neuer Mitarbeiter einrichten", title: "Arbeitsplatz einrichten", description: "Name, Abteilung, Starttermin ergänzen.", priority: "normal", category: "Änderung", checklist: NEWBIE, teamId: teamA, requireChecklistBeforeClose: true, active: true };
  assert.equal((await call("POST", "/api/templates", { headers: TECH, body: mk })).status, 403, "Stammdaten verwalten nötig");
  const r = await call("POST", "/api/templates", { headers: VERW, body: mk });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  newbieId = r.data.id;
  const t = (await call("GET", `/api/templates/${newbieId}`, { headers: TECH })).data;
  assert.equal(t.teamId, teamA);
  assert.equal(t.teamName, "Arbeitsplätze");
  assert.equal(t.requireChecklistBeforeClose, true);
  assert.equal(t.active, true);
  assert.equal(t.checklist.length, 8);
  assert.ok(t.updatedAt > 0);
  const plain = await call("POST", "/api/templates", { headers: VERW, body: { name: "Einfach", title: "Einfach", checklist: ["Eins", "Zwei"] } });
  plainId = plain.data.id;
  const p = (await call("GET", `/api/templates/${plainId}`, { headers: TECH })).data;
  assert.equal(p.teamId, null);
  assert.equal(p.requireChecklistBeforeClose, false);
  assert.equal(p.active, true);
  const off = await call("POST", "/api/templates", { headers: VERW, body: { name: "Stillgelegt", title: "Alt", checklist: ["x"], active: false } });
  inactiveId = off.data.id;
  const bad = [
    [{ teamId: 99999 }, /Gruppe/],
    [{ teamId: "abc" }, /Gruppe/],
    [{ requireChecklistBeforeClose: "ja" }, /erledigen|Pflicht/i],
    [{ active: 1 }, /aktiv/i],
  ];
  for (const [extra, re] of bad) {
    const x = await call("POST", "/api/templates", { headers: VERW, body: { name: `Fehler ${JSON.stringify(extra)}`, title: "T", ...extra } });
    assert.equal(x.status, 400, JSON.stringify(extra));
    assert.match(x.data.error, re);
  }
  const upd = await call("PUT", `/api/templates/${plainId}`, { headers: VERW, body: { name: "Einfach", title: "Einfach", checklist: ["Eins", "Zwei"], teamId: teamB, requireChecklistBeforeClose: true } });
  assert.equal(upd.status, 200);
  const after = (await call("GET", `/api/templates/${plainId}`, { headers: TECH })).data;
  assert.equal(after.teamId, teamB);
  assert.equal(after.requireChecklistBeforeClose, true);
  await call("PUT", `/api/templates/${plainId}`, { headers: VERW, body: { name: "Einfach", title: "Einfach", checklist: ["Eins", "Zwei"] } });
  const reset = (await call("GET", `/api/templates/${plainId}`, { headers: TECH })).data;
  assert.equal(reset.teamId, null, "ohne Angabe wird die Gruppe geleert");
  assert.equal(reset.requireChecklistBeforeClose, false);
});

test("Ticket aus Vorlage: Aufgaben in Reihenfolge, Gruppe aus der Vorlage, Pflicht übernommen, Verlauf", async () => {
  const r = await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Arbeitsplatz für Frau Muster", templateId: newbieId } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const t = await getTicket(r.data.id);
  assert.deepEqual(t.checklist.map((i) => i.text), NEWBIE);
  assert.ok(t.checklist.every((i, k, a) => k === 0 || i.position > a[k - 1].position), "Positionen steigen");
  assert.equal(t.checklistDone, 0);
  assert.equal(t.requireChecklistBeforeClose, true);
  assert.equal(t.teamId, teamA, "Gruppe der Vorlage");
  assert.ok(t.events.some((e) => e.kind === "template" && e.payload.name === "Neuer Mitarbeiter einrichten"));
  assert.ok(t.events.some((e) => e.kind === "team"));
  // Ausdrücklich gewählte Gruppe geht vor.
  const r2 = await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Zweiter", templateId: newbieId, teamId: teamB } });
  assert.equal((await getTicket(r2.data.id)).teamId, teamB);
  // Ohne Vorlage: keine Pflicht.
  const r3 = await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Ohne Vorlage" } });
  assert.equal((await getTicket(r3.data.id)).requireChecklistBeforeClose, false);
});

test("Inaktive Vorlage lässt sich nicht mehr verwenden", async () => {
  const r = await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Mit stillgelegter Vorlage", templateId: inactiveId } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /nicht aktiv/);
});

let t1;
test("Aufgaben nachträglich aus einer Vorlage: angehängt, Pflicht übernommen, Verlauf, Prüfungen", async () => {
  t1 = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Nachträglich" } })).data.id;
  const own = await call("POST", `/api/tickets/${t1}/checklist`, { headers: TECH, body: { text: "Eigene Aufgabe" } });
  assert.equal(own.status, 201);
  const r = await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: plainId } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.checklist.map((i) => i.text), ["Eigene Aufgabe", "Eins", "Zwei"]);
  assert.equal(r.data.requireChecklistBeforeClose, false);
  const withFlag = await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: newbieId } });
  assert.equal(withFlag.status, 200);
  assert.equal(withFlag.data.checklist.length, 11);
  assert.equal(withFlag.data.requireChecklistBeforeClose, true, "die Pflicht der Vorlage gilt jetzt auch hier");
  assert.ok((await getTicket(t1)).events.some((e) => e.kind === "tasks_template" && e.payload.name === "Einfach" && e.payload.count === 2));
  assert.equal((await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: 99999 } })).status, 404);
  assert.equal((await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: {} })).status, 400);
  const off = await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: inactiveId } });
  assert.equal(off.status, 400);
  assert.match(off.data.error, /nicht aktiv/);
  const empty = (await call("POST", "/api/templates", { headers: VERW, body: { name: "Ohne Aufgaben", title: "Leer" } })).data.id;
  const none = await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: empty } });
  assert.equal(none.status, 400);
  assert.match(none.data.error, /keine Aufgaben/);
  assert.equal((await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: LESER, body: { templateId: plainId } })).status, 403, "Tickets bearbeiten nötig");
  // 50 Aufgaben je Ticket: der Rest passt nicht mehr.
  const big = (await call("POST", "/api/templates", { headers: VERW, body: { name: "Groß", title: "Groß", checklist: Array.from({ length: 45 }, (_, i) => `Punkt ${i + 1}`) } })).data.id;
  const over = await call("POST", `/api/tickets/${t1}/checklist/from-template`, { headers: TECH, body: { templateId: big } });
  assert.equal(over.status, 400);
  assert.match(over.data.error, /50/);
  assert.equal((await tasksOf(t1)).length, 11, "nichts halb angelegt");
});

test("Abhaken: Verlaufseintrag mit Text und Person, erneutes Abhaken ändert nichts, Wiederöffnen steht auch im Verlauf", async () => {
  const items = await tasksOf(t1);
  const first = items[0];
  const done = await call("PATCH", `/api/checklist/${first.id}`, { headers: TECH, body: { done: true } });
  assert.equal(done.status, 200);
  assert.equal(done.data.checklist[0].done, true);
  const doneAt = done.data.checklist[0].doneAt;
  const again = await call("PATCH", `/api/checklist/${first.id}`, { headers: VERW, body: { done: true } });
  assert.equal(again.data.checklist[0].doneBy, "t.tech", "wer zuerst abgehakt hat, bleibt stehen");
  assert.equal(again.data.checklist[0].doneAt, doneAt);
  let events = (await getTicket(t1)).events.filter((e) => e.kind === "task");
  assert.equal(events.length, 1);
  assert.deepEqual({ text: events[0].payload.text, done: events[0].payload.done }, { text: "Eigene Aufgabe", done: true });
  assert.equal(events[0].actor, "t.tech");
  await call("PATCH", `/api/checklist/${first.id}`, { headers: TECH, body: { done: false } });
  events = (await getTicket(t1)).events.filter((e) => e.kind === "task");
  assert.equal(events.length, 2);
  assert.equal(events[1].payload.done, false);
  // Nur umbenennen schreibt keinen Verlauf.
  await call("PATCH", `/api/checklist/${first.id}`, { headers: TECH, body: { text: "Eigene Aufgabe (neu)" } });
  assert.equal((await getTicket(t1)).events.filter((e) => e.kind === "task").length, 2);
  assert.equal((await call("PATCH", `/api/checklist/${first.id}`, { headers: LESER, body: { done: true } })).status, 403);
});

test("Reihenfolge: eine Stelle hoch oder runter, am Rand passiert nichts, Unsinn wird abgelehnt", async () => {
  const t = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Reihenfolge", templateId: plainId } })).data.id;
  const [a, b] = await tasksOf(t);
  assert.deepEqual([a.text, b.text], ["Eins", "Zwei"]);
  const down = await call("PATCH", `/api/checklist/${a.id}`, { headers: TECH, body: { move: "down" } });
  assert.equal(down.status, 200);
  assert.deepEqual(down.data.checklist.map((i) => i.text), ["Zwei", "Eins"]);
  assert.deepEqual((await tasksOf(t)).map((i) => i.text), ["Zwei", "Eins"], "bleibt gespeichert");
  assert.deepEqual((await call("PATCH", `/api/checklist/${a.id}`, { headers: TECH, body: { move: "down" } })).data.checklist.map((i) => i.text), ["Zwei", "Eins"], "unten bleibt unten");
  assert.deepEqual((await call("PATCH", `/api/checklist/${a.id}`, { headers: TECH, body: { move: "up" } })).data.checklist.map((i) => i.text), ["Eins", "Zwei"]);
  assert.deepEqual((await call("PATCH", `/api/checklist/${a.id}`, { headers: TECH, body: { move: "up" } })).data.checklist.map((i) => i.text), ["Eins", "Zwei"], "oben bleibt oben");
  assert.equal((await call("PATCH", `/api/checklist/${a.id}`, { headers: TECH, body: { move: "seitwärts" } })).status, 400);
  // Gleiche Positionen (Altbestand) werden beim Verschieben sauber durchnummeriert.
  db.prepare("UPDATE ticket_checklist SET position = 0 WHERE ticket_id = ?").run(t);
  const fixed = await call("PATCH", `/api/checklist/${b.id}`, { headers: TECH, body: { move: "up" } });
  assert.deepEqual(fixed.data.checklist.map((i) => i.text), ["Zwei", "Eins"]);
  assert.equal(new Set(fixed.data.checklist.map((i) => i.position)).size, 2);
});

test("Schließen mit offenen Pflicht-Aufgaben: ohne Bestätigung 409, mit Bestätigung geht es und steht im Verlauf", async () => {
  const t = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Pflicht", templateId: newbieId } })).data.id;
  for (const status of ["geschlossen", "geloest"]) {
    const blocked = await call("PATCH", `/api/tickets/${t}`, { headers: TECH, body: { status } });
    assert.equal(blocked.status, 409, status);
    assert.equal(blocked.data.code, "tasks_open");
    assert.equal(blocked.data.openTasks, 8);
    assert.match(blocked.data.error, /8 Aufgaben/);
  }
  assert.notEqual((await getTicket(t)).status, "geschlossen");
  assert.equal((await call("PATCH", `/api/tickets/${t}`, { headers: TECH, body: { status: "geschlossen", confirmOpenTasks: "ja" } })).status, 400);
  // Wer nicht bearbeiten darf, kommt auch mit Bestätigung nicht durch.
  assert.equal((await call("PATCH", `/api/tickets/${t}`, { headers: LESER, body: { status: "geschlossen", confirmOpenTasks: true } })).status, 403);
  // Einen Teil erledigen: die Rückfrage nennt nur den Rest.
  const items = await tasksOf(t);
  for (const i of items.slice(0, 3)) await call("PATCH", `/api/checklist/${i.id}`, { headers: TECH, body: { done: true } });
  const some = await call("PATCH", `/api/tickets/${t}`, { headers: TECH, body: { status: "geschlossen" } });
  assert.equal(some.data.openTasks, 5);
  const ok = await call("PATCH", `/api/tickets/${t}`, { headers: TECH, body: { status: "geschlossen", confirmOpenTasks: true } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const closed = await getTicket(t);
  assert.equal(closed.status, "geschlossen");
  const ev = closed.events.filter((e) => e.kind === "status").pop();
  assert.equal(ev.payload.to, "geschlossen");
  assert.equal(ev.payload.offeneAufgaben, 5, "im Verlauf steht, wie viele Aufgaben offen waren");
});

test("Schließen ohne Pflicht oder mit allem erledigt fragt nicht", async () => {
  const noFlag = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Ohne Pflicht" } })).data.id;
  await call("POST", `/api/tickets/${noFlag}/checklist`, { headers: TECH, body: { text: "Offene Aufgabe ohne Pflicht" } });
  assert.equal((await call("PATCH", `/api/tickets/${noFlag}`, { headers: TECH, body: { status: "geschlossen" } })).status, 200);
  const allDone = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Alles erledigt", templateId: plainId } })).data.id;
  await call("PATCH", `/api/tickets/${allDone}`, { headers: TECH, body: { status: "offen" } });
  await call("POST", `/api/tickets/${allDone}/checklist/from-template`, { headers: TECH, body: { templateId: newbieId } });
  for (const i of await tasksOf(allDone)) await call("PATCH", `/api/checklist/${i.id}`, { headers: TECH, body: { done: true } });
  assert.equal((await call("PATCH", `/api/tickets/${allDone}`, { headers: TECH, body: { status: "geschlossen" } })).status, 200);
  // Öffnen ist nie gesperrt.
  assert.equal((await call("PATCH", `/api/tickets/${allDone}`, { headers: TECH, body: { status: "offen" } })).status, 200);
});

test("Massenaktion: Schließen wird für Tickets mit offenen Pflicht-Aufgaben abgelehnt, nichts wird halb geändert", async () => {
  const a = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Bulk A (Pflicht)", templateId: newbieId } })).data.id;
  const b = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Bulk B" } })).data.id;
  const r = await call("POST", "/api/tickets/bulk", { headers: VERW, body: { ticketIds: [a, b], status: "geschlossen" } });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.code, "tasks_open");
  assert.match(r.data.error, new RegExp(`T-${(await getTicket(a)).number}`));
  assert.notEqual((await getTicket(b)).status, "geschlossen");
  const ok = await call("POST", "/api/tickets/bulk", { headers: VERW, body: { ticketIds: [b], status: "geschlossen" } });
  assert.equal(ok.status, 200);
});

test("Neues Ticket und sofort erledigt erfassen: bei Pflicht-Aufgaben abgelehnt, kein halbes Ticket", async () => {
  const before = (await call("GET", "/api/tickets", { headers: VERW })).data.total;
  const r = await call("POST", "/api/tickets", {
    headers: VERW,
    body: { customerId, title: "Sofort erledigt", templateId: newbieId, activity: { minutes: 15, description: "Erledigt", workedOn: new Date().toISOString().slice(0, 10) } },
  });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.code, "tasks_open");
  assert.equal((await call("GET", "/api/tickets", { headers: VERW })).data.total, before);
});

test("Portal und Statuslink zeigen keine Aufgaben", async () => {
  const t = (await call("POST", "/api/tickets", { headers: TECH, body: { customerId, title: "Portal-Ticket", description: "Drucker", reporterName: "Petra Ostermann", reporterEmail: "petra@ostermann.example", templateId: newbieId } })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = 'contact-petra', portal_visible = 1 WHERE id = ?").run(t);
  const [first] = await tasksOf(t);
  await call("PATCH", `/api/checklist/${first.id}`, { headers: TECH, body: { done: true } });
  const ref = db.prepare("SELECT portal_ref, public_token FROM tickets WHERE id = ?").get(t);
  const ctx = portalContext.sign({ contactCentralId: "contact-petra", customerCentralId: "cust-central-1", scope: "all", portalEnabledAt: 1, name: null, email: null }, process.env.PORTAL_CONTEXT_SECRET);
  const portal = await call("GET", `/api/internal/portal/tickets/${ref.portal_ref}`, { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctx }) });
  assert.equal(portal.status, 200, portal.text);
  const pub = await call("GET", `/api/public/ticket/${ref.public_token}`, { headers: CADDY });
  assert.equal(pub.status, 200, pub.text);
  for (const [name, res] of [["Portal", portal], ["Statuslink", pub]]) {
    for (const word of ["Benutzerkonto anlegen", "Postfach einrichten", "checklist", "Checkliste", "tasks", "Aufgabe", "require"]) {
      assert.ok(!res.text.includes(word), `${name}: „${word}“ darf nicht vorkommen`);
    }
  }
  assert.ok(!portal.text.includes("tasks_template") && !portal.text.includes('"task"'), "auch keine Verlaufseinträge dazu");
});

test("Webhook: Aufgaben-Verlauf läuft über ticket.updated (kein eigenes Ereignis nötig)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "webhooks.js"), "utf8");
  assert.match(src, /updated\.get\(e\.ticket_id\)\.add\(e\.kind\)/, "jede Verlaufsart außer created fließt in ticket.updated");
  assert.doesNotMatch(src, /task/i);
});

// --- API v1 -------------------------------------------------------------------------------------------
const keys = {};
async function newKey(user, scopes) {
  const r = await call("POST", "/api/settings/api-keys", { headers: H(user, "admins"), body: { name: `Schlüssel ${user} ${Object.keys(keys).length}`, scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.apiKey;
}
let apiTicket, apiTasks;

test("API v1: GET /tickets/:id/tasks liefert die Aufgaben mit Fortschritt, nur mit Bereich tickets:read", async () => {
  keys.full = await newKey("v.verwalter", ["tickets:read", "tickets:write", "comments:write", "time:write", "customers:read"]);
  keys.read = await newKey("v.verwalter", ["tickets:read"]);
  keys.write = await newKey("v.verwalter", ["tickets:write"]);
  keys.leser = await newKey("l.leser", ["tickets:read", "tickets:write"]);
  apiTicket = (await call("POST", "/api/tickets", { headers: VERW, body: { customerId, title: "API-Aufgaben", templateId: newbieId } })).data.id;
  const r = await api("GET", `/tickets/${apiTicket}/tasks`, keys.read);
  assert.equal(r.status, 200, r.text);
  apiTasks = r.data.data;
  assert.equal(apiTasks.length, 8);
  assert.deepEqual(Object.keys(apiTasks[0]).sort(), ["done", "doneAt", "doneBy", "id", "position", "text"]);
  assert.equal(apiTasks[0].text, "Benutzerkonto anlegen");
  assert.equal(apiTasks[0].done, false);
  assert.equal(apiTasks[0].doneAt, null);
  assert.deepEqual(r.data.summary, { total: 8, done: 0, open: 8, requiredBeforeClose: true });
  assert.equal(r.data.nextCursor, null);
  assert.equal((await api("GET", `/tickets/${apiTicket}/tasks`, keys.write)).status, 403, "Bereich tickets:read fehlt");
  assert.equal((await api("GET", `/tickets/${apiTicket}/tasks`, null)).status, 401);
  assert.equal((await api("GET", "/tickets/99999/tasks", keys.read)).status, 404);
});

test("API v1: POST …/tasks/:taskId/done hakt ab (Bereich tickets:write, Recht „Tickets bearbeiten“), idempotent, nur eigene Aufgaben des Tickets", async () => {
  const id = apiTasks[0].id;
  const r = await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.full, {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.data.id, id);
  assert.equal(r.data.data.done, true);
  assert.equal(r.data.data.doneBy, "v.verwalter");
  assert.ok(r.data.data.doneAt);
  assert.deepEqual(r.data.summary, { total: 8, done: 1, open: 7, requiredBeforeClose: true });
  const again = await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.full, {});
  assert.equal(again.status, 200);
  assert.equal(again.data.data.doneAt, r.data.data.doneAt, "zweiter Aufruf ändert nichts");
  assert.equal((await getTicket(apiTicket)).events.filter((e) => e.kind === "task").length, 1);
  const reopened = await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.full, { done: false });
  assert.equal(reopened.data.data.done, false);
  assert.equal((await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.full, { done: "ja" })).status, 400);
  assert.equal((await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.read, {})).status, 403, "ohne tickets:write");
  assert.equal((await api("POST", `/tickets/${apiTicket}/tasks/${id}/done`, keys.leser, {})).status, 403, "Besitzer darf Tickets nicht bearbeiten");
  assert.equal((await api("POST", `/tickets/${apiTicket}/tasks/99999/done`, keys.full, {})).status, 404);
  const other = (await call("POST", "/api/tickets", { headers: VERW, body: { customerId, title: "Anderes Ticket", templateId: plainId } })).data.id;
  const foreignTask = (await tasksOf(other))[0].id;
  assert.equal((await api("POST", `/tickets/${apiTicket}/tasks/${foreignTask}/done`, keys.full, {})).status, 404, "Aufgabe eines anderen Tickets");
  assert.equal((await api("POST", `/tickets/99999/tasks/${id}/done`, keys.full, {})).status, 404);
});

test("API v1: Status auf geschlossen wird bei offenen Pflicht-Aufgaben mit 409 abgelehnt", async () => {
  const r = await api("POST", `/tickets/${apiTicket}/status`, keys.full, { status: "geschlossen" });
  assert.equal(r.status, 409);
  assert.equal(r.data.error.code, "conflict");
  assert.match(r.data.error.message, /Aufgaben/);
  assert.notEqual((await getTicket(apiTicket)).status, "geschlossen");
  for (const t of await tasksOf(apiTicket)) await api("POST", `/tickets/${apiTicket}/tasks/${t.id}/done`, keys.full, {});
  assert.equal((await api("POST", `/tickets/${apiTicket}/status`, keys.full, { status: "geschlossen" })).status, 200);
});

test("OpenAPI beschreibt die beiden Aufgaben-Pfade mit Bereichen", async () => {
  const doc = (await api("GET", "/openapi.json", null)).data;
  const get = doc.paths["/tickets/{id}/tasks"].get;
  const post = doc.paths["/tickets/{id}/tasks/{taskId}/done"].post;
  assert.ok(get && post);
  assert.match(JSON.stringify(get), /tickets:read/);
  assert.match(JSON.stringify(post), /tickets:write/);
  assert.ok(post.parameters.some((p) => p.name === "taskId"));
  assert.ok(get.responses["200"] && post.responses["200"] && post.responses["404"]);
  assert.ok(doc.components.schemas.Task, "Schema Task");
});
