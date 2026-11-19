// Tickets = Leistungen mit Tätigkeiten (Spec 2026-09-22-uebersicht-design.md, Abschnitt 2):
// Zeitarten-Migration aus dem Altbestand, Rundung/Faktor, Vorgabe-Zeitart, Zeitarten-API,
// Tätigkeiten mit allen Feldern, Kontingent nur über counts_quota, „Schon erledigt" beim Anlegen,
// „Betrifft" aus doku (Benutzer-Endpunkt tolerant gegen 404, keine Geheimfelder), Übersicht.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-activities-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { openDb, migrate, SCHEMA, MIGRATIONS } = require("../lib/db");
const AT = require("../lib/activity-types");
const dokuSubjects = require("../lib/doku-subjects");
const { createApp } = require("../server");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
const USER = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b@example.test", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let customerId;
let quotaContract;
let mspContract;
let ticketId;
const TODAY = new Date().toISOString().slice(0, 10);

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  // Ab Werk gibt es keinen Takt (rückwirkende Rundung des Altbestands) — die Rundungsfälle unten
  // brauchen 15 Minuten, also stellt der Admin ihn hier ein.
  // AZN (Faktor 1,5) und ANF (zählt nicht aufs Kontingent) sind seit Migration 32 ab Werk
  // deaktiviert; die Abrechnungsfälle unten brauchen genau diese Eigenschaften, der Admin schaltet sie
  // hier wieder ein (Zeitarten lassen sich jederzeit reaktivieren).
  for (const code of ["AZN", "ANF"]) await call("PATCH", `/api/activity-types/${code}`, { body: { active: true } });
  for (const code of ["AZ0", "AZN"]) await call("PATCH", `/api/activity-types/${code}`, { body: { roundMinutes: 15 } });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  quotaContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Paket 10 h", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: "2026-01-01", hourlyRate: 100 } })).data.id;
  mspContract = (await call("POST", "/api/contracts", { body: { customerId, name: "MSP", kind: "flatrate", period: "monat", periodStart: "2026-01-01", defaultActivityType: "msp2" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, contractId: quotaContract, title: "Server langsam" } })).data.id;
});
after(() => server.close());

// --- Bibliothek ----------------------------------------------------------------------------------

test("Rundung und Faktor: erst Takt nach oben, dann Faktor; nicht abrechenbar ergibt 0", () => {
  const az0 = { billable: true, roundMinutes: 15, factor: 1 };
  const azn = { billable: true, roundMinutes: 15, factor: 1.5 };
  const anf = { billable: true, roundMinutes: 0, factor: 1 };
  assert.equal(AT.billedMinutes(1, az0), 15);
  assert.equal(AT.billedMinutes(15, az0), 15);
  assert.equal(AT.billedMinutes(16, az0), 30);
  assert.equal(AT.billedMinutes(50, azn), 90); // 50 → 60 → × 1,5
  assert.equal(AT.billedMinutes(7, anf), 7);
  assert.equal(AT.billedMinutes(120, { billable: false, roundMinutes: 15, factor: 1 }), 0);
  assert.equal(AT.roundedMinutes(10, { roundMinutes: 15, factor: 2 }, { applyFactor: false }), 15);
});

test("Zeitarten-Validierung: Kürzelform, Kürzel unveränderlich, Faktor und Takt in Grenzen", () => {
  assert.match(AT.validate({ code: "a", label: "x" }).error, /Kürzel/);
  assert.match(AT.validate({ code: "AZ-1", label: "x" }).error, /Kürzel/);
  assert.match(AT.validate({ code: "AZX", label: "" }).error, /Bezeichnung/);
  assert.match(AT.validate({ code: "AZX", label: "x", factor: 0 }).error, /Faktor/);
  assert.match(AT.validate({ code: "AZX", label: "x", roundMinutes: 7.5 }).error, /Takt/);
  assert.match(AT.validate({ code: "AZX", label: "x", color: "lila" }).error, /Farbe/);
  const ok = AT.validate({ code: "azx", label: "Test", factor: "1,25", billable: false }).value;
  assert.equal(ok.code, "AZX");
  assert.equal(ok.factor, 1.25);
  assert.equal(ok.billable, 0);
  const existing = { code: "AZ0", label: "AZ0", billable: true, countsQuota: true, factor: 1, roundMinutes: 15, color: null, sort: 10, active: true };
  assert.match(AT.validate({ code: "AZ1" }, { existing }).error, /nicht ändern/);
  // Teiländerung: nur active, der Rest bleibt.
  const patch = AT.validate({ active: false }, { existing }).value;
  assert.equal(patch.active, 0);
  assert.equal(patch.roundMinutes, 15);
  assert.equal(patch.label, "AZ0");
});

test("Migration 5 hebt Altbestand an: billable=1 → AZ0, billable=0 → AZOB, created_by = author", () => {
  const db = openDb(":memory:");
  // Datenbank auf dem Stand vor dieser Runde (Schema + Schritte 1–4) …
  db.exec(SCHEMA);
  const insertVersion = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, 0)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 4)) { m.up(db); insertVersion.run(m.version); }
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, created_at, updated_at) VALUES (1, 1001, 90, 'T', 0, 0)").run();
  const ins = db.prepare("INSERT INTO time_entries (ticket_id, customer_id, author, minutes, billable, description, worked_on, created_at) VALUES (1, 90, 'alt', ?, ?, 'x', '2026-01-01', 0)");
  ins.run(30, 1);
  ins.run(20, 0);
  // … dann der normale Start.
  migrate(db);
  const rows = db.prepare("SELECT minutes, billable, activity_type, location, created_by FROM time_entries ORDER BY id").all();
  assert.deepEqual(rows, [
    { minutes: 30, billable: 1, activity_type: "AZ0", location: "remote", created_by: "alt" },
    { minutes: 20, billable: 0, activity_type: "AZOB", location: "remote", created_by: "alt" },
  ]);
  // Nach Migration 32 (fest hinterlegte Abrechnungsarten): die gültigen vorn, RZ, dann die
  // deaktivierten Altarten.
  assert.deepEqual(AT.list(db).map((t) => t.code), ["AZ0", "AZB", "AZG", "AZOB", "AZT", "AZW", "INT", "MSPI", "MSP1", "MSP2", "MSP3", "RZ", "AZN", "ANF"]);
  // Kein Takt ab Werk: der Altbestand (jetzt AZ0) rechnet im Nachweis genau wie vorher.
  assert.ok(AT.list(db).every((t) => t.roundMinutes === 0));
  // Idempotent: ein zweiter Start ändert nichts und wirft nicht.
  assert.doesNotThrow(() => migrate(db));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_types").get().n, 14);
  const contractCols = db.prepare("PRAGMA table_info(contracts)").all().map((c) => c.name);
  assert.ok(contractCols.includes("default_activity_type"));
});

test("Vorgabe-Zeitart: Vertragsvorgabe → zuletzt benutzte → AZ0, deaktivierte fallen durch", () => {
  const db = openDb(":memory:");
  migrate(db);
  assert.deepEqual(AT.defaultFor(db, {}), { code: "AZ0", source: "standard" });
  assert.deepEqual(AT.defaultFor(db, { contract: { default_activity_type: "MSP2" } }), { code: "MSP2", source: "vertrag" });
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, created_at, updated_at) VALUES (1, 1001, 90, 'T', 0, 0)").run();
  db.prepare("INSERT INTO time_entries (ticket_id, customer_id, author, minutes, billable, worked_on, created_at, activity_type) VALUES (1, 90, 'anna', 10, 1, '2026-01-01', 5, 'AZB')").run();
  assert.deepEqual(AT.defaultFor(db, { username: "anna" }), { code: "AZB", source: "zuletzt" });
  assert.deepEqual(AT.defaultFor(db, { username: "anna", contract: { default_activity_type: "MSP2" } }), { code: "MSP2", source: "vertrag" });
  db.prepare("UPDATE activity_types SET active = 0 WHERE code IN ('MSP2', 'AZB')").run();
  assert.deepEqual(AT.defaultFor(db, { username: "anna", contract: { default_activity_type: "MSP2" } }), { code: "AZ0", source: "standard" });
});

test("doku-Benutzer: 404 (Endpunkt fehlt noch) heißt nur Geräte; Geheimfelder kommen nie durch", async () => {
  // Bibliothekstest (früher mit Geheimnis-Parameter): die Anbindung tickets → doku ist hier an.
  const kit = require("@emha/stack-core/service-auth-testkit");
  kit.on("tickets", "doku");
  try {
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const onlyDevices = async (url) => (url.endsWith("/devices") ? json(200, { devices: [{ id: 1, name: "SRV-01", type: "server" }] }) : json(404, {}));
  const r = await dokuSubjects.fetchSubjects("c-1", { secret: "s", fetchImpl: onlyDevices });
  assert.equal(r.available, true);
  assert.equal(r.devicesAvailable, true);
  assert.equal(r.usersAvailable, false);
  assert.deepEqual(r.devices, [{ id: "1", name: "SRV-01", type: "server", location: null }]);
  assert.deepEqual(r.users, []);

  const calls = [];
  const withUsers = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/devices")) return json(404, {});
    return json(200, { users: [
      { id: 7, name: "Anna Muster", username: "amuster", email: "anna@musterbau.example", department: "Empfang", password: "geheim", totpSecret: "X", credentials: [{ secret: 1 }] },
      { name: "ohne Kennung" },
    ] });
  };
  const u = await dokuSubjects.fetchSubjects("c-9", { secret: "s3", fetchImpl: withUsers, baseUrl: "http://doku:3000/" });
  const usersCall = calls.find((c) => c.url.endsWith("/users"));
  assert.equal(usersCall.url, "http://doku:3000/api/internal/customers/c-9/users");
  assert.match(String(usersCall.options.headers["X-Service-Token"] || usersCall.options.headers["x-service-token"] || ""), /^v1\./);
  assert.deepEqual(u.users, [{ id: "7", name: "Anna Muster", username: "amuster", email: "anna@musterbau.example", department: "Empfang" }]);
  assert.equal(JSON.stringify(u).includes("geheim"), false);

  const down = await dokuSubjects.fetchSubjects("c-1", { secret: "s", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.deepEqual({ available: down.available, devices: down.devices, users: down.users }, { available: false, devices: [], users: [] });
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.equal((await dokuSubjects.fetchUsers("c-1", { secret: "" })).reason, "kein-secret"); });
  } finally {
    kit.off("tickets", "doku");
  }
});

// --- HTTP ----------------------------------------------------------------------------------------

test("Zeitarten-API: alle lesen, nur Admin schreibt, Kürzel doppelt 409, benutzt nicht löschbar", async () => {
  const list = await call("GET", "/api/activity-types", { headers: USER });
  assert.equal(list.status, 200);
  assert.equal(list.data.activityTypes.length, 14);
  assert.equal(list.data.default.code, "AZ0");
  assert.equal((await call("POST", "/api/activity-types", { headers: USER, body: { code: "REISE", label: "Reisezeit" } })).status, 403);
  const created = await call("POST", "/api/activity-types", { body: { code: "reise", label: "Reisezeit", billable: true, countsQuota: false, factor: 0.5, roundMinutes: 30, sort: 90 } });
  assert.equal(created.status, 201);
  assert.equal(created.data.code, "REISE");
  assert.equal((await call("POST", "/api/activity-types", { body: { code: "REISE", label: "doppelt" } })).status, 409);
  assert.equal((await call("PATCH", "/api/activity-types/REISE", { body: { label: "Reisezeit (halb)" } })).data.label, "Reisezeit (halb)");
  assert.equal((await call("PATCH", "/api/activity-types/REISE", { body: { code: "RZ" } })).status, 400);
  // Vorgabe über die Vertrags-Kennung: MSP-Vertrag → MSP2.
  assert.equal((await call("GET", `/api/activity-types?contractId=${mspContract}`)).data.default.code, "MSP2");
  // Unbekannte Vorgabe am Vertrag wird abgelehnt.
  assert.equal((await call("POST", "/api/contracts", { body: { customerId, name: "X", kind: "flatrate", period: "monat", periodStart: "2026-01-01", defaultActivityType: "NIX" } })).status, 400);
  // Unbenutzt: löschbar.
  assert.equal((await call("DELETE", "/api/activity-types/REISE")).status, 200);
});

test("Tätigkeit erfassen: alle Felder, Vorgabe-Zeitart, Betrifft als Schnappschuss, Kollege als Mitarbeiter", async () => {
  // Heute, damit die Tätigkeiten in die laufende Kontingentperiode fallen.
  const today = TODAY;
  // Ohne Zeitart gilt die Vorgabe (kein Vertrags-Vorgabewert → AZ0).
  const a = await call("POST", `/api/tickets/${ticketId}/time`, { body: {
    startedAt: "09:00", endedAt: "09:50", description: "Logs geprüft,\nDienst neu gestartet", workedOn: today,
    location: "vor_ort", internalNote: "Kunde war nicht da", subject: { kind: "device", id: "42", name: "SRV-01" },
  } });
  assert.equal(a.status, 201);
  assert.equal(a.data.activityType, "AZ0");
  // Für einen Kollegen erfasst.
  const b = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 50, activityType: "AZN", description: "Notdienst am Abend", workedOn: today, author: "b.keller" } });
  assert.equal(b.status, 201);
  // Nicht abrechenbar, zählt nicht aufs Kontingent.
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, activityType: "AZG", description: "Garantie", workedOn: today } })).status, 201);
  // Ungültiges wird VOR dem Schreiben abgelehnt.
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 10, activityType: "NIX", description: "x" } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 10, description: "x", author: "gibtsnicht" } })).status, 400);
  await call("PATCH", "/api/activity-types/AZG", { body: { active: false } });
  assert.match((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 10, activityType: "AZG", description: "x" } })).data.error, /deaktiviert/);
  await call("PATCH", "/api/activity-types/AZG", { body: { active: true } });

  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.timeEntries.length, 3);
  const first = t.timeEntries.find((e) => e.id === a.data.id);
  assert.equal(first.minutes, 50);
  assert.equal(first.startedAt, "09:00");
  assert.equal(first.location, "vor_ort");
  assert.equal(first.internalNote, "Kunde war nicht da");
  assert.deepEqual(first.subject, { kind: "device", id: "42", name: "SRV-01" });
  assert.equal(first.billedMinutes, 60); // 50 → Takt 15 → 60
  const second = t.timeEntries.find((e) => e.id === b.data.id);
  assert.equal(second.author, "b.keller");
  assert.equal(second.authorName, "Ben Keller");
  assert.equal(second.createdBy, "a.schmidt");
  assert.equal(second.billedMinutes, 90); // 50 → 60 → × 1,5
  // Summenzeile je Zeitart.
  assert.deepEqual(t.activitySummary.map((s) => [s.code, s.minutes, s.billedMinutes]), [["AZ0", 50, 60], ["AZG", 30, 0], ["AZN", 50, 90]]);
  assert.equal(t.totalMinutes, 130);
  assert.equal(t.billableMinutes, 100);
  assert.equal(t.billedMinutes, 150);
  // Die zuletzt benutzte Zeitart wird zur Vorbelegung (Vertrag ohne Vorgabe).
  assert.equal(t.activityDefault.code, "AZG");
  // Kontingent zählt nur counts_quota (AZ0 + AZN), echte Dauer, Garantie nicht.
  const c = (await call("GET", `/api/contracts/${quotaContract}`)).data;
  assert.equal(c.usage.minutesUsed, 100);
  // Verlauf hält die Zeitart fest.
  assert.ok(t.events.some((e) => e.kind === "time_added" && e.payload.zeitart === "AZN" && e.payload.fuer === "b.keller"));
});

test("Tätigkeit ändern: PATCH ändert nur gesendete Felder, Rechte: Ersteller, Zugeschriebener oder Admin", async () => {
  const id = (await call("POST", `/api/tickets/${ticketId}/time`, { headers: USER, body: { minutes: 20, description: "Rückruf", workedOn: "2026-02-11", location: "vor_ort" } })).data.id;
  const patched = await call("PATCH", `/api/tickets/${ticketId}/time/${id}`, { headers: USER, body: { activityType: "ANF", minutes: 25 } });
  assert.equal(patched.status, 200);
  const e = (await call("GET", `/api/tickets/${ticketId}`)).data.timeEntries.find((x) => x.id === id);
  assert.equal(e.activityType, "ANF");
  assert.equal(e.minutes, 25);
  assert.equal(e.location, "vor_ort");
  assert.equal(e.description, "Rückruf");
  assert.equal(e.billable, true);
  // Beschreibung leeren geht nicht.
  assert.equal((await call("PATCH", `/api/time-entries/${id}`, { headers: USER, body: { description: "" } })).status, 400);
  // Ein Dritter darf nicht, Admin darf.
  const OTHER = { ...USER, "X-Authentik-Username": "c.dritter", "X-Authentik-Name": "C" };
  assert.equal((await call("PATCH", `/api/time-entries/${id}`, { headers: OTHER, body: { minutes: 5 } })).status, 403);
  assert.equal((await call("PUT", `/api/time-entries/${id}`, { body: { minutes: 30 } })).status, 200);
  // Von–Bis lässt sich wieder entfernen: der Client sendet dann ausdrücklich null.
  await call("PATCH", `/api/time-entries/${id}`, { body: { startedAt: "08:00", endedAt: "08:30" } });
  assert.equal((await call("GET", `/api/tickets/${ticketId}`)).data.timeEntries.find((x) => x.id === id).startedAt, "08:00");
  assert.equal((await call("PATCH", `/api/time-entries/${id}`, { body: { minutes: 30, startedAt: null, endedAt: null } })).status, 200);
  const cleared = (await call("GET", `/api/tickets/${ticketId}`)).data.timeEntries.find((x) => x.id === id);
  assert.equal(cleared.startedAt, null);
  assert.equal(cleared.endedAt, null);
  assert.equal(cleared.minutes, 30);
  // POST akzeptiert die ausdrücklichen null-Werte ebenso.
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 5, description: "Kurz", startedAt: null, endedAt: null, workedOn: "2026-02-11" } })).status, 201);
  // AZ0 und AZOB sind fest eingebaut und nie löschbar, auch ohne Tätigkeiten.
  const az0 = await call("DELETE", "/api/activity-types/AZ0");
  assert.equal(az0.status, 409);
  assert.match(az0.data.error, /fest eingebaut/);
  assert.equal((await call("DELETE", "/api/activity-types/AZOB")).status, 409);
  // Die Zeitart einer benutzten Zeitart lässt sich nicht mehr löschen.
  assert.equal((await call("DELETE", "/api/activity-types/ANF")).status, 409);
  // billable folgt der Zeitart, auch wenn der Admin sie umstellt.
  await call("PATCH", "/api/activity-types/ANF", { body: { billable: false } });
  const after1 = (await call("GET", `/api/tickets/${ticketId}`)).data.timeEntries.find((x) => x.id === id);
  assert.equal(after1.billable, false);
  await call("PATCH", "/api/activity-types/ANF", { body: { billable: true } });
});

test("Anlegen mit „Schon erledigt“: Ticket + Tätigkeit + Status gelöst; ungültige Tätigkeit legt gar nichts an", async () => {
  const before1 = (await call("GET", "/api/tickets")).data.total;
  const bad = await call("POST", "/api/tickets", { body: { customerId, title: "Passwort zurückgesetzt", activity: { minutes: 10 } } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Tätigkeit: Beschreibung/);
  const badType = await call("POST", "/api/tickets", { body: { customerId, title: "x", activity: { minutes: 10, description: "y", activityType: "NIX" } } });
  assert.equal(badType.status, 400);
  assert.equal((await call("GET", "/api/tickets")).data.total, before1, "kein halbes Ticket");

  const ok = await call("POST", "/api/tickets", { body: {
    customerId, contractId: mspContract, title: "Passwort zurückgesetzt",
    deviceRef: { deviceId: "42", customerCentralId: "c-1", name: "SRV-01" },
    activity: { minutes: 10, description: "Passwort am Telefon zurückgesetzt", subject: { kind: "user", id: "7", name: "Anna Muster" } },
  } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.status, "geloest");
  const t = (await call("GET", `/api/tickets/${ok.data.id}`)).data;
  assert.equal(t.status, "geloest");
  assert.ok(t.resolvedAt);
  assert.equal(t.deviceRef.name, "SRV-01");
  assert.equal(t.timeEntries.length, 1);
  // Vertragsvorgabe MSP2 greift auch hier.
  assert.equal(t.timeEntries[0].activityType, "MSP2");
  assert.deepEqual(t.timeEntries[0].subject, { kind: "user", id: "7", name: "Anna Muster" });
  assert.ok(t.events.some((e) => e.kind === "status" && e.payload.to === "geloest"));
});

test("Betrifft-Liste: ohne Kundenstamm/doku available=false statt Fehler", async () => {
  const r = await call("GET", `/api/tickets/${ticketId}/subjects`);
  assert.equal(r.status, 200);
  assert.equal(r.data.available, false);
  assert.deepEqual(r.data.devices, []);
  assert.deepEqual(r.data.users, []);
  assert.equal((await call("GET", `/api/customers/${customerId}/subjects`)).data.available, false);
});

test("Übersicht: „Heute erfasst“ zählt die eigenen Minuten des Tages, Filter timeDay findet die Tickets", async () => {
  const day = "2026-03-01";
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 40, description: "Heute", workedOn: day } });
  await call("POST", `/api/tickets/${ticketId}/time`, { headers: USER, body: { minutes: 5, description: "Kollege", workedOn: day } });
  const dash = (await call("GET", `/api/dashboard?today=${day}`)).data;
  assert.equal(dash.today, day);
  assert.equal(dash.todayMinutes, 40);
  assert.ok(Array.isArray(dash.newUnassigned));
  assert.ok(Array.isArray(dash.slaAttention));
  const mine = (await call("GET", `/api/tickets?timeDay=${day}&timeAuthor=me`)).data;
  assert.deepEqual(mine.tickets.map((x) => x.id), [ticketId]);
  const none = (await call("GET", `/api/tickets?timeDay=2020-01-01&timeAuthor=me`)).data;
  assert.equal(none.total, 0);
});

test("Leistungsnachweis: Gruppen je Zeitart, abgerechnet nach Takt/Faktor, Kontingent nur counts_quota", async () => {
  const r = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${TODAY}&to=${TODAY}`)).data;
  const codes = r.activityTypes.map((g) => g.code);
  // MSP2 stammt aus dem „Schon erledigt"-Ticket (MSP-Vertrag), ebenfalls von heute.
  assert.deepEqual(codes, ["AZ0", "AZG", "MSP2", "AZN"]);
  const azg = r.activityTypes.find((g) => g.code === "AZG");
  assert.equal(azg.billable, false);
  assert.equal(azg.billedMinutes, 0);
  assert.equal(r.totals.billedMinutes, 150);
  const paket = r.contracts.find((c) => c.id === quotaContract);
  assert.equal(paket.billedMinutesInRange, 150);
  assert.equal(paket.billableMinutesInRange, 100);
});

test("Berichte nach Zeitart stimmen mit dem Leistungsnachweis überein (je Kunde, je Zeitart, Summen)", async () => {
  const from = "2026-01-01";
  const to = "2099-12-31";
  const r = (await call("GET", `/api/reports/overview?from=${from}&to=${to}`)).data;
  const a = r.activities;
  assert.ok(a.types.length >= 3);
  // Summen: erfasst = Summe der Zeitarten, abrechenbar + ohne Berechnung = erfasst.
  assert.equal(a.types.reduce((s, t) => s + t.minutes, 0), a.totals.minutes);
  assert.equal(a.totals.billableMinutes + a.totals.nonBillableMinutes, a.totals.minutes);
  assert.equal(a.byUser.reduce((s, u) => s + u.billedMinutes, 0), a.totals.billedMinutes);
  // Nicht abrechenbare Zeitarten haben nie abgerechnete Minuten.
  for (const t of a.types.filter((x) => !x.billable)) assert.equal(t.billedMinutes, 0);

  // Gegenprobe gegen den Leistungsnachweis desselben Kunden und Zeitraums.
  const n = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${from}&to=${to}`)).data;
  const row = a.byCustomer.find((c) => c.customerId === customerId);
  assert.equal(row.minutes, n.totals.minutes);
  assert.equal(row.billedMinutes, n.totals.billedMinutes);
  for (const g of n.activityTypes) {
    assert.equal(row.types[g.code].minutes, g.minutes, `erfasst ${g.code}`);
    assert.equal(row.types[g.code].billedMinutes, g.billedMinutes, `abgerechnet ${g.code}`);
    assert.equal(row.types[g.code].entries, g.entries.length, `Anzahl ${g.code}`);
  }
  assert.deepEqual(Object.keys(row.types).sort(), n.activityTypes.map((g) => g.code).sort());
  // Ein Takt, den der Admin nachträglich setzt, ändert beide Seiten gleich.
  await call("PATCH", "/api/activity-types/ANF", { body: { roundMinutes: 60 } });
  const r2 = (await call("GET", `/api/reports/overview?from=${from}&to=${to}`)).data.activities.byCustomer.find((c) => c.customerId === customerId);
  const n2 = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${from}&to=${to}`)).data;
  assert.equal(r2.billedMinutes, n2.totals.billedMinutes);
  await call("PATCH", "/api/activity-types/ANF", { body: { roundMinutes: 0 } });

  // CSV-Tabellen: je Zeitart, Mitarbeiter × Zeitart, Kunde × Zeitart.
  for (const table of ["zeitarten", "mitarbeiter-zeitart", "kunden-zeitart"]) {
    const csv = await call("GET", `/api/reports/overview?from=${from}&to=${to}&format=csv&table=${table}`);
    assert.equal(csv.status, 200, table);
  }
  const kz = (await call("GET", `/api/reports/overview?from=${from}&to=${to}&format=csv&table=kunden-zeitart`)).text.replace(/^﻿/, "").split("\r\n");
  assert.equal(kz[0], "Kunde;Zeitart;Bezeichnung;Abrechnung;Tätigkeiten;Minuten erfasst;Minuten abgerechnet");
  const azg = kz.find((l) => l.startsWith("Musterbau GmbH;AZG;"));
  // Nicht abrechenbar: Wort statt Farbe, abgerechnete Minuten leer.
  assert.match(azg, /;AZGarantie – Garantiefälle;ohne Berechnung;\d+;\d+;$/);
});

test("Assistent: log_time ohne Beschreibung ergibt keinen Vorschlag", () => {
  const assistant = require("../lib/assistant");
  const action = assistant.ACTIONS ? assistant.ACTIONS.log_time : null;
  if (!action) return; // Tabelle nicht exportiert — der Weg ist im Assistenten-Test abgedeckt.
  assert.equal(action.validate({ ticketId: 1, minutes: 30 }), null);
  assert.deepEqual(action.validate({ ticketId: 1, minutes: 30, description: "Fernwartung", activityType: "azn" }), { ticketId: 1, minutes: 30, description: "Fernwartung", activityType: "AZN" });
});
