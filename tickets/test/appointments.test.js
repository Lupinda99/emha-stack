// Planung: Termine am Ticket (Anlage, Prüfung, Überschneidungen, Rechte, Glocke, Verlauf) und die
// Wochenabfrage für die Kalenderseite (Zeitraum, Filter, Papierkorb). Ohne Netz, Kunde direkt in
// der lokalen Tabelle.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-appt-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.TICKETS_TZ = "Europe/Berlin";
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const APPT = require("../lib/appointments");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const BERND = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Bernd Keller", "X-Authentik-Email": "b@example", "X-Authentik-Groups": "tool-tickets" };
const CARLA = { "X-Internal-Auth": "test", "X-Authentik-Username": "c.wolf", "X-Authentik-Name": "Carla Wolf", "X-Authentik-Email": "c@example", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let db;
let customerId;
let werkstatt;

async function call(method, url, body, headers = ADMIN) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function newTicket(extra = {}, cid = customerId) {
  const r = await call("POST", "/api/tickets", { customerId: cid, title: extra.title || "Test", priority: "normal", ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
// Ortszeit Berlin: Montag, 28.09.2026 (Sommerzeit, UTC+2).
const MON = APPT.zonedDayStart("2026-09-28");
const H = 3600 * 1000;
function appt(extra = {}) {
  return { username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 11 * H, location: "vor_ort", ...extra };
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  // Alle drei Personen in users_seen bringen (GET /api/me trägt ein).
  await call("GET", "/api/me", null, ADMIN);
  await call("GET", "/api/me", null, BERND);
  await call("GET", "/api/me", null, CARLA);
  customerId = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Musterbau GmbH", Date.now()).lastInsertRowid;
  werkstatt = db.prepare("SELECT id FROM teams WHERE name = 'Werkstatt'").get().id;
});
after(() => server.close());

test("Zeitzone: Montag 00:00 Berlin ist Sonntag 22:00 UTC (Sommerzeit), im Winter 23:00", () => {
  assert.equal(new Date(MON).toISOString(), "2026-09-27T22:00:00.000Z");
  assert.equal(new Date(APPT.zonedDayStart("2026-12-07")).toISOString(), "2026-12-06T23:00:00.000Z");
  // Umstellungstag: 25.10.2026 hat 25 Stunden.
  assert.equal(APPT.zonedDayStart("2026-10-26") - APPT.zonedDayStart("2026-10-25"), 25 * H);
});

test("Validierung: Ende nach Beginn, höchstens 24 h, Person oder Gruppe, Ort und Status", () => {
  assert.ok(APPT.validateAppointment(appt()).value);
  assert.match(APPT.validateAppointment(appt({ endsAt: MON + 9 * H })).error, /Ende/);
  assert.match(APPT.validateAppointment(appt({ endsAt: MON + 8 * H })).error, /Ende/);
  assert.match(APPT.validateAppointment(appt({ endsAt: MON + 9 * H + 24 * H + 1 })).error, /24 Stunden/);
  assert.ok(APPT.validateAppointment(appt({ endsAt: MON + 9 * H + 24 * H })).value);
  assert.match(APPT.validateAppointment(appt({ username: "" })).error, /Techniker oder Gruppe/);
  assert.match(APPT.validateAppointment(appt({ location: "mond" })).error, /Ort/);
  assert.match(APPT.validateAppointment(appt({ status: "vielleicht" })).error, /Status/);
  assert.match(APPT.validateAppointment(appt({ startsAt: "2026-09-28T09:00" })).error, /Beginn/);
  const iso = APPT.validateAppointment(appt({ startsAt: "2026-09-28T09:00:00+02:00", endsAt: "2026-09-28T10:00:00+02:00" })).value;
  assert.equal(iso.startsAt, MON + 9 * H);
  assert.equal(iso.location, "vor_ort");
  assert.equal(iso.status, "geplant");
  assert.equal(APPT.validateAppointment(appt({ location: undefined })).value.location, "vor_ort");
});

test("Anlage: 201, Detail liefert appointments, Verlauf appointment_added, Glocke beim Techniker", async () => {
  const id = await newTicket({ title: "Server tauschen" });
  const r = await call("POST", `/api/tickets/${id}/appointments`, appt({ note: "Schlüssel beim Empfang" }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.appointment.username, "b.keller");
  assert.equal(r.data.appointment.userName, "Bernd Keller");
  assert.equal(r.data.appointment.status, "geplant");
  assert.equal(r.data.appointment.createdBy, "a.schmidt");
  assert.deepEqual(r.data.conflicts, []);
  const t = (await call("GET", `/api/tickets/${id}`)).data;
  assert.equal(t.appointments.length, 1);
  assert.equal(t.appointments[0].note, "Schlüssel beim Empfang");
  assert.equal(t.appointments[0].conflictCount, 0);
  const ev = t.events.find((e) => e.kind === "appointment_added");
  assert.ok(ev);
  assert.equal(ev.payload.userName, "Bernd Keller");
  assert.equal(ev.payload.startsAt, MON + 9 * H);
  const notes = (await call("GET", "/api/notifications", null, BERND)).data.notifications;
  const n = notes.find((x) => x.ticketId === id && x.kind === "appointment");
  assert.ok(n, "Techniker bekommt eine Glocken-Meldung");
  assert.match(n.text, /Mo 28\.09\. 09:00–11:00/);
  assert.match(n.text, /vor Ort/);
  // GET /api/tickets/:id/appointments liefert dasselbe.
  assert.equal((await call("GET", `/api/tickets/${id}/appointments`)).data.appointments.length, 1);
});

test("Eigener Termin: keine Glocke für sich selbst; Gruppentermin ohne Person geht", async () => {
  const id = await newTicket({ title: "Eigen" });
  const before = db.prepare("SELECT COUNT(*) AS n FROM notifications").get().n;
  let r = await call("POST", `/api/tickets/${id}/appointments`, appt({ username: "b.keller", startsAt: MON + 30 * H, endsAt: MON + 31 * H }), BERND);
  assert.equal(r.status, 201);
  r = await call("POST", `/api/tickets/${id}/appointments`, { teamId: werkstatt, startsAt: MON + 33 * H, endsAt: MON + 35 * H, location: "remote" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.appointment.username, null);
  assert.equal(r.data.appointment.teamName, "Werkstatt");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications").get().n, before);
});

test("Ablehnung: unbekannter Techniker, unbekannte/inaktive Gruppe, Ende vor Beginn, fremdes Ticket", async () => {
  const id = await newTicket({ title: "Ablehnung" });
  assert.equal((await call("POST", `/api/tickets/${id}/appointments`, appt({ username: "niemand" }))).status, 400);
  assert.equal((await call("POST", `/api/tickets/${id}/appointments`, { teamId: 9999, startsAt: MON, endsAt: MON + H })).status, 400);
  const inactive = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES ('Alt', 99, 0, ?)").run(Date.now()).lastInsertRowid;
  assert.equal((await call("POST", `/api/tickets/${id}/appointments`, { teamId: inactive, startsAt: MON, endsAt: MON + H })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${id}/appointments`, appt({ endsAt: MON }))).status, 400);
  assert.equal((await call("POST", `/api/tickets/${id}/appointments`, {})).status, 400);
  assert.equal((await call("POST", "/api/tickets/999999/appointments", appt())).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?").get(id).n, 0);
});

test("Wochenabfrage: customerId filtert wie der Kundenkontext der Shell (Navigation Welle 3)", async () => {
  const other = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Zweitkunde GmbH", Date.now()).lastInsertRowid;
  const own = await newTicket({ title: "Eigener Kunde" });
  const foreign = await newTicket({ title: "Anderer Kunde" }, other);
  await call("POST", `/api/tickets/${own}/appointments`, appt({ startsAt: MON + 40 * H, endsAt: MON + 41 * H }));
  await call("POST", `/api/tickets/${foreign}/appointments`, appt({ startsAt: MON + 40 * H, endsAt: MON + 41 * H }));
  const from = "2026-09-28";
  const to = "2026-10-04";
  const scoped = (await call("GET", `/api/appointments?from=${from}&to=${to}&customerId=${customerId}`)).data.appointments;
  assert.ok(scoped.some((a) => a.ticketId === own));
  assert.ok(!scoped.some((a) => a.ticketId === foreign));
});

test("Dashboard-Kennzahl „Heute geplant“ (Navigation Welle 3): heutige Termine zählen, morgige nicht", async () => {
  const id = await newTicket({ title: "Kennzahl" });
  const before = (await call("GET", "/api/dashboard?today=2026-09-28")).data.todayPlannedCount;
  await call("POST", `/api/tickets/${id}/appointments`, appt()); // MON 9–11 Uhr = heute
  const afterToday = (await call("GET", "/api/dashboard?today=2026-09-28")).data.todayPlannedCount;
  assert.equal(afterToday, before + 1);
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 30 * H, endsAt: MON + 31 * H })); // Folgetag
  const afterTomorrow = (await call("GET", "/api/dashboard?today=2026-09-28")).data.todayPlannedCount;
  assert.equal(afterTomorrow, afterToday);
});

test("Überschneidung: erlaubt, aber als conflicts gemeldet; abgesagte zählen nicht", async () => {
  const id1 = await newTicket({ title: "Konflikt A" });
  const id2 = await newTicket({ title: "Konflikt B" });
  const day = MON + 2 * 24 * H; // Mittwoch
  const a = await call("POST", `/api/tickets/${id1}/appointments`, appt({ username: "c.wolf", startsAt: day + 10 * H, endsAt: day + 12 * H }));
  assert.equal(a.status, 201);
  const b = await call("POST", `/api/tickets/${id2}/appointments`, appt({ username: "c.wolf", startsAt: day + 11 * H, endsAt: day + 13 * H }));
  assert.equal(b.status, 201);
  assert.equal(b.data.conflicts.length, 1);
  assert.equal(b.data.conflicts[0].id, a.data.appointment.id);
  assert.equal(b.data.conflicts[0].ticketNumber, (await call("GET", `/api/tickets/${id1}`)).data.number);
  // Angrenzend (12:00–13:00 nach 10:00–12:00) ist keine Überschneidung.
  const c = await call("POST", `/api/tickets/${id2}/appointments`, appt({ username: "c.wolf", startsAt: day + 13 * H, endsAt: day + 14 * H }));
  assert.deepEqual(c.data.conflicts, []);
  // Andere Person im selben Zeitraum: keine Überschneidung.
  const d = await call("POST", `/api/tickets/${id2}/appointments`, appt({ username: "b.keller", startsAt: day + 10 * H, endsAt: day + 12 * H }));
  assert.deepEqual(d.data.conflicts, []);
  // In der Akte zeigt der Termin die Überschneidung als Zahl.
  const t2 = (await call("GET", `/api/tickets/${id2}`)).data;
  assert.equal(t2.appointments.find((x) => x.id === b.data.appointment.id).conflictCount, 1);
  // Nach Absage von A meldet die Änderung von B keinen Konflikt mehr.
  assert.equal((await call("PATCH", `/api/appointments/${a.data.appointment.id}`, { status: "abgesagt" })).status, 200);
  const e = await call("PATCH", `/api/appointments/${b.data.appointment.id}`, { note: "verschoben" });
  assert.equal(e.status, 200);
  assert.deepEqual(e.data.conflicts, []);
});

test("PATCH: Teiländerung, Validierung, Verlauf appointment_changed, Glocke bei Verschieben", async () => {
  const id = await newTicket({ title: "Ändern" });
  const r = await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 50 * H, endsAt: MON + 51 * H }));
  const aid = r.data.appointment.id;
  let p = await call("PATCH", `/api/appointments/${aid}`, { status: "erledigt" });
  assert.equal(p.status, 200);
  assert.equal(p.data.appointment.status, "erledigt");
  assert.equal(p.data.appointment.startsAt, MON + 50 * H);
  assert.equal(p.data.appointment.location, "vor_ort");
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { endsAt: MON + 49 * H })).status, 400);
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { username: null, teamId: null })).status, 400);
  assert.equal((await call("PATCH", "/api/appointments/999999", { note: "x" })).status, 404);
  p = await call("PATCH", `/api/appointments/${aid}`, { status: "geplant", startsAt: MON + 52 * H, endsAt: MON + 53 * H });
  assert.equal(p.status, 200);
  const events = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed");
  assert.equal(events.length, 2);
  assert.equal(events[0].payload.from.status, "geplant");
  assert.equal(events[0].payload.status, "erledigt");
  const notes = (await call("GET", "/api/notifications", null, BERND)).data.notifications.filter((x) => x.ticketId === id);
  assert.ok(notes.some((x) => /verschoben/.test(x.text)), JSON.stringify(notes));
});

test("Rechte: Fremde dürfen nicht ändern/löschen; Techniker und Anleger schon", async () => {
  const id = await newTicket({ title: "Rechte" });
  const r = await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 60 * H, endsAt: MON + 61 * H }));
  const aid = r.data.appointment.id;
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { note: "x" }, CARLA)).status, 403);
  assert.equal((await call("DELETE", `/api/appointments/${aid}`, null, CARLA)).status, 403);
  // Der eingeplante Techniker (kein Admin) darf den Status setzen.
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { status: "erledigt" }, BERND)).status, 200);
  // Carla legt selbst einen an und darf ihn wieder löschen.
  const own = await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 62 * H, endsAt: MON + 63 * H }), CARLA);
  assert.equal(own.status, 201);
  assert.equal((await call("DELETE", `/api/appointments/${own.data.appointment.id}`, null, CARLA)).status, 200);
  // Admin darf alles.
  assert.equal((await call("DELETE", `/api/appointments/${aid}`)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?").get(id).n, 0);
  const del = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_deleted");
  assert.equal(del.length, 2);
  assert.equal(del[1].payload.userName, "Bernd Keller");
});

test("Wochenabfrage: Zeitraum in Ortszeit, Ticketangaben, Filter Person/Gruppe, Prüfung der Parameter", async () => {
  db.prepare("DELETE FROM ticket_appointments").run();
  const id = await newTicket({ title: "Woche", priority: "hoch" });
  const inWeek = (await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 1 * H, endsAt: MON + 2 * H }))).data.appointment.id;
  // Sonntag 23:00–24:00 Berlin liegt noch in der Woche, Montag danach 00:30 nicht mehr.
  const sun = (await call("POST", `/api/tickets/${id}/appointments`, appt({ username: "c.wolf", startsAt: MON + (6 * 24 + 23) * H, endsAt: MON + 7 * 24 * H }))).data.appointment.id;
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 7 * 24 * H + H / 2, endsAt: MON + 7 * 24 * H + H }));
  // Sonntag davor 22:00–23:00 Berlin (20:00–21:00 UTC) gehört nicht mehr dazu.
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON - 2 * H, endsAt: MON - H }));
  const team = (await call("POST", `/api/tickets/${id}/appointments`, { teamId: werkstatt, startsAt: MON + 26 * H, endsAt: MON + 28 * H })).data.appointment.id;

  const all = await call("GET", "/api/appointments?from=2026-09-28&to=2026-10-04");
  assert.equal(all.status, 200);
  assert.deepEqual(all.data.appointments.map((a) => a.id).sort(), [inWeek, sun, team].sort());
  const a = all.data.appointments.find((x) => x.id === inWeek);
  assert.equal(a.ticketTitle, "Woche");
  assert.equal(a.customerName, "Musterbau GmbH");
  assert.equal(a.priority, "hoch");
  assert.ok(a.ticketStatus);
  assert.match(a.ticketLabel, /^T-\d+/);

  const bernd = await call("GET", "/api/appointments?from=2026-09-28&to=2026-10-04&username=b.keller");
  assert.deepEqual(bernd.data.appointments.map((x) => x.id), [inWeek]);
  const both = await call("GET", `/api/appointments?from=2026-09-28&to=2026-10-04&username=c.wolf&teamId=${werkstatt}`);
  assert.deepEqual(both.data.appointments.map((x) => x.id).sort(), [sun, team].sort());

  assert.equal((await call("GET", "/api/appointments?from=2026-09-28")).status, 400);
  assert.equal((await call("GET", "/api/appointments?from=2026-02-30&to=2026-03-01")).status, 400);
  assert.equal((await call("GET", "/api/appointments?from=2026-10-04&to=2026-09-28")).status, 400);
  assert.equal((await call("GET", "/api/appointments?from=2026-01-01&to=2026-12-31")).status, 400);
});

test("Ticketliste: nextAppointmentAt nur für künftige geplante Termine", async () => {
  const id = await newTicket({ title: "Liste mit Termin" });
  const now = Date.now();
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: now - 3 * H, endsAt: now - 2 * H }));
  const soon = now + 48 * H;
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: soon + 5 * H, endsAt: soon + 6 * H }));
  const cancelled = await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: soon, endsAt: soon + H }));
  await call("PATCH", `/api/appointments/${cancelled.data.appointment.id}`, { status: "abgesagt" });
  const list = (await call("GET", "/api/tickets?q=Liste%20mit%20Termin")).data.tickets;
  const row = list.find((t) => t.id === id);
  assert.equal(row.nextAppointmentAt, soon + 5 * H);
  assert.equal(row.nextAppointmentWho, "Bernd Keller");
  const plain = await newTicket({ title: "Liste ohne Termin" });
  const row2 = (await call("GET", "/api/tickets?q=Liste%20ohne%20Termin")).data.tickets.find((t) => t.id === plain);
  assert.equal(row2.nextAppointmentAt, undefined);
  // Nur in der Liste, nicht im Detail.
  assert.equal((await call("GET", `/api/tickets/${id}`)).data.nextAppointmentAt, undefined);
});

test("Papierkorb: Termine gelöschter Kunden fehlen in Wochenansicht und Konflikten, Direktzugriff 404", async () => {
  const trashed = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Papierkorb AG", Date.now()).lastInsertRowid;
  const id = await newTicket({ title: "Papierkorb" }, trashed);
  const day = MON + 4 * 24 * H;
  const r = await call("POST", `/api/tickets/${id}/appointments`, appt({ username: "c.wolf", startsAt: day + 8 * H, endsAt: day + 9 * H }));
  assert.equal(r.status, 201);
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(trashed);
  const week = await call("GET", "/api/appointments?from=2026-09-28&to=2026-10-04");
  assert.ok(!week.data.appointments.some((a) => a.id === r.data.appointment.id));
  const other = await newTicket({ title: "Neben Papierkorb" });
  const c = await call("POST", `/api/tickets/${other}/appointments`, appt({ username: "c.wolf", startsAt: day + 8 * H, endsAt: day + 9 * H }));
  assert.deepEqual(c.data.conflicts, []);
  assert.equal((await call("GET", `/api/tickets/${id}/appointments`)).status, 404);
  assert.equal((await call("PATCH", `/api/appointments/${r.data.appointment.id}`, { note: "x" })).status, 404);
  assert.equal((await call("DELETE", `/api/appointments/${r.data.appointment.id}`)).status, 404);
});

test("Kaskade: wird das Ticket gelöscht, gehen seine Termine mit; gelöschte Gruppe lässt den Termin stehen", async () => {
  const id = await newTicket({ title: "Kaskade" });
  await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 80 * H, endsAt: MON + 81 * H }));
  const tmp = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES ('Temp', 98, 1, ?)").run(Date.now()).lastInsertRowid;
  const g = await call("POST", `/api/tickets/${id}/appointments`, { username: "b.keller", teamId: tmp, startsAt: MON + 82 * H, endsAt: MON + 83 * H });
  assert.equal(g.status, 201);
  db.prepare("DELETE FROM teams WHERE id = ?").run(tmp);
  assert.equal(db.prepare("SELECT team_id FROM ticket_appointments WHERE id = ?").get(g.data.appointment.id).team_id, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?").get(id).n, 2);
  db.prepare("DELETE FROM tickets WHERE id = ?").run(id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?").get(id).n, 0);
});

test("Autosave: Änderungen desselben Termins ergeben einen Verlaufseintrag und eine Glocke; Ungültiges wird abgelehnt", async () => {
  const id = await newTicket({ title: "Autosave-Termin" });
  const r = await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 70 * H, endsAt: MON + 71 * H }));
  const aid = r.data.appointment.id;
  const AUTO = { ...ADMIN, "X-Autosave": "1" };
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { startsAt: MON + 72 * H, endsAt: MON + 73 * H }, AUTO)).status, 200);
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { startsAt: MON + 72 * H, endsAt: MON + 74 * H }, AUTO)).status, 200);
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { note: "Zugang beim Pförtner" }, AUTO)).status, 200);
  // Ungültiger Zwischenstand (Ende vor Beginn) wird nicht gespeichert.
  assert.equal((await call("PATCH", `/api/appointments/${aid}`, { endsAt: MON + 71 * H }, AUTO)).status, 400);
  const t = (await call("GET", `/api/tickets/${id}`)).data;
  const events = t.events.filter((e) => e.kind === "appointment_changed");
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.from.startsAt, MON + 70 * H); // erster Vorher-Stand bleibt
  assert.equal(events[0].payload.endsAt, MON + 74 * H); // letzter Nachher-Stand gewinnt
  assert.equal(t.appointments.find((a) => a.id === aid).note, "Zugang beim Pförtner");
  const notes = (await call("GET", "/api/notifications", null, BERND)).data.notifications.filter((x) => x.ticketId === id && /verschoben/.test(x.text));
  assert.equal(notes.length, 1, JSON.stringify(notes));
});

test("Autosave: Benachrichtigung folgt dem Vergleich mit dem Stand, nicht dem Merge", async () => {
  const AUTO = { ...ADMIN, "X-Autosave": "1" };
  const bell = async (id, who, re) => (await call("GET", "/api/notifications", null, who)).data.notifications.filter((x) => x.ticketId === id && re.test(x.text));
  // Erst Notiz (keine Glocke), dann binnen 5 Minuten die Uhrzeit: der Techniker erfährt es trotzdem.
  let id = await newTicket({ title: "Notiz dann Zeit" });
  let aid = (await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 80 * H, endsAt: MON + 81 * H }))).data.appointment.id;
  await call("PATCH", `/api/appointments/${aid}`, { note: "x" }, AUTO);
  await call("PATCH", `/api/appointments/${aid}`, { startsAt: MON + 82 * H, endsAt: MON + 83 * H }, AUTO);
  assert.equal((await bell(id, BERND, /verschoben/)).length, 1);
  // Zweite Verschiebung im selben Eintrag: keine zweite Glocke.
  await call("PATCH", `/api/appointments/${aid}`, { startsAt: MON + 84 * H, endsAt: MON + 85 * H }, AUTO);
  assert.equal((await bell(id, BERND, /verschoben/)).length, 1);
  // Umplanen auf Carla nach dem Verschieben: beide werden benachrichtigt.
  await call("PATCH", `/api/appointments/${aid}`, { username: "c.wolf" }, AUTO);
  assert.equal((await bell(id, BERND, /übergeben/)).length, 1);
  assert.equal((await bell(id, CARLA, /geplant/)).length, 1);
  // Alles zurück auf den Ausgangsstand: leerer Eintrag verschwindet.
  id = await newTicket({ title: "Zurück" });
  aid = (await call("POST", `/api/tickets/${id}/appointments`, appt({ startsAt: MON + 90 * H, endsAt: MON + 91 * H, note: "n" }))).data.appointment.id;
  await call("PATCH", `/api/appointments/${aid}`, { location: "remote" }, AUTO);
  await call("PATCH", `/api/appointments/${aid}`, { location: "vor_ort" }, AUTO);
  const ev = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed");
  assert.equal(ev.length, 0);
});
