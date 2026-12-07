// Paket D2 wiederkehrend (2026-10-01): Routen über HTTP — Erkennung beim Anlegen und beim
// Alarm-Eingang, Marker in der Ticketakte, Übersicht, Problem-Ticket anlegen / hinzufügen,
// Eltern/Kind, Mitlösen, Ignorieren, Wissenssuche, Rechte (tickets.bearbeiten), interne Route für
// doku (Absender doku, Kundenfilter), Cockpit-Zahl, Attention und Ereignis.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return { priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), pub: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
}
const APPS = ["tickets", "customers", "doku", "know", "settings"]; // settings: Rechte-Abfrage (canCall)
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-recurrence-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.SERVICE_KEY_TICKETS = KEYS.tickets.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

// Nachgebautes settings (Rechte): c.lesen sieht alles, darf aber nichts bearbeiten.
const ROLES = { "c.lesen": ["tickets.alle-sehen", "tickets.kommentieren"], "c.bericht": ["tickets.alle-sehen", "abrechnung.sehen"] };
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  res.setHeader("content-type", "application/json");
  const permissions = ROLES[user];
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});
// Nachgebautes know: merkt sich die Suchanfrage.
const knowQueries = [];
const know = http.createServer((req, res) => {
  const q = new URL(req.url, "http://x").searchParams.get("q");
  knowQueries.push(q);
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ items: [{ id: "k1", title: "Druckertreiber nach Update zurücksetzen", url: "https://know.example.test/#/e/k1" }] }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const sa = require("@emha/stack-core/service-auth");
const R = require("../lib/recurrence");

const who = (username, groups = "tool-tickets") => ({
  "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups,
});
const ADMIN = who("a.schmidt", "admins");
const READER = who("c.lesen");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "tickets", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });
const CONSOLE_ADMIN = { "X-Console-Actor": "a.schmidt", "X-Console-Groups": "admins" };

let server;
let base;
let app;
let musterbau;
let kanzlei;
const state = {};

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const newTicket = async (title, extra = {}) => (await call("POST", "/api/tickets", { body: { customerId: musterbau, title, priority: "normal", category: "Störung", ...extra } })).data.id;

before(async () => {
  for (const s of [settings, know]) {
    s.listen(0);
    await new Promise((r) => s.once("listening", r));
  }
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  process.env.KNOW_URL = `http://127.0.0.1:${know.address().port}`;
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  // Mit CUSTOMERS_INTERNAL_SECRET legt POST /api/customers im (hier nicht erreichbaren) Kundenstamm
  // an — die beiden Kunden kommen deshalb wie nach einem Abgleich direkt in die Tabelle.
  const db = getDb();
  const add = db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)");
  musterbau = Number(add.run("Musterbau GmbH", Date.now(), "c-1").lastInsertRowid);
  kanzlei = Number(add.run("Kanzlei Muster & Partner", Date.now(), "c-2").lastInsertRowid);
});
after(async () => {
  await app.settleFollowUps().catch(() => {});
  server.close();
  settings.close();
  know.close();
});

test("Anlegen: das dritte ähnliche Ticket trägt den Marker „Wiederkehrend (3× in 60 Tagen)“", async () => {
  state.incidents = [
    await newTicket("Drucker im Büro druckt nicht"),
    await newTicket("Drucker Büro druckt nicht mehr"),
  ];
  assert.equal((await call("GET", `/api/tickets/${state.incidents[1]}`)).data.recurrence, null, "zwei Tickets sind noch kein Muster");
  state.incidents.push(await newTicket("AW: Drucker im Büro druckt nicht"));
  const t = (await call("GET", `/api/tickets/${state.incidents[2]}`)).data;
  assert.ok(t.recurrence, "Marker fehlt");
  assert.equal(t.recurrence.kind, "anfrage");
  assert.equal(t.recurrence.kindWord, "Anfrage wiederholt");
  assert.equal(t.recurrence.count, 3);
  assert.equal(t.recurrence.countText, "3× in 60 Tagen");
  assert.equal(t.recurrence.incidents.length, 3);
  assert.ok(t.recurrence.incidents.every((i) => /^T-\d+$/.test(i.label) && i.statusWord));
  assert.equal(t.recurrence.problem, null);
  assert.equal(t.parent, null);
  assert.deepEqual(t.children, []);
  state.recId = t.recurrence.id;
});

test("Übersicht: Liste mit Kunde, Anzahl und Problem-Wort; Filter Kunde und Art", async () => {
  const all = await call("GET", "/api/recurrences");
  assert.equal(all.status, 200);
  const row = all.data.items.find((r) => r.id === state.recId);
  assert.equal(row.customerName, "Musterbau GmbH");
  assert.equal(row.countText, "3× in 60 Tagen");
  assert.equal(row.problemWord, "–");
  assert.equal((await call("GET", "/api/recurrences?kind=alarm")).data.items.length, 0);
  assert.equal((await call("GET", `/api/recurrences?customerId=${kanzlei}`)).data.items.length, 0);
  assert.equal((await call("GET", "/api/recurrences?kind=quatsch")).status, 400);
  assert.equal((await call("GET", `/api/recurrences/${state.recId}`)).data.incidents.length, 3);
  assert.equal((await call("GET", "/api/recurrences/999999")).status, 404);
});

test("Rechte: ohne „Tickets bearbeiten“ kein Problem-Ticket, kein Ignorieren, kein Einhängen — Lesen geht", async () => {
  for (const [method, url, body] of [
    ["POST", `/api/recurrences/${state.recId}/problem`, {}],
    ["POST", `/api/recurrences/${state.recId}/attach`, { problemId: 1 }],
    ["POST", `/api/recurrences/${state.recId}/dismiss`, { reason: "egal" }],
    ["DELETE", `/api/recurrences/${state.recId}/dismiss`, undefined],
    ["PUT", `/api/tickets/${state.incidents[0]}/parent`, { parentId: null }],
  ]) {
    const r = await call(method, url, { body, headers: READER });
    assert.equal(r.status, 403, `${method} ${url}`);
    assert.equal(r.data.permission, "tickets.bearbeiten");
  }
  // Die Übersicht gehört zur Auswertung (Recht „abrechnung.sehen“); ein einzelnes Muster bleibt lesbar.
  const list = await call("GET", "/api/recurrences", { headers: READER });
  assert.equal(list.status, 403);
  assert.equal(list.data.permission, "abrechnung.sehen");
  assert.equal((await call("GET", `/api/recurrences/${state.recId}`, { headers: READER })).status, 200);
  assert.equal((await call("GET", "/api/recurrences", { headers: who("c.bericht") })).status, 200);
});

test("Problem-Ticket anlegen: Kategorie Problem, Kinder verknüpft, im Portal verborgen; kein zweites", async () => {
  const r = await call("POST", `/api/recurrences/${state.recId}/problem`, { body: {} });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  state.problem = r.data.id;
  assert.match(r.data.label, /^T-\d+$/);
  assert.equal(r.data.attached, 3);
  const p = (await call("GET", `/api/tickets/${state.problem}`)).data;
  assert.equal(p.category, "Problem");
  assert.equal(p.title, "Problem: Drucker im Büro druckt nicht");
  assert.equal(p.portalHidden, true);
  assert.equal(p.assignee, "a.schmidt");
  assert.equal(p.children.length, 3);
  assert.ok(p.children.every((c) => c.statusWord && /^T-\d+$/.test(c.label)));
  assert.ok(p.events.some((e) => e.kind === "problem" && e.payload.aktion === "einzelfall"));
  const child = (await call("GET", `/api/tickets/${state.incidents[0]}`)).data;
  assert.equal(child.parent.id, state.problem);
  assert.equal(child.parent.label, r.data.label);
  assert.equal(child.recurrence.problem.id, state.problem);
  assert.equal(child.recurrence.problem.word, "offen");
  assert.ok(child.events.some((e) => e.kind === "problem" && e.payload.aktion === "eingehaengt"));
  const again = await call("POST", `/api/recurrences/${state.recId}/problem`, { body: {} });
  assert.equal(again.status, 409);
  assert.equal((await call("GET", "/api/recurrences")).data.items.find((x) => x.id === state.recId).problemWord, "offen");
  // Eigener Titel wird geprüft (zu lang → 400).
  assert.equal((await call("POST", `/api/recurrences/${state.recId}/problem`, { body: { title: "x".repeat(400) } })).status, 400);
});

test("Eltern/Kind: einhängen, lösen, Zyklen und Kind-als-Eltern werden abgelehnt", async () => {
  const loose = await newTicket("Neuer Benutzer anlegen", { category: "Anfrage" });
  state.loose = loose;
  const ok = await call("PUT", `/api/tickets/${loose}/parent`, { body: { parentId: state.problem } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await call("GET", `/api/tickets/${state.problem}`)).data.children.length, 4);
  // Ein Eltern kann kein Kind werden, ein Kind kein Eltern, kein Ticket sein eigenes.
  assert.equal((await call("PUT", `/api/tickets/${state.problem}/parent`, { body: { parentId: loose } })).status, 400);
  const other = await newTicket("Monitor flackert", { category: "Anfrage" });
  assert.equal((await call("PUT", `/api/tickets/${other}/parent`, { body: { parentId: loose } })).status, 400);
  assert.equal((await call("PUT", `/api/tickets/${other}/parent`, { body: { parentId: other } })).status, 400);
  const foreign = (await call("POST", "/api/tickets", { body: { customerId: kanzlei, title: "Fremdes Ticket", priority: "normal" } })).data.id;
  assert.equal((await call("PUT", `/api/tickets/${foreign}/parent`, { body: { parentId: state.problem } })).status, 400);
  assert.equal((await call("PUT", `/api/tickets/${other}/parent`, { body: { parentId: 999999 } })).status, 404);
  assert.equal((await call("PUT", `/api/tickets/${other}/parent`, { body: { parentId: "abc" } })).status, 400);
  const off = await call("PUT", `/api/tickets/${loose}/parent`, { body: { parentId: null } });
  assert.equal(off.status, 200);
  assert.equal((await call("GET", `/api/tickets/${state.problem}`)).data.children.length, 3);
  assert.equal((await call("GET", `/api/tickets/${loose}`)).data.parent, null);
});

test("Zu Problem hinzufügen: Auswahl offener Problem-Tickets des Kunden, Vorfälle werden Kinder", async () => {
  const vpn = [await newTicket("VPN-Verbindung bricht ab"), await newTicket("VPN Verbindung bricht ab"), await newTicket("VPN Verbindung bricht ständig ab")];
  const rec = (await call("GET", `/api/tickets/${vpn[2]}`)).data.recurrence;
  assert.ok(rec, "zweites Muster erkannt");
  state.vpnRec = rec.id;
  state.vpn = vpn;
  state.problem2 = await newTicket("Problem: VPN-Gateway", { category: "Problem" });
  const choices = (await call("GET", `/api/problems?customerId=${musterbau}`)).data.items.map((p) => p.id);
  assert.ok(choices.includes(state.problem) && choices.includes(state.problem2));
  assert.equal((await call("GET", `/api/problems?customerId=${kanzlei}`)).data.items.length, 0);
  assert.equal((await call("POST", `/api/recurrences/${rec.id}/attach`, { body: { problemId: vpn[0] } })).status, 400, "ein Vorfall des Musters ist kein Problem-Ticket");
  assert.equal((await call("POST", `/api/recurrences/${rec.id}/attach`, { body: {} })).status, 400);
  const r = await call("POST", `/api/recurrences/${rec.id}/attach`, { body: { problemId: state.problem2 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attached, 3);
  assert.equal((await call("GET", `/api/tickets/${state.problem2}`)).data.children.length, 3);
  // Ein neuer Vorfall nach dem Anlegen: derselbe Weg hängt nur ihn nach.
  const late = await newTicket("VPN Verbindung bricht wieder ab");
  const lateRec = (await call("GET", `/api/tickets/${late}`)).data.recurrence;
  assert.equal(lateRec.id, rec.id);
  assert.equal(lateRec.count, 4);
  assert.equal(lateRec.problem.id, state.problem2);
  assert.ok(lateRec.incidents.some((i) => i.id === late && i.parentId === null));
  const join = await call("POST", `/api/recurrences/${rec.id}/attach`, { body: { problemId: state.problem2 } });
  assert.equal(join.data.attached, 1);
  assert.equal((await call("GET", `/api/tickets/${late}`)).data.parent.id, state.problem2);
});

test("Lösen des Problem-Tickets mit „Kinder mitlösen“: Einzelfälle gelöst, Lösung als interne Notiz übernommen", async () => {
  await call("POST", `/api/tickets/${state.problem}/comments`, { body: { body: "Ursache: Druckertreiber nach Update. Treiber zurückgesetzt.", internal: true } });
  // Ein Einzelfall mit offener Pflicht-Aufgabe (D3) bleibt offen — der geht nur einzeln mit Bestätigung.
  const blocked = await newTicket("Monitor flackert im Empfang", { category: "Hardware" });
  const db = getDb();
  db.prepare("UPDATE tickets SET require_checklist_before_close = 1 WHERE id = ?").run(blocked);
  db.prepare("INSERT INTO ticket_checklist (ticket_id, text, done, position, created_at) VALUES (?, 'Treiber prüfen', 0, 10, ?)").run(blocked, Date.now());
  assert.equal((await call("PUT", `/api/tickets/${blocked}/parent`, { body: { parentId: state.problem } })).status, 200);
  const r = await call("PATCH", `/api/tickets/${state.problem}`, { body: { status: "geloest", resolveChildren: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.notEqual((await call("GET", `/api/tickets/${blocked}`)).data.status, "geloest", "Pflicht-Aufgabe offen: nicht mitgelöst");
  for (const id of state.incidents) {
    const c = (await call("GET", `/api/tickets/${id}`)).data;
    assert.equal(c.status, "geloest", `T ${id}`);
    const note = c.comments.find((x) => x.internal && /Problem-Ticket T-\d+/.test(x.body));
    assert.ok(note, "Notiz fehlt");
    assert.match(note.body, /Treiber zurückgesetzt/);
    assert.ok(c.events.some((e) => e.kind === "problem" && e.payload.aktion === "mitgeloest"));
  }
  assert.equal((await call("GET", `/api/recurrences`)).data.items.find((x) => x.id === state.recId).problemWord, "gelöst");
});

test("Lösen ohne „mitlösen“ lässt die Einzelfälle offen", async () => {
  const r = await call("PATCH", `/api/tickets/${state.problem2}`, { body: { status: "geloest" } });
  assert.equal(r.status, 200);
  for (const id of state.vpn) assert.notEqual((await call("GET", `/api/tickets/${id}`)).data.status, "geloest");
  assert.equal((await call("PATCH", `/api/tickets/${state.problem2}`, { body: { resolveChildren: "ja" } })).status, 400);
});

test("Ignorieren mit Grund: Muster verschwindet aus Liste und Marker, „Wieder anzeigen“ holt es zurück", async () => {
  assert.equal((await call("POST", `/api/recurrences/${state.vpnRec}/dismiss`, { body: {} })).status, 400);
  const r = await call("POST", `/api/recurrences/${state.vpnRec}/dismiss`, { body: { reason: "Provider-Störung, kein eigenes Problem" } });
  assert.equal(r.status, 200);
  assert.ok(!(await call("GET", "/api/recurrences")).data.items.some((x) => x.id === state.vpnRec));
  const dismissed = (await call("GET", "/api/recurrences?dismissed=1")).data.items.find((x) => x.id === state.vpnRec);
  assert.equal(dismissed.dismissReason, "Provider-Störung, kein eigenes Problem");
  assert.equal(dismissed.dismissedBy, "a.schmidt");
  assert.equal((await call("GET", `/api/tickets/${state.vpn[0]}`)).data.recurrence, null);
  assert.equal((await call("DELETE", `/api/recurrences/${state.vpnRec}/dismiss`)).status, 200);
  assert.ok((await call("GET", "/api/recurrences")).data.items.some((x) => x.id === state.vpnRec));
});

test("Wissen: „Passenden Wissenseintrag prüfen“ sucht in know nach dem normalisierten Titel", async () => {
  const r = await call("GET", `/api/recurrences/${state.recId}/knowledge`);
  assert.equal(r.status, 200);
  assert.equal(r.data.available, true);
  assert.equal(r.data.query, "drucker im büro druckt nicht");
  assert.equal(knowQueries.at(-1), "drucker im büro druckt nicht");
  assert.equal(r.data.items[0].title, "Druckertreiber nach Update zurücksetzen");
});

test("Alarm-Eingang: derselbe Alarm 3× in 30 Tagen wird zum Muster „Alarm wiederholt“", async () => {
  const alarm = (state) => call("POST", "/api/internal/alerts", {
    headers: T("doku"),
    body: { source: "doku-rmm", externalId: "check:7:device:12", state, severity: "warning", title: "Dienst Druckwarteschlange gestoppt", customerCentralId: "c-1", deviceRef: { deviceId: "12", key: "g12", name: "PC-Empfang" } },
  });
  for (const s of ["firing", "resolved", "firing", "resolved"]) assert.equal((await alarm(s)).status, 200);
  assert.equal((await call("GET", "/api/recurrences?kind=alarm")).data.items.length, 0);
  assert.equal((await alarm("firing")).status, 200);
  const items = (await call("GET", "/api/recurrences?kind=alarm")).data.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 3);
  assert.equal(items[0].countText, "3× in 30 Tagen");
  assert.equal(items[0].kindWord, "Alarm wiederholt");
  assert.equal(items[0].deviceKey, "g12");
  state.alarmRec = items[0].id;
});

test("Interne Route für doku: nur Absender doku, Kundenfilter, Gerät", async () => {
  const url = "/api/internal/recurrences?customer=c-1&device=g12";
  const r = await call("GET", url, { headers: { ...T("doku"), ...CONSOLE_ADMIN } });
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 1);
  assert.equal(r.data.items[0].countText, "3× in 30 Tagen");
  assert.equal(r.data.items[0].problem, null);
  assert.match(r.data.items[0].url, /^https:\/\/tickets\.example\.test\/#\/wiederkehrend\?id=\d+/);
  assert.deepEqual((await call("GET", "/api/internal/recurrences?customer=c-2&device=g12", { headers: { ...T("doku"), ...CONSOLE_ADMIN } })).data.items, []);
  assert.deepEqual((await call("GET", "/api/internal/recurrences?customer=c-1&device=g99", { headers: { ...T("doku"), ...CONSOLE_ADMIN } })).data.items, []);
  assert.equal((await call("GET", "/api/internal/recurrences?device=g12", { headers: { ...T("doku"), ...CONSOLE_ADMIN } })).status, 404, "ohne Kunde nichts");
  assert.equal((await call("GET", url, { headers: { ...T("customers"), ...CONSOLE_ADMIN } })).status, 404, "nur doku");
  assert.equal((await call("GET", url, { headers: ADMIN })).status, 404);
});

test("Cockpit-Zahl „Wiederkehrende Muster“ und Attention „Wiederkehrende Störung bei …“", async () => {
  const s = await call("GET", "/api/internal/customers/c-1/summary", { headers: { ...T("customers"), ...CONSOLE_ADMIN } });
  assert.equal(s.status, 200);
  const count = s.data.items.find((it) => it.label === "Wiederkehrende Muster");
  assert.ok(count, JSON.stringify(s.data.items.map((i) => i.label)));
  assert.equal(count.kind, "count");
  assert.equal(count.value, 3);
  assert.match(count.url, /#\/wiederkehrend\?customer=c-1$/);
  const a = await call("GET", "/api/internal/attention", { headers: { ...T("customers"), ...CONSOLE_ADMIN } });
  const items = a.data.items.filter((it) => /:wiederkehrend:/.test(it.id));
  // Drucker- und VPN-Muster haben ein Problem-Ticket → kein Eintrag; das Alarm-Muster ja.
  assert.equal(items.length, 1, JSON.stringify(items));
  assert.match(items[0].object.label, /Dienst Druckwarteschlange gestoppt/);
  assert.ok(items.every((it) => it.severity === "info" && it.problem === "Wiederkehrende Störung bei Musterbau GmbH"));
  assert.ok(items.every((it) => !("ticketIds" in it)), "interne Felder bleiben drin");
});

test("Ereignis ticket.recurrence_detected liegt in der Outbox (einmal je neuem Muster)", () => {
  const rows = getDb().prepare("SELECT payload_json FROM event_outbox").all().map((r) => JSON.parse(r.payload_json)).filter((e) => e.type === "ticket.recurrence_detected");
  assert.equal(rows.length, 3, "Drucker, VPN, Alarm");
  const alarm = rows.find((e) => e.data.kind === "alarm");
  assert.equal(alarm.customer_id, "c-1");
  assert.equal(alarm.subject.ref, `emha:tickets:recurrence:${state.alarmRec}`);
  assert.equal(alarm.data.count, 3);
});

test("Zusammenführen: die Einzelfälle eines Problem-Tickets ziehen ins Ziel mit (Muster folgt)", async () => {
  const p = await newTicket("Problem: Monitor flackert", { category: "Problem" });
  const kid = await newTicket("Bildschirm flackert", { category: "Anfrage" });
  assert.equal((await call("PUT", `/api/tickets/${kid}/parent`, { body: { parentId: p } })).status, 200);
  const target = await newTicket("Problem: Monitore Büro 2", { category: "Problem" });
  const db = getDb();
  db.prepare("UPDATE ticket_recurrences SET problem_ticket_id = ? WHERE id = ?").run(p, state.alarmRec);
  const r = await call("POST", `/api/tickets/${p}/merge`, { body: { targetId: target } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call("GET", `/api/tickets/${kid}`)).data.parent.id, target);
  assert.deepEqual((await call("GET", `/api/tickets/${target}`)).data.children.map((c) => c.id), [kid]);
  assert.equal(R.getRecurrence(db, state.alarmRec).problem_ticket_id, target);
  db.prepare("UPDATE ticket_recurrences SET problem_ticket_id = NULL WHERE id = ?").run(state.alarmRec);
});

test("Tageslauf: runRecurrenceJob läuft höchstens einmal am Tag und ist idempotent", async () => {
  const first = await app.runRecurrenceJob();
  assert.equal(first.created, 0);
  assert.equal((await app.runRecurrenceJob()).skipped, true);
  assert.equal(R.listRecurrences(getDb(), { scope: SYSTEM, dismissed: true }).length, 3);
});
