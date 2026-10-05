"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup();
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");

const users = {
  anna: { username: "anna", name: "Anna", email: "anna@example.test", isActive: true },
  ben: { username: "ben", name: "Ben", email: "ben@example.test", isActive: true },
  carl: { username: "carl", name: "Carl", email: "", isActive: true },
  dora: { username: "dora", name: "Dora", email: "dora@example.test", isActive: false },
};
for (let i = 1; i <= 7; i++) users[`u${i}`] = { username: `u${i}`, name: `U${i}`, email: `u${i}@example.test`, isActive: true };
const directory = H.fakeDirectory({
  users,
  groups: { "tool-tickets": ["anna", "ben", "carl", "dora"], "tool-status": ["u1", "u2", "u3", "u4", "u5", "u6", "u7"] },
});
const nm = H.fakeNodemailer();
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const db = getDb();
  const v = V.validateMailConfig({ kind: "smtp", smtp: { host: "smtp.firma.de", security: "tls", from: "it@firma.de" } });
  connector.saveConfig(db, v.value, "test");
  server = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

function payload(extra = {}) {
  return { app: "tickets", event: "tickets.customer_reply", subject: "[T-7] Kunde hat geantwortet", text: "Neue Antwort.", url: "https://tickets.example.test/#/t/7", ...extra };
}

test("Gruppe → Nutzer: inaktive und adresslose werden übersprungen, Auslöser bekommt nichts", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ actor: "anna", recipients: { groups: ["tool-tickets"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sent, 1);
  const reasons = Object.fromEntries(r.data.skipped.map((s) => [s.username, s.reason]));
  assert.deepEqual(reasons, { anna: "selbst-ausgeloest", carl: "keine-adresse", dora: "inaktiv" });
  assert.deepEqual(nm.sent[0].to, ["ben@example.test"]);
  assert.match(nm.sent[0].text, /Öffnen: https:\/\/tickets\.example\.test/);
  assert.match(nm.sent[0].text, /settings\.example\.test\/#\/konto/);
});

test("Auslöser als E-Mail (doku meldet X-Authentik-Email) wird ebenfalls übersprungen", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ actor: "Anna@Example.test", recipients: { groups: ["tool-tickets"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const reasons = Object.fromEntries(r.data.skipped.map((s) => [s.username, s.reason]));
  assert.equal(reasons.anna, "selbst-ausgeloest");
  assert.deepEqual(nm.sent[0].to, ["ben@example.test"]);
});

test("Anhang (z. B. doku's RMM-Monatsbericht-PDF) kommt beim Empfänger an", async () => {
  nm.sent.length = 0;
  const pdf = Buffer.from("%PDF-1.4 fake report").toString("base64");
  const r = await call("POST", "/api/internal/notify", {
    headers: H.INTERNAL,
    body: payload({
      actor: "anna", recipients: { users: ["ben"] },
      attachments: [{ filename: "RMM-Monatsbericht.pdf", contentType: "application/pdf", contentBase64: pdf }],
    }),
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sent, 1);
  assert.equal(nm.sent.length, 1);
  assert.equal(nm.sent[0].attachments.length, 1);
  assert.equal(nm.sent[0].attachments[0].filename, "RMM-Monatsbericht.pdf");
  assert.equal(nm.sent[0].attachments[0].contentType, "application/pdf");
});

test("Unbekannter Nutzer wird gemeldet, nicht verschickt", async () => {
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["niemand"] } }) });
  assert.deepEqual(r.data.skipped, [{ username: "niemand", reason: "unbekannt" }]);
});

test("Persönliche Wahl schlägt die Vorgabe (an → aus, aus → an)", async () => {
  getDb().prepare("INSERT OR REPLACE INTO notification_prefs (username, event, mail, updated_at) VALUES ('ben', 'tickets.customer_reply', 0, 1)").run();
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ recipients: { users: ["ben"] } }) });
  assert.deepEqual(r.data.skipped, [{ username: "ben", reason: "abgeschaltet" }]);
  // tickets.watch_update ist per Vorgabe aus — mit eigener Wahl an kommt es doch.
  getDb().prepare("INSERT OR REPLACE INTO notification_prefs (username, event, mail, updated_at) VALUES ('ben', 'tickets.watch_update', 1, 1)").run();
  const r2 = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ event: "tickets.watch_update", recipients: { users: ["ben", "anna"] } }) });
  assert.equal(r2.data.sent, 1);
  assert.deepEqual(r2.data.skipped, [{ username: "anna", reason: "abgeschaltet" }]);
});

test("dedupeKey: innerhalb einer Stunde nur einmal je Empfänger", async () => {
  nm.sent.length = 0;
  const body = payload({ event: "tickets.assigned", recipients: { users: ["anna"] }, dedupeKey: "T-7-assign" });
  const a = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body });
  const b = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body });
  assert.equal(a.data.sent, 1);
  assert.equal(b.data.sent, 0);
  assert.deepEqual(b.data.skipped, [{ username: "anna", reason: "dedupe" }]);
  // Nach Ablauf wieder zugelassen
  getDb().prepare("UPDATE notify_dedupe SET ts = ts - 3600001").run();
  const c = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body });
  assert.equal(c.data.sent, 1);
  assert.equal(nm.sent.length, 2);
});

test("dedupeKey: gleichzeitige Aufrufe — nur einer versendet (Reservierung vor dem Versand)", async () => {
  nm.sent.length = 0;
  const body = payload({ event: "tickets.assigned", recipients: { users: ["ben"] }, dedupeKey: "T-8-race" });
  const [a, b] = await Promise.all([
    call("POST", "/api/internal/notify", { headers: H.INTERNAL, body }),
    call("POST", "/api/internal/notify", { headers: H.INTERNAL, body }),
  ]);
  assert.equal(a.data.sent + b.data.sent, 1);
  assert.equal(nm.sent.length, 1);
});

test("dedupeKey: gescheiterter Versand gibt die Reservierung wieder frei", async () => {
  const notify = require("../lib/notify");
  const n = { app: "tickets", event: "tickets.assigned", dedupeKey: "T-9", subject: "s", text: "t", url: null };
  const u = users.anna;
  const r1 = await notify.deliver(getDb(), n, [u], { sendFn: async () => ({ ok: false, error: "x" }) });
  assert.deepEqual(r1.skipped, [{ username: "anna", reason: "versand-fehlgeschlagen" }]);
  const r2 = await notify.deliver(getDb(), n, [u], { sendFn: async () => ({ ok: true }) });
  assert.equal(r2.sent, 1);
  const r3 = await notify.deliver(getDb(), n, [u], { sendFn: async () => ({ ok: true }) });
  assert.deepEqual(r3.skipped, [{ username: "anna", reason: "dedupe" }]);
});

test("Mehr als 5 Empfänger: sofort 202, Versand im Hintergrund", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ event: "status.outage", app: "status", recipients: { groups: ["tool-status"] } }) });
  assert.equal(r.status, 202);
  assert.equal(r.data.queued, true);
  assert.equal(r.data.recipients, 7);
  for (let i = 0; i < 50 && nm.sent.length < 7; i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(nm.sent.length, 7);
});

test("Ungültige Anfrage: 400 mit Feldern", async () => {
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: { app: "tickets", event: "x" } });
  assert.equal(r.status, 400);
  assert.ok(r.data.fields.event);
});

test("notifyActor (doku.rmm_hold): der Auslöser bekommt Mail und Posteingang trotzdem", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: {
    app: "doku", event: "doku.rmm_hold", actor: "anna", recipients: { groups: ["tool-tickets"] },
    subject: "Bedenkzeit: Agent sperren", text: "Eine riskante RMM-Aktion wartet.", dedupeKey: "rmm-hold-notify-actor",
  } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sent, 2);
  const reasons = Object.fromEntries(r.data.skipped.map((s) => [s.username, s.reason]));
  assert.deepEqual(reasons, { carl: "keine-adresse", dora: "inaktiv" });
  assert.ok(nm.sent.some((m) => String(m.to).includes("anna@example.test")));
});

test("notifyActor mit Auslöser als E-Mail (doku: X-Authentik-Email, Groß-/Kleinschreibung egal): bekommt die Meldung trotzdem", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: {
    app: "doku", event: "doku.rmm_hold", actor: "ANNA@example.TEST", recipients: { groups: ["tool-tickets"] },
    subject: "Bedenkzeit: Agent sperren", text: "Eine riskante RMM-Aktion wartet.", dedupeKey: "rmm-hold-notify-actor-mail",
  } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const reasons = Object.fromEntries(r.data.skipped.map((s) => [s.username, s.reason]));
  assert.ok(!Object.values(reasons).includes("selbst-ausgeloest"), JSON.stringify(reasons));
  assert.ok(nm.sent.some((m) => String(m.to).includes("anna@example.test")));
});

test("Auslöser als E-Mail wird nur dann ausgeschlossen, wenn sie genau zu einem Empfänger gehört", async () => {
  nm.sent.length = 0;
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: payload({ actor: "jemand.anderes@example.test", recipients: { groups: ["tool-tickets"] } }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const reasons = Object.fromEntries(r.data.skipped.map((s) => [s.username, s.reason]));
  assert.ok(!Object.values(reasons).includes("selbst-ausgeloest"), "fremde Adresse schließt niemanden aus");
  assert.notEqual(reasons.anna, "selbst-ausgeloest");
  assert.ok(nm.sent.some((m) => String(m.to).includes("anna@example.test")), JSON.stringify(r.data));
});
