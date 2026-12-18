// Welle 0, Punkt 5: Rückkanal Ticket → doku-Alarm. Ursache im E2E-Test (2026-09-30): die Einstellung
// „RMM-Alarm auflösen, wenn das Ticket gelöst oder geschlossen wird“ war standardmäßig AUS, also
// rief tickets doku nie auf und der Alarm blieb offen. Seit W0-5 ist die Vorgabe AN; eine
// ausdrücklich gespeicherte Einstellung gilt weiter, und Tickets ohne doku-Alarm (RMM-Regel-Tickets)
// lösen keinen Leeraufruf aus.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-w0-alertclose-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "doku");
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ALERTS = require("../lib/alerts");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
// Dienst-Token des Dienstes, zu dem die Quelle gehört (Quelle ist an den Absender gebunden, Audit A6).
const ALERT_ISS = { status: "status", "doku-rmm": "doku", lookup: "lookup" };
const ALERT_AUTH = (body) => require("@emha/stack-core/service-auth-testkit").headers(ALERT_ISS[body && body.source] || "status", "tickets");

let server;
let base;
let db;
let doku;
let custId;
const got = [];

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const alert = (body) => call("POST", "/api/internal/alerts", { body, headers: ALERT_AUTH(body) });
const comments = (ticketId) => db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? ORDER BY id").all(ticketId).map((r) => r.body);
const waitFor = async (fn) => { for (let i = 0; i < 60; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
const settle = () => new Promise((r) => setTimeout(r, 150));

before(async () => {
  doku = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      got.push({ url: req.url, auth: req.headers["x-service-token"], body: JSON.parse(raw) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ resolved: 1, skipped: [] }));
    });
  });
  await new Promise((r) => doku.listen(0, "127.0.0.1", r));
  process.env.DOKU_URL = `http://127.0.0.1:${doku.address().port}`;
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  custId = (await call("POST", "/api/customers", { body: { name: "Rückkanal GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cent-w0", custId);
});
after(() => { server.close(); doku.close(); delete process.env.DOKU_URL; });

test("Vorgabe: der Rückkanal ist an, auch ohne gespeicherte Einstellung", async () => {
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = ?").get(ALERTS.SETTINGS_KEY).n, 0, "keine gespeicherte Einstellung");
  assert.equal(ALERTS.DEFAULT_SETTINGS.resolveSourceOnClose, true);
  assert.equal(ALERTS.readSettings(db).resolveSourceOnClose, true);
  const cur = ALERTS.readSettings(db);
  // Ein Rumpf ohne das Feld (ältere Oberfläche) schaltet ihn nicht heimlich aus, ausdrücklich false schon.
  const { resolveSourceOnClose, ...without } = cur;
  assert.equal(ALERTS.validateSettings(without).value.resolveSourceOnClose, true);
  assert.equal(ALERTS.validateSettings({ ...cur, resolveSourceOnClose: false }).value.resolveSourceOnClose, false);
});

test("Ticket aus einem doku-Alarm lösen: doku wird aufgerufen, der Alarm gilt als aufgelöst (Notiz im Ticket)", async () => {
  got.length = 0;
  const t = (await alert({ source: "doku-rmm", externalId: "check:1:device:512", customerCentralId: "cent-w0", severity: "error", title: "C: unter 10 % frei" })).data.ticket.id;
  assert.equal((await call("PATCH", `/api/tickets/${t}`, { body: { status: "geloest" } })).status, 200);
  assert.ok(await waitFor(() => comments(t).some((c) => /1 Alarm\(e\) in Dokumentation \(RMM\) aufgelöst/.test(c))), comments(t).join(" | "));
  assert.equal(got.length, 1);
  assert.equal(got[0].url, "/api/internal/rmm/alert-ticket-closed");
  assert.match(String(got[0].auth), /^v1\./);
  assert.deepEqual(got[0].body.externalIds, ["check:1:device:512"]);
  assert.equal(got[0].body.status, "geloest");
});

test("RMM-Regel-Ticket (Quelle monitoring, kein doku-Alarm): Lösen macht keinen Aufruf, keine Notiz, keinen Fehler", async () => {
  got.length = 0;
  const t = (await call("POST", "/api/tickets", { body: { customerId: custId, title: "Gerät nicht erreichbar: SRV-DC01" } })).data.id;
  db.prepare("UPDATE tickets SET source = 'monitoring', reporter_name = 'RMM-Regel' WHERE id = ?").run(t);
  const before = comments(t).length;
  const r = await call("PATCH", `/api/tickets/${t}`, { body: { status: "geloest" } });
  assert.equal(r.status, 200);
  await settle();
  assert.equal(got.length, 0, "ohne Alarm kein Aufruf an doku");
  assert.equal(comments(t).length, before, "keine Notiz über einen Rückkanal");
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(t).status, "geloest");
  const direct = await ALERTS.createAlertIntake({
    db, createTicket: () => { throw new Error("nicht erwartet"); }, setStatus: () => {}, addEvent: () => {}, unassignedCustomerId: () => custId, ticketLabel: (n) => `T-${n}`, ticketUrl: () => "",
  }).closeSourceAlerts(db.prepare("SELECT * FROM tickets WHERE id = ?").get(t), "geloest", "a.schmidt", { baseUrl: process.env.DOKU_URL, secret: "alerts-test-secret" });
  assert.deepEqual(direct, { skipped: "keine-alarme" });
});

test("Ausdrücklich abgeschaltet: kein Aufruf (gespeicherte Einstellung gewinnt gegen die Vorgabe)", async () => {
  got.length = 0;
  const cur = ALERTS.readSettings(db);
  await call("PUT", "/api/settings/alerts", { body: { ...cur, resolveSourceOnClose: false } });
  try {
    const t = (await alert({ source: "doku-rmm", externalId: "check:2:device:9", customerCentralId: "cent-w0", severity: "error", title: "Dienst gestoppt" })).data.ticket.id;
    assert.equal((await call("PATCH", `/api/tickets/${t}`, { body: { status: "geschlossen" } })).status, 200);
    await settle();
    assert.equal(got.length, 0);
  } finally {
    await call("PUT", "/api/settings/alerts", { body: { ...cur, resolveSourceOnClose: true } });
  }
});
