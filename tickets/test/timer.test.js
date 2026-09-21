// Stoppuhr je Nutzer und Ticket.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-timer-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const USER2 = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b.keller@example.test", "X-Authentik-Groups": "tool-tickets" };
let server;
let base;
let ticketA;
let ticketB;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER2 });
  const customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketA = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker" } })).data.id;
  ticketB = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN" } })).data.id;
});
after(() => server.close());

test("Timer: ohne laufende Messung liefert /api/timer null, Stopp ist 404", async () => {
  assert.equal((await call("GET", "/api/timer")).data.timer, null);
  assert.equal((await call("POST", "/api/timer/stop")).status, 404);
});

test("Timer: starten, laufend lesen, zweiter Start auf demselben Ticket ist 409", async () => {
  const start = await call("POST", `/api/tickets/${ticketA}/timer/start`);
  assert.equal(start.status, 201);
  assert.equal(start.data.timer.ticketId, ticketA);
  assert.equal(start.data.timer.label, "T-1001");
  const running = (await call("GET", "/api/timer")).data.timer;
  assert.equal(running.ticketId, ticketA);
  assert.ok(running.elapsedMs >= 0);
  assert.equal((await call("POST", `/api/tickets/${ticketA}/timer/start`)).status, 409);
});

test("Timer: Start auf einem anderen Ticket löst die vorige Messung ab und meldet das", async () => {
  const start = await call("POST", `/api/tickets/${ticketB}/timer/start`);
  assert.equal(start.status, 201);
  assert.equal(start.data.timer.ticketId, ticketB);
  assert.equal(start.data.replaced.ticketId, ticketA);
  assert.equal((await call("GET", "/api/timer")).data.timer.ticketId, ticketB);
});

test("Timer: Stopp liefert vorgeschlagene Minuten (mindestens 1) und beendet die Messung", async () => {
  const stop = await call("POST", "/api/timer/stop");
  assert.equal(stop.status, 200);
  assert.equal(stop.data.stopped.ticketId, ticketB);
  assert.equal(stop.data.stopped.minutes, 1);
  assert.equal((await call("GET", "/api/timer")).data.timer, null);
  // Der Stopp erfasst selbst KEINE Zeit — das macht erst der Dialog.
  assert.equal((await call("GET", `/api/tickets/${ticketB}`)).data.timeEntries.length, 0);
});

test("Timer: jeder Nutzer hat eine eigene Uhr, unbekanntes Ticket ist 404", async () => {
  await call("POST", `/api/tickets/${ticketA}/timer/start`);
  await call("POST", `/api/tickets/${ticketB}/timer/start`, { headers: USER2 });
  assert.equal((await call("GET", "/api/timer")).data.timer.ticketId, ticketA);
  assert.equal((await call("GET", "/api/timer", { headers: USER2 })).data.timer.ticketId, ticketB);
  assert.equal((await call("POST", "/api/tickets/999999/timer/start")).status, 404);
});

test("Timer: das Ticketdetail sagt, ob für dieses Ticket gerade gemessen wird", async () => {
  const a = (await call("GET", `/api/tickets/${ticketA}`)).data;
  assert.equal(a.timer.running, true);
  const b = (await call("GET", `/api/tickets/${ticketB}`)).data;
  assert.equal(b.timer.running, false);
  assert.equal(b.timer.ticketId, ticketA);
});
