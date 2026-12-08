// Kanal „In-App" (Glocke, Heute-Runde 2026-09-26): settings löst Empfänger auf, filtert nach der
// Vorgabe/eigenen Wahl für In-App und reicht sie an den Posteingang im Kundenstamm weiter —
// unabhängig vom Mailweg, ohne die Antwort von /api/internal/notify zu verändern.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-inapp-");
const { createApp } = require("../server");
const { EVENTS } = require("../lib/events");

const users = {
  anna: { username: "anna", name: "Anna", email: "anna@example.test", isActive: true },
  ben: { username: "ben", name: "Ben", email: "ben@example.test", isActive: true },
  carl: { username: "carl", name: "Carl", email: "", isActive: true },
  dora: { username: "dora", name: "Dora", email: "dora@example.test", isActive: false },
  "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  // Admin der Vorgaben (frische Authentik-Auskunft: Superuser).
  "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
};
const directory = H.fakeDirectory({ users, groups: { "tool-tickets": ["anna", "ben", "carl", "dora", "b.keller"] } });
const pushed = [];
let pushResult = { status: 200, data: { inserted: 1, ignored: 0 } };
const customersClient = {
  async pushInbox(body) {
    pushed.push(body);
    if (pushResult instanceof Error) throw pushResult;
    return pushResult;
  },
};

let app;
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  // Ohne E-Mail-Konnektor: der Posteingang muss trotzdem gefüllt werden.
  app = createApp({ directory, customersClient });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

function payload(extra = {}) {
  return { app: "tickets", event: "tickets.customer_reply", subject: "[T-7] Kunde hat geantwortet", text: "\nNeue Antwort vom Kunden.\nZweite Zeile", url: "https://tickets.example.test/#/t/7", dedupeKey: "k7", ...extra };
}

test("Katalog: jedes Ereignis hat eine In-App-Vorgabe, Zuweisungen sind an", () => {
  for (const e of EVENTS) assert.equal(typeof e.inapp, "boolean", e.event);
  assert.equal(EVENTS.find((e) => e.event === "tickets.assigned").inapp, true);
  assert.equal(EVENTS.find((e) => e.event === "tickets.new_unassigned").inapp, true, "neue unzugewiesene Tickets erscheinen in der Glocke");
  assert.equal(EVENTS.find((e) => e.event === "tickets.report_monthly").inapp, false);
});

test("notify: In-App-Empfänger ohne Auslöser und Inaktive, auch ohne Adresse und ohne Konnektor", async () => {
  pushed.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ actor: "anna", recipients: { groups: ["tool-tickets"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await app.settleInbox();
  assert.equal(pushed.length, 1);
  const p = pushed[0];
  assert.deepEqual(p.users.sort(), ["b.keller", "ben", "carl"]);
  assert.equal(p.app, "tickets");
  assert.equal(p.event, "tickets.customer_reply");
  assert.equal(p.label, "Kunde hat geantwortet");
  assert.equal(p.title, "[T-7] Kunde hat geantwortet");
  assert.equal(p.text, "Neue Antwort vom Kunden.", "nur die erste nicht leere Zeile");
  assert.equal(p.url, "https://tickets.example.test/#/t/7");
  assert.equal(p.dedupeKey, "k7");
  assert.ok(Object.prototype.hasOwnProperty.call(p, "customerId"), "Schlüssel customerId ist immer da (Kundenkreis der Glocke)");
  assert.equal(p.customerId, null, "Meldung ohne Kunden: ausdrücklich null");
});

test("Posteingang trägt den Kunden der Meldung (customerId, zentrale Kennung) für den Kundenkreis beim Lesen", async () => {
  pushed.length = 0;
  const central = "0b8f6c1e-2d3a-4c5b-8e9f-0a1b2c3d4e5f";
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ customerId: central, recipients: { users: ["ben"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await app.settleInbox();
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].customerId, central);

  pushed.length = 0;
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ noCustomer: true, recipients: { users: ["ben"] } }) });
  await app.settleInbox();
  assert.equal(pushed.length, 1);
  assert.ok(Object.prototype.hasOwnProperty.call(pushed[0], "customerId"));
  assert.equal(pushed[0].customerId, null);
});

test("eigene Wahl „In der App: aus“ nimmt nur diesen Kanal weg; Vorgabe aus → niemand", async () => {
  const off = await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "inapp:tickets.customer_reply": false } });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  const ev = off.data.events.find((e) => e.event === "tickets.customer_reply");
  assert.equal(ev.inapp, false);
  assert.equal(ev.inappOwn, false);
  assert.equal(ev.mail, true, "Mail bleibt unberührt");
  assert.equal(ev.own, null);

  pushed.length = 0;
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["b.keller", "ben"] } }) });
  await app.settleInbox();
  assert.deepEqual(pushed[0].users, ["ben"]);

  await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "inapp:tickets.customer_reply": null } });
  // Vorgabe (Admin) für In-App aus: niemand bekommt es in der App, niemand wird angefragt.
  const d = await call("PUT", "/api/notifications/defaults", { body: { "inapp:tickets.customer_reply": false } });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.events.find((e) => e.event === "tickets.customer_reply").inapp, false);
  assert.equal(d.data.events.find((e) => e.event === "tickets.customer_reply").mail, true);
  pushed.length = 0;
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["b.keller", "ben"] } }) });
  await app.settleInbox();
  assert.equal(pushed.length, 0);
  await call("PUT", "/api/notifications/defaults", { body: { "inapp:tickets.customer_reply": true } });
});

test("ungültige Schlüssel werden abgewiesen", async () => {
  assert.equal((await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "inapp:gibts.nicht": true } })).status, 400);
  assert.equal((await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "inapp:tickets.assigned": "ja" } })).status, 400);
  assert.equal((await call("PUT", "/api/notifications/defaults", { body: { "inapp:tickets.assigned": null } })).status, 400);
});

test("ein nicht erreichbarer Kundenstamm ändert die Antwort von notify nicht", async () => {
  pushResult = new Error("ECONNREFUSED");
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["ben"] } }) });
  assert.equal(r.status, 200);
  await app.settleInbox();
  pushResult = { status: 200, data: {} };
});

test("Protokoll der Vorgaben trennt die Kanäle (inapp:-Präfix)", async () => {
  await call("PUT", "/api/notifications/defaults", { body: { "inapp:status.recovered": true } });
  const a = await call("GET", "/api/audit?action=notifications.defaults");
  const entry = a.data.entries[0];
  assert.equal(entry.action, "notifications.defaults");
  assert.equal(entry.before["inapp:status.recovered"], false);
  assert.equal(entry.after["inapp:status.recovered"], true);
  assert.equal(entry.after["status.recovered"], false);
  await call("PUT", "/api/notifications/defaults", { body: { "inapp:status.recovered": false } });
});

test("Nahtstellen R3: channels [\"inapp\"] füllt nur den Posteingang (App mit eigenem Mailweg), ungültige Kanäle → 400", async () => {
  pushed.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ event: "tickets.assigned", recipients: { users: ["ben"] }, channels: ["inapp"], dedupeKey: "r3-inapp" }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.inappOnly, true);
  assert.equal(r.data.sent, 0, "keine Mail");
  await app.settleInbox();
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0].users, ["ben"]);
  for (const channels of [[], ["fax"], "inapp"]) {
    const bad = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["ben"] }, channels }) });
    assert.equal(bad.status, 400, JSON.stringify(channels));
  }
});

test("notify: Auslöser als E-Mail (doku) bekommt auch keinen Posteingangseintrag; notifyActor-Ereignis schon", async () => {
  pushed.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ actor: "Anna@Example.test", recipients: { groups: ["tool-tickets"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await app.settleInbox();
  assert.deepEqual(pushed[0].users.sort(), ["b.keller", "ben", "carl"], "anna (Auslöser per E-Mail) fehlt");

  pushed.length = 0;
  const hold = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: {
    app: "doku", event: "doku.rmm_hold", actor: "anna@example.test", recipients: { groups: ["tool-tickets"] },
    subject: "Bedenkzeit", text: "Eine riskante RMM-Aktion wartet.", dedupeKey: "inapp-actor-mail",
  } });
  assert.equal(hold.status, 200, JSON.stringify(hold.data));
  await app.settleInbox();
  assert.ok(pushed[0].users.includes("anna"), "notifyActor: Auslöser bekommt die Glocke trotzdem");
});
