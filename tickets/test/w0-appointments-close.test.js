// Welle 0, Punkt 4: geplante Termine beim Lösen/Schließen eines Tickets.
//  - vergangene geplante Termine werden automatisch „erledigt“ (kein Absagetext, keine Benachrichtigung),
//  - zukünftige bleiben unverändert, außer der Nutzer stimmt zu (appointmentsOnClose: "absagen"):
//    dann „abgesagt“ und der eingeplante Techniker wird wie bei jeder Absage benachrichtigt,
//  - „belassen“ und kein Wunsch ändern nichts an zukünftigen Terminen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-w0-appt-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const BERND = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Bernd Keller", "X-Authentik-Email": "b@example", "X-Authentik-Groups": "tool-tickets" };
const H = 3600 * 1000;
let server;
let base;
let db;
let customerId;

async function call(method, url, body, headers = ADMIN) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function ticketWith(...appointments) {
  const id = (await call("POST", "/api/tickets", { customerId, title: "Termintest" })).data.id;
  const ids = [];
  for (const a of appointments) {
    const r = await call("POST", `/api/tickets/${id}/appointments`, { username: "b.keller", location: "vor_ort", ...a });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    ids.push(r.data.appointment.id);
  }
  return { id, ids };
}
const statusOf = (id) => db.prepare("SELECT status FROM ticket_appointments WHERE id = ?").get(id).status;
const bell = () => db.prepare("SELECT text FROM notifications WHERE username = 'b.keller' AND kind = 'appointment' ORDER BY id").all().map((r) => r.text);

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me", null, ADMIN);
  await call("GET", "/api/me", null, BERND);
  customerId = (await call("POST", "/api/customers", { name: "Termin GmbH" })).data.id;
});
after(() => server.close());

const past = () => ({ startsAt: Date.now() - 30 * H, endsAt: Date.now() - 29 * H });
const future = (days = 3) => ({ startsAt: Date.now() + days * 24 * H, endsAt: Date.now() + days * 24 * H + H });

test("Lösen: vergangener geplanter Termin wird „erledigt“, ohne Benachrichtigung; zukünftiger bleibt geplant", async () => {
  const { id, ids } = await ticketWith(past(), future());
  const notified = bell().length;
  assert.equal((await call("PATCH", `/api/tickets/${id}`, { status: "geloest" })).status, 200);
  assert.equal(statusOf(ids[0]), "erledigt");
  assert.equal(statusOf(ids[1]), "geplant", "ohne Zustimmung wird nichts abgesagt");
  assert.equal(bell().length, notified, "keine stille Absage-Benachrichtigung");
  const ev = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].payload.status, "erledigt");
  assert.equal(ev[0].payload.from.status, "geplant");
});

test("Lösen mit „belassen“: zukünftige Termine bleiben geplant", async () => {
  const { id, ids } = await ticketWith(future(2));
  await call("PATCH", `/api/tickets/${id}`, { status: "geloest", appointmentsOnClose: "belassen" });
  assert.equal(statusOf(ids[0]), "geplant");
});

test("Schließen mit „absagen“: zukünftige Termine abgesagt, Techniker benachrichtigt, Verlauf vermerkt es", async () => {
  const { id, ids } = await ticketWith(past(), future(1), future(5));
  const notified = bell().length;
  const r = await call("PATCH", `/api/tickets/${id}`, { status: "geschlossen", appointmentsOnClose: "absagen" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(statusOf(ids[0]), "erledigt");
  assert.equal(statusOf(ids[1]), "abgesagt");
  assert.equal(statusOf(ids[2]), "abgesagt");
  const now = bell();
  assert.equal(now.length, notified + 2, "eine Benachrichtigung je abgesagtem Termin");
  assert.match(now[now.length - 1], /abgesagt/);
  const ev = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed").map((e) => e.payload.status).sort();
  assert.deepEqual(ev, ["abgesagt", "abgesagt", "erledigt"]);
});

test("„absagen“ ohne Statuswechsel auf gelöst/geschlossen tut nichts; ungültiger Wert wird abgelehnt", async () => {
  const { id, ids } = await ticketWith(future(2));
  assert.equal((await call("PATCH", `/api/tickets/${id}`, { status: "offen", appointmentsOnClose: "absagen" })).status, 200);
  assert.equal(statusOf(ids[0]), "geplant");
  assert.equal((await call("PATCH", `/api/tickets/${id}`, { status: "geloest", appointmentsOnClose: "vielleicht" })).status, 400);
  assert.equal(statusOf(ids[0]), "geplant");
});

test("Abgesagte und erledigte Termine werden nicht noch einmal angefasst", async () => {
  const { id, ids } = await ticketWith(past(), future());
  await call("PATCH", `/api/tickets/${id}`, { status: "geloest" });
  const before = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed").length;
  await call("PATCH", `/api/tickets/${id}`, { status: "offen" });
  await call("PATCH", `/api/tickets/${id}`, { status: "geloest" });
  const after1 = (await call("GET", `/api/tickets/${id}`)).data.events.filter((e) => e.kind === "appointment_changed").length;
  assert.equal(after1, before, "der schon erledigte Termin erzeugt keinen zweiten Eintrag");
  assert.equal(statusOf(ids[0]), "erledigt");
});

test("Absage-Benachrichtigungen gehen erst nach dem Commit raus (Quelltext-Vertrag)", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const appt = fs.readFileSync(path.join(__dirname, "..", "lib", "appointments.js"), "utf8");
  const fn = appt.slice(appt.indexOf("function cancelFutureOnClose"), appt.indexOf('app.delete("/api/appointments/:id"'));
  assert.doesNotMatch(fn.split("return () =>")[0], /notifyFormerTechnician\(/, "nicht innerhalb der Schleife senden");
  assert.match(fn, /return \(\) => \{ for \(const r of rows\) notifyFormerTechnician/);
  assert.match(server, /sendAppointmentNotices = apptApi\.cancelFutureOnClose/);
  assert.ok(server.indexOf("sendAppointmentNotices();") > server.indexOf("sendAppointmentNotices = apptApi"), "Aufruf nach der Transaktion");
});
