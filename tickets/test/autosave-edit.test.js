// Autosave für bestehende Datensätze (Nutzerentscheid 2026-09-29): der Browser-Baustein
// public/autosave.js (im vm-Kontext, ohne DOM) und die Server-Seite, auf die er sich verlässt —
// Regeln setzen ihr „schon angewandt"-Gedächtnis nur bei Inhaltsänderung zurück, Kunde/Vertrag/
// Zeitart/Wartungsplan lassen wiederholte Zwischenstände zu.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-autosave-edit-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

// --- Browser-Baustein (autosave.js) im vm-Kontext -----------------------------------------------------
function loadAutosave() {
  const dialogs = { error: [], confirm: [], fieldError: [], clear: 0 };
  const timers = [];
  const listeners = {};
  const window = {
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    stackDialog: {
      error: (msg) => { dialogs.error.push(msg); },
      confirm: async (msg) => { dialogs.confirm.push(msg); return false; },
      fieldError: (_scope, msg) => { dialogs.fieldError.push(msg); },
      clearFieldError: () => { dialogs.clear += 1; },
    },
  };
  const ctx = vm.createContext({
    window, console, Promise, Date,
    localStorage: null,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "autosave.js"), "utf8");
  vm.runInContext(`${src}\nthis.api = { createAutosave, deferredValues, flushAllAutosaves, autosaveFailureReason, wireAutosaveDialog, autosaveActionsHtml };`, ctx);
  return { api: ctx.api, dialogs, timers };
}

test("deferredValues: Zwischenstände schicken den gespeicherten Wert, „Fertig\" den neuen", () => {
  const { api } = loadAutosave();
  const field = { active: true, name: "A" };
  const held = api.deferredValues(() => ({ ...field }), ["active"]);
  const edited = { active: false, name: "B" };
  assert.deepEqual({ ...held.apply(edited, false) }, { active: true, name: "B" });
  assert.deepEqual({ ...held.apply(edited, true) }, { active: false, name: "B" });
  held.commit(edited);
  assert.deepEqual({ ...held.apply({ active: true, name: "C" }, false) }, { active: false, name: "C" });
});

test("createAutosave: delay darf eine Funktion sein (aktive Regeln 2 s)", () => {
  const { api, timers } = loadAutosave();
  let live = false;
  const saver = api.createAutosave({ save: async () => {}, delay: () => (live ? 2000 : 1000) });
  saver.schedule();
  live = true;
  saver.schedule();
  assert.deepEqual(timers.map((t) => t.ms), [1000, 2000]);
  saver.dispose();
});

test("Fehler beim Sammel-Speichern: kein Einzeldialog, Grund für EINE Rückfrage", async () => {
  const { api, dialogs } = loadAutosave();
  const saver = api.createAutosave({ save: async () => { throw new Error("Titel erforderlich"); } });
  saver.schedule();
  const failed = await api.flushAllAutosaves();
  assert.equal(failed.length, 1);
  assert.equal(dialogs.error.length, 0);
  assert.equal(api.autosaveFailureReason(failed), "Titel erforderlich.");
  // Außerhalb des Sammel-Speicherns bleibt der Fehlerdialog beim Hintergrund-Speichern.
  saver.schedule();
  await saver.flush();
  assert.equal(dialogs.error.length, 1);
});

test("Dialog schließen bei Fehler: genau eine Rückfrage mit Grund, kein Fehlerdialog davor", async () => {
  const { api, dialogs } = loadAutosave();
  const handlers = {};
  const form = { addEventListener: (ev, fn) => { handlers[ev] = fn; } };
  const status = { className: "", textContent: "" };
  const overlay = {
    querySelector: (sel) => (sel === "#f" ? form : sel === ".autosave-status" ? status : null),
    close() {},
    onClosed() {},
  };
  api.wireAutosaveDialog(overlay, "#f", { save: async () => { throw new Error("Gruppe gesperrt"); }, delay: 5 });
  handlers.input({ target: { closest: () => null } });
  await handlers.submit({ preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(dialogs.error.length, 0, "kein zweiter Dialog");
  assert.equal(dialogs.confirm.length, 1);
  assert.match(dialogs.confirm[0], /Gruppe gesperrt\. .*verwerfen/);
});

test("Dialog: ungültiger Zwischenstand wird nicht gesendet, der Grund steht in der Rückfrage", async () => {
  const { api, dialogs } = loadAutosave();
  const handlers = {};
  const form = { addEventListener: (ev, fn) => { handlers[ev] = fn; } };
  const overlay = { querySelector: (sel) => (sel === "#f" ? form : null), close() {}, onClosed() {} };
  let saved = 0;
  api.wireAutosaveDialog(overlay, "#f", { validate: () => "Titel: erforderlich.", save: async () => { saved += 1; }, delay: 5 });
  handlers.input({ target: { closest: () => null } });
  await handlers.submit({ preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(saved, 0);
  assert.equal(dialogs.error.length, 0);
  assert.match(dialogs.confirm[0], /Titel: erforderlich\./);
});

test("Dialog: dieselbe Prüfmeldung wird beim Weitertippen nicht erneut angesagt, nach Korrektur und neuem Fehler wieder", () => {
  const { api, dialogs } = loadAutosave();
  const handlers = {};
  const form = { addEventListener: (ev, fn) => { handlers[ev] = fn; } };
  const status = { className: "", textContent: "" };
  const overlay = {
    querySelector: (sel) => (sel === "#f" ? form : sel === ".autosave-status" ? status : null),
    close() {},
    onClosed() {},
  };
  let msg = "Dauer ungültig.";
  api.wireAutosaveDialog(overlay, "#f", { validate: () => msg, save: async () => {}, delay: 5 });
  const ev = { target: { closest: () => null } };
  handlers.input(ev);
  handlers.input(ev);
  handlers.input(ev);
  assert.deepEqual(dialogs.fieldError, ["Dauer ungültig."], "nur einmal gemeldet");
  assert.match(status.textContent, /Dauer ungültig\./);
  msg = "Titel: erforderlich.";
  handlers.input(ev);
  assert.deepEqual(dialogs.fieldError, ["Dauer ungültig.", "Titel: erforderlich."], "neue Meldung kommt durch");
  msg = "";
  handlers.input(ev);
  msg = "Titel: erforderlich.";
  handlers.input(ev);
  assert.equal(dialogs.fieldError.length, 3, "nach Korrektur wird derselbe Fehler wieder gemeldet");
});

test("Dialog mit deferred: Änderung an zurückgehaltenem Feld speichert nicht von selbst, „Fertig\" schon", async () => {
  const { api, timers } = loadAutosave();
  const handlers = {};
  const form = { addEventListener: (ev, fn) => { handlers[ev] = fn; } };
  const overlay = { querySelector: (sel) => (sel === "#f" ? form : null), close() {}, onClosed() {} };
  const finals = [];
  api.wireAutosaveDialog(overlay, "#f", { deferred: ".hold", save: async ({ final }) => { finals.push(final); }, delay: 5 });
  const before = timers.length;
  handlers.change({ target: { closest: (sel) => (sel === ".hold" ? {} : null) } });
  assert.equal(timers.length, before, "kein Timer für zurückgehaltene Felder");
  await handlers.submit({ preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(finals, [true]);
});

// --- Server ---------------------------------------------------------------------------------------------
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
let server;
let base;
let db;
async function call(method, url, body, headers = AUTH) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
});
after(() => server.close());

test("Regel: Umbenennen und Zwischenstände ohne Inhaltsänderung lassen das Gedächtnis stehen, Inhalt setzt es zurück", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Regelkunde GmbH" })).data.id;
  const tid = (await call("POST", "/api/tickets", { customerId: cust, title: "Altes Ticket", priority: "normal" })).data.id;
  const rule = { name: "Liegengebliebene", trigger: "inaktiv", conditions: { days: 7 }, actions: { comment: "Bitte prüfen" }, active: true };
  const id = (await call("POST", "/api/automations", rule)).data.id;
  db.prepare("INSERT INTO automation_runs (automation_id, ticket_id, run_at) VALUES (?, ?, ?)").run(id, tid, Date.now());
  const runs = () => db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(id).n;

  const AS = { ...AUTH, "X-Autosave": "1" };
  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, name: "Liegengebliebene melden" }, AS)).status, 200);
  assert.equal(runs(), 1, "Umbenennen wirkt nicht auf das Gedächtnis");
  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, name: "Liegengebliebene melden" }, AS)).status, 200);
  assert.equal(runs(), 1, "gleicher Stand noch einmal: unverändert");
  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, name: "Liegengebliebene melden", actions: { comment: "Bitte prüfen!" } }, AS)).status, 200);
  assert.equal(runs(), 1, "aktive Regel: Zwischenstand (X-Autosave) setzt nichts zurück");
  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, name: "Liegengebliebene melden", actions: { comment: "Bitte prüfen!!" } })).status, 200);
  assert.equal(runs(), 0, "„Fertig“ ohne Kopf: geänderte Aktion = andere Regel");
});

test("Regel: unvollständiger Stand wird vom Server abgelehnt (Client sendet ihn nie)", async () => {
  const id = (await call("POST", "/api/automations", { name: "R2", trigger: "anlage", conditions: {}, actions: { priority: "hoch" }, active: false })).data.id;
  const r = await call("PUT", `/api/automations/${id}`, { name: "R2", trigger: "anlage", conditions: {}, actions: {}, active: false }, { ...AUTH, "X-Autosave": "1" });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Aktion/);
  const stored = db.prepare("SELECT actions_json FROM automations WHERE id = ?").get(id);
  assert.match(stored.actions_json, /hoch/);
});

test("Kunde: wiederholte Zwischenstände (Ansprechpartner, Notizen) lassen den Namen unberührt", async () => {
  const id = (await call("POST", "/api/customers", { name: "Kunde Autosave GmbH", contactName: "A" })).data.id;
  for (const contactName of ["An", "Anna", "Anna Muster"]) {
    const r = await call("PUT", `/api/customers/${id}`, { name: "Kunde Autosave GmbH", contactName, contactEmail: "", notes: `Notiz ${contactName}` });
    assert.equal(r.status, 200);
  }
  const row = db.prepare("SELECT name, contact_name, notes FROM customers WHERE id = ?").get(id);
  assert.equal(row.name, "Kunde Autosave GmbH");
  assert.equal(row.contact_name, "Anna Muster");
  assert.equal(row.notes, "Notiz Anna Muster");
});

test("Vertrag: Zwischenstand mit den bisherigen Beträgen ändert nur Bezeichnung und Notizen", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Vertragskunde Autosave" })).data.id;
  const base0 = { customerId: cust, name: "Wartung", kind: "einzelabrechnung", period: "monat", periodStart: "2026-09-01", hourlyRateCents: 9500, periodFeeCents: 20000, taxRateBp: 1900, active: true };
  const created = await call("POST", "/api/contracts", base0);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  for (const name of ["Wartung P", "Wartung Pl", "Wartung Plus"]) {
    const r = await call("PUT", `/api/contracts/${id}`, { ...base0, name, notes: `Notiz ${name}` }, { ...AUTH, "X-Autosave": "1" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const row = db.prepare("SELECT name, notes, hourly_rate_cents, period_fee_cents, active FROM contracts WHERE id = ?").get(id);
  assert.equal(row.name, "Wartung Plus");
  assert.equal(row.hourly_rate_cents, 9500);
  assert.equal(row.period_fee_cents, 20000);
  assert.equal(row.active, 1);
});

test("Zeitart: Bezeichnung/Farbe im Zwischenstand, Abrechnungsfelder unverändert", async () => {
  const before0 = (await call("GET", "/api/activity-types")).data.activityTypes.find((t) => t.code === "AZ0");
  const r = await call("PATCH", "/api/activity-types/AZ0", { label: `${before0.label} x`, billable: before0.billable, countsQuota: before0.countsQuota, factor: String(before0.factor).replace(".", ","), roundMinutes: before0.roundMinutes, sort: before0.sort, color: before0.color || null });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const after0 = (await call("GET", "/api/activity-types")).data.activityTypes.find((t) => t.code === "AZ0");
  assert.equal(after0.label, `${before0.label} x`);
  assert.equal(after0.factor, before0.factor);
  assert.equal(after0.roundMinutes, before0.roundMinutes);
  assert.equal(after0.billable, before0.billable);
});

test("Wartungsplan: Titel-Zwischenstand verschiebt den nächsten Termin nicht", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Planer GmbH" })).data.id;
  const plan = { customerId: cust, title: "Serverprüfung", interval: "monatlich", dayOfMonth: 5, priority: "normal", active: true };
  const created = await call("POST", "/api/recurring", plan);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  const next = db.prepare("SELECT next_run_at FROM recurring_tickets WHERE id = ?").get(id).next_run_at;
  for (const title of ["Serverprüfung Q", "Serverprüfung Quartal"]) {
    const r = await call("PUT", `/api/recurring/${id}`, { ...plan, title });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const row = db.prepare("SELECT title, next_run_at FROM recurring_tickets WHERE id = ?").get(id);
  assert.equal(row.title, "Serverprüfung Quartal");
  assert.equal(row.next_run_at, next);
});

// --- Review Welle 4: aktive Regeln ---------------------------------------------------------------------
test("X-Autosave leert bei einer AKTIVEN Regel weder Gedächtnis noch RMM-Zustand, „Fertig“ (ohne Kopf) schon", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Aktive Regeln GmbH" })).data.id;
  const tid = (await call("POST", "/api/tickets", { customerId: cust, title: "T", priority: "normal" })).data.id;
  const rule = { name: "Aktiv", trigger: "inaktiv", conditions: { days: 14 }, actions: { comment: "Nachfassen" }, active: true };
  const id = (await call("POST", "/api/automations", rule)).data.id;
  const rmm = { name: "Aktiv RMM", trigger: "rmm_offline", conditions: { device: "server", minutes: 20 }, actions: { priority: "kritisch", autoClose: true }, active: true };
  const rid = (await call("POST", "/api/automations", rmm)).data.id;
  db.prepare("INSERT INTO automation_runs (automation_id, ticket_id, run_at) VALUES (?, ?, ?)").run(id, tid, Date.now());
  db.prepare("INSERT INTO automation_rmm_state (automation_id, device_key, ticket_id, device_name, detail, opened_at) VALUES (?, ?, ?, ?, ?, ?)").run(rid, "g1", tid, "SRV", "offline", Date.now());
  const runs = () => db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ?").get(id).n;
  const states = () => db.prepare("SELECT COUNT(*) AS n FROM automation_rmm_state WHERE automation_id = ?").get(rid).n;
  const AS = { ...AUTH, "X-Autosave": "1" };

  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, conditions: { days: 1 }, actions: { comment: "Nachfassen!" } }, AS)).status, 200);
  assert.equal(runs(), 1, "Zwischenstand einer aktiven Regel lässt das Gedächtnis stehen");
  assert.equal((await call("PUT", `/api/automations/${rid}`, { ...rmm, conditions: { device: "server", minutes: 5 } }, AS)).status, 200);
  assert.equal(states(), 1, "Zwischenstand einer aktiven RMM-Regel lässt den Gerätezustand stehen");

  assert.equal((await call("PUT", `/api/automations/${id}`, { ...rule, conditions: { days: 1 }, actions: { comment: "Nachfassen!!" } })).status, 200);
  assert.equal(runs(), 0, "„Fertig“ (ohne Kopf) setzt zurück");
  assert.equal((await call("PUT", `/api/automations/${rid}`, { ...rmm, conditions: { device: "server", minutes: 9 } })).status, 200);
  assert.equal(states(), 0);
});

test("createAutosave nach dispose(): schedule/flush wirken nicht mehr (bubbelndes change-Ereignis)", async () => {
  const { api, timers } = loadAutosave();
  let saved = 0;
  const saver = api.createAutosave({ save: async () => { saved += 1; } });
  saver.dispose();
  saver.schedule();
  saver.markDirty();
  assert.equal(timers.length, 0);
  assert.equal(await saver.flush(), true);
  assert.equal(saved, 0);
});

test("deferredValues: gespeicherter Stand aus dem Datensatz, only wählt die zurückgehaltenen Felder", () => {
  const { api } = loadAutosave();
  const held = api.deferredValues(null, ["trigger", "active"], { trigger: "inaktiv", active: true, name: "x" });
  const edited = { trigger: "rmm_offline", active: false, name: "neu" };
  assert.deepEqual({ ...held.apply(edited, false) }, { trigger: "inaktiv", active: true, name: "neu" });
  assert.deepEqual({ ...held.apply(edited, false, ["active"]) }, { trigger: "rmm_offline", active: true, name: "neu" });
  assert.deepEqual({ ...held.apply(edited, true) }, edited);
});

// --- Review M1: Zurückstellen löscht den zusammengefassten Verlaufseintrag ---------------------------------
test("Verlauf: zwei getrennte Requests, der zweite stellt den Ausgangswert wieder her → kein Eintrag bleibt", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Verlauf GmbH" })).data.id;
  const tid = (await call("POST", "/api/tickets", { customerId: cust, title: "Verlauf", priority: "normal", description: "d" })).data.id;
  const AS = { ...AUTH, "X-Autosave": "1" };
  const events = async (kind) => (await call("GET", `/api/tickets/${tid}`)).data.events.filter((e) => e.kind === kind);

  const mid = (await call("POST", `/api/tickets/${tid}/materials`, { name: "Kabel", quantity: 2, unit: "Stk" })).data.id;
  const H = 3600 * 1000;
  const start = Date.now() + 24 * H;
  const ap = (await call("POST", `/api/tickets/${tid}/appointments`, { username: "a.schmidt", startsAt: start, endsAt: start + H, location: "vor_ort" })).data.appointment.id;
  const t0 = (await call("GET", `/api/tickets/${tid}`)).data;
  const time = (await call("POST", `/api/tickets/${tid}/time`, { minutes: 30, activityType: "AZ0", description: "Arbeit" })).data;
  const eid = time.id;

  // Alles ändern (jeweils eigener Request) …
  assert.equal((await call("PATCH", `/api/materials/${mid}`, { name: "Kabel", quantity: 3, unit: "Stk" }, AS)).status, 200);
  assert.equal((await call("PATCH", `/api/appointments/${ap}`, { endsAt: start + 2 * H }, AS)).status, 200);
  assert.equal((await call("PUT", `/api/tickets/${tid}`, { customerId: cust, title: "Verlauf neu", description: "d" }, AS)).status, 200);
  assert.equal((await call("PATCH", `/api/tickets/${tid}/time/${eid}`, { minutes: 45 }, AS)).status, 200);
  assert.equal((await events("material_changed")).length, 1);
  // … und in anderer Reihenfolge zurückstellen: kein Eintrag darf übrig bleiben.
  assert.equal((await call("PATCH", `/api/tickets/${tid}/time/${eid}`, { minutes: 30 }, AS)).status, 200);
  assert.equal((await call("PUT", `/api/tickets/${tid}`, { customerId: cust, title: "Verlauf", description: "d" }, AS)).status, 200);
  assert.equal((await call("PATCH", `/api/appointments/${ap}`, { endsAt: start + H }, AS)).status, 200);
  assert.equal((await call("PATCH", `/api/materials/${mid}`, { name: "Kabel", quantity: 2, unit: "Stk" }, AS)).status, 200);
  for (const kind of ["material_changed", "appointment_changed", "ticket_changed", "time_changed"]) {
    assert.equal((await events(kind)).length, 0, `${kind} bleibt stehen`);
  }
  assert.ok(t0.events.length > 0);
});

test("Verlauf: Änderung nur an einem nicht verfolgten Feld erzeugt keinen leeren Eintrag", async () => {
  const cust = (await call("POST", "/api/customers", { name: "Verlauf leer GmbH" })).data.id;
  const tid = (await call("POST", "/api/tickets", { customerId: cust, title: "Leer", priority: "normal" })).data.id;
  const AS = { ...AUTH, "X-Autosave": "1" };
  const time = (await call("POST", `/api/tickets/${tid}/time`, { minutes: 30, activityType: "AZ0", description: "Erst" })).data;
  assert.equal((await call("PATCH", `/api/tickets/${tid}/time/${time.id}`, { description: "Danach" }, AS)).status, 200);
  const ev = (await call("GET", `/api/tickets/${tid}`)).data.events.filter((e) => e.kind === "time_changed");
  assert.equal(ev.length, 0);
});
