// Empfänger für "das Team": Gruppenmitglieder, sonst Nutzer mit Pool-Recht, immer admins/tool-tickets
// zusätzlich, Rückfall bei nicht erreichbaren Rechten. Dazu: die Anlage-Mail eines unzugewiesenen Tickets.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-staff-"));
process.env.INTERNAL_SECRET = "test";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "SETTINGS_INTERNAL_SECRET", "SETTINGS_PERMS_SECRET"]) delete process.env[k];

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { staffRecipients } = require("../lib/staff-recipients");
const N = require("../lib/notify");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server, base, db, app;

async function call(method, url, body) {
  const res = await fetch(base + url, { method, headers: { ...ADMIN, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const tick = () => new Promise((r) => setTimeout(r, 50));

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  const ins = db.prepare("INSERT OR REPLACE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)");
  ins.run("b.keller", "Ben Keller", "b.keller@example.test", 2);
  ins.run("c.leser", "Clara Leser", "c.leser@example.test", 3);
});
after(() => server.close());

const perms = (map) => async (u) => ({ source: "rollen", permissions: new Set(map[u] || []) });

test("Ohne Gruppe: alle mit Pool-Recht, dazu immer admins und tool-tickets", async () => {
  const r = await staffRecipients(db, {
    anyPerms: ["tickets.offene-pool-sehen", "tickets.alle-sehen"],
    permsFor: perms({ "b.keller": ["tickets.offene-pool-sehen"], "a.schmidt": ["tickets.alle-sehen"], "c.leser": ["tickets.anlegen"] }),
    isLocked: () => false,
  });
  assert.deepEqual([...r.users].sort(), ["a.schmidt", "b.keller"]);
  assert.deepEqual(r.groups, ["admins", "tool-tickets"]);
});

test("Mit Gruppe: nur deren Mitglieder (plus admins/tool-tickets)", async () => {
  const team = db.prepare("INSERT INTO teams (name, active, sort_order, created_at) VALUES ('Werkstatt-Test', 1, 99, 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO team_members (team_id, username) VALUES (?, 'c.leser')").run(team);
  const r = await staffRecipients(db, { teamId: team, anyPerms: ["tickets.offene-pool-sehen"], permsFor: perms({ "b.keller": ["tickets.offene-pool-sehen"] }), isLocked: () => false });
  assert.deepEqual(r.users, ["c.leser"]);
  assert.ok(r.groups.includes("admins") && r.groups.includes("tool-tickets"));
  // leere Gruppe: Rückfall auf die Rechte
  const empty = db.prepare("INSERT INTO teams (name, active, sort_order, created_at) VALUES ('Leer-Test', 1, 98, 1)").run().lastInsertRowid;
  const r2 = await staffRecipients(db, { teamId: empty, anyPerms: ["tickets.offene-pool-sehen"], permsFor: perms({ "b.keller": ["tickets.offene-pool-sehen"] }), isLocked: () => false });
  assert.deepEqual(r2.users, ["b.keller"]);
});

test("Rechteverwaltung nicht erreichbar oder wirft: keine Nutzer geraten, aber nie niemand (admins, tool-tickets)", async () => {
  const locked = await staffRecipients(db, { anyPerms: ["tickets.offene-pool-sehen"], permsFor: async () => ({ source: "gesperrt", permissions: new Set(["tickets.offene-pool-sehen"]) }), isLocked: (a) => a.source === "gesperrt" });
  assert.equal(locked.users, undefined);
  assert.deepEqual(locked.groups, ["admins", "tool-tickets"]);
  const boom = await staffRecipients(db, { anyPerms: ["tickets.offene-pool-sehen"], permsFor: async () => { throw new Error("weg"); }, isLocked: () => false });
  assert.deepEqual(boom, { groups: ["admins", "tool-tickets"] });
  const none = await staffRecipients(db, { anyPerms: ["tickets.offene-pool-sehen"], permsFor: perms({}), isLocked: () => false });
  assert.deepEqual(none, { groups: ["admins", "tool-tickets"] });
});

test("Zusatzgruppen werden angehängt, nie doppelt", async () => {
  const r = await staffRecipients(db, { anyPerms: [], extraGroups: ["admins", "x"], permsFor: perms({}), isLocked: () => false });
  assert.deepEqual(r.groups, ["admins", "tool-tickets", "x"]);
});

test("Neues Ticket ohne Zuständigen: die Anlage-Mail geht an Nutzer mit Pool-Recht UND die Gruppen, nicht nur an tool-tickets", async () => {
  const events = [];
  const orig = N.sendEvent;
  N.sendEvent = (e) => { events.push(e); return null; };
  try {
    const cid = (await call("POST", "/api/customers", { name: "Staff-Test GmbH" })).data.id;
    const t = await call("POST", "/api/tickets", { customerId: cid, title: "Ohne Zuständigen" });
    assert.equal(t.status, 201);
    await tick();
    const ev = events.find((e) => e.event === N.EVENTS.newUnassigned && e.ticket.id === t.data.id);
    assert.ok(ev, "Ereignis new_unassigned");
    assert.ok(ev.recipients.users && ev.recipients.users.includes("b.keller"), "Nutzer mit Recht stehen drin");
    assert.ok(ev.recipients.groups.includes("tool-tickets") && ev.recipients.groups.includes("admins"));
    // mit Zuständigem bleibt es beim Zuständigen
    events.length = 0;
    const t2 = await call("POST", "/api/tickets", { customerId: cid, title: "Mit Zuständigem", assignee: "b.keller" });
    await tick();
    const ev2 = events.find((e) => e.ticket.id === t2.data.id);
    assert.deepEqual(ev2.recipients, { users: ["b.keller"] });
  } finally {
    N.sendEvent = orig;
  }
});
