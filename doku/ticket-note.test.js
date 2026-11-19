// Paket rmm-im-ticket (D4), Rückkanal doku → Ticket: lib/ticket-note.js. Trägt die Oberfläche beim
// Handeln den Kopf X-Via-Ticket (Übergabe aus der Ticketakte), meldet doku nach der ERFOLGREICHEN
// Handlung (Neustart angefragt, Skript gestartet, Fernzugriff geöffnet) eine Notiz an tickets
// (POST /api/internal/tickets/:id/rmm-note). Geprüft ohne Datenbank und ohne Netz: welche Routen
// zählen, dass nur 2xx meldet, die Angaben der Meldung (Gerät, Kunde, Nutzer, Skriptname, Modus),
// dass ein Ausfall von tickets die Handlung nie berührt und dass der Kopf streng geprüft wird.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const N = require("./lib/ticket-note");

const C = "11111111-2222-3333-4444-555555555555";
const AGENT = { id: 5, hostname: "FW-01", general_device_id: 12, central_id: C };

function fakePool({ agent = AGENT, script = { name: "Bereinigung Temp-Dateien" } } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM rmm_agents a/.test(sql)) return { rows: agent ? [agent] : [] };
      if (/FROM rmm_script_versions/.test(sql)) return { rows: script ? [script] : [] };
      throw new Error(`Kein Fixture: ${sql}`);
    },
  };
}
function req({ method = "POST", path = "/api/agents/5/reboot-request", header = "17", body = {} } = {}) {
  const h = header === null ? {} : { "x-via-ticket": header };
  return { method, path, body, headers: h, header: (n) => h[n.toLowerCase()], get: (n) => h[n.toLowerCase()] };
}
function res(statusCode = 200) {
  const r = new EventEmitter();
  r.statusCode = statusCode;
  return r;
}
async function run(request, response, { pool = fakePool(), notifyResult } = {}) {
  const sent = [];
  const logs = [];
  const mw = N.viaTicketMiddleware({
    getPool: () => pool,
    currentUser: () => "a.schmidt",
    notify: async (note) => { sent.push(note); if (notifyResult instanceof Error) throw notifyResult; return notifyResult || { ok: true }; },
    log: (m) => logs.push(m),
  });
  let nexted = false;
  mw(request, response, () => { nexted = true; });
  response.emit("finish");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  return { sent, logs, nexted, pool };
}

test("Kopf X-Via-Ticket: nur eine positive ganze Zahl bis neun Stellen, sonst keine Meldung", () => {
  const id = (h) => N.ticketIdOf(req({ header: h }));
  assert.equal(id("17"), 17);
  assert.equal(id("123456789"), 123456789);
  for (const bad of ["0", "-1", "abc", "17 ", " 17", "1e3", "17.5", "1234567890", "", "17,18", "0x11", "١٧"]) assert.equal(id(bad), 0, JSON.stringify(bad));
  assert.equal(N.ticketIdOf(req({ header: null })), 0);
});

test("Routen: nur die vier Handlungen zählen, nur POST, nur genau diese Pfade", () => {
  const kind = (r) => (N.match(r) || {}).kind || null;
  assert.equal(kind(req({ path: "/api/agents/5/reboot-request" })), "reboot-request");
  assert.equal(kind(req({ path: "/api/agents/5/commands", body: { type: "REBOOT" } })), "reboot-command");
  assert.equal(kind(req({ path: "/api/agents/5/scripts/run" })), "script");
  assert.equal(kind(req({ path: "/api/agents/5/remote/session" })), "remote");
  assert.equal(N.match(req({ path: "/api/agents/5/remote/session" })).agentId, 5);
  // Andere Befehle, Methoden, Pfade: nichts
  assert.equal(kind(req({ path: "/api/agents/5/commands", body: { type: "SHUTDOWN" } })), null, "Herunterfahren gehört nicht dazu");
  assert.equal(kind(req({ path: "/api/agents/5/commands", body: { type: "RUN_POWERSHELL" } })), null);
  assert.equal(kind(req({ path: "/api/agents/5/commands", body: null })), null);
  assert.equal(kind(req({ method: "GET", path: "/api/agents/5/reboot-request" })), null);
  assert.equal(kind(req({ method: "DELETE", path: "/api/reboot-requests/5" })), null);
  assert.equal(kind(req({ path: "/api/agents/5/scripts/run/extra" })), null);
  assert.equal(kind(req({ path: "/api/agents/x/scripts/run" })), null);
  assert.equal(kind(req({ path: "/api/agents/5/remote/install" })), null);
  assert.equal(kind(req({ path: "/api/agents/0/scripts/run" })), null);
});

test("Ohne Kopf, ohne passende Route oder bei Fehlern wird nichts gemeldet — die Anfrage läuft immer weiter", async () => {
  const none = await run(req({ header: null }), res(200));
  assert.equal(none.nexted, true);
  assert.equal(none.sent.length, 0);
  assert.equal((await run(req({ path: "/api/customers" }), res(200))).sent.length, 0);
  for (const status of [400, 403, 404, 409, 500, 302]) {
    const r = await run(req(), res(status));
    assert.equal(r.sent.length, 0, String(status));
    assert.equal(r.nexted, true);
  }
});

test("Neustart-Rückfrage: Meldung mit Gerät, Kunde und Nutzer; 202 (Bedenkzeit) heißt held", async () => {
  const done = await run(req(), res(200));
  assert.deepEqual(done.sent, [{ ticketId: 17, payload: { kind: "reboot", outcome: "done", deviceKey: "g12", customer: C, actor: "a.schmidt" } }]);
  const held = await run(req(), res(202));
  assert.equal(held.sent[0].payload.outcome, "held");
  const now = await run(req({ path: "/api/agents/5/commands", body: { type: "REBOOT", params: {} } }), res(200));
  assert.equal(now.sent[0].payload.kind, "reboot");
  assert.equal(now.sent[0].payload.outcome, "done");
});

test("Skript: Name der Skriptversion kommt dazu (gekürzt, ohne Steuerzeichen), nie Parameter oder Ausgabe", async () => {
  const pool = fakePool();
  const r = await run(req({ path: "/api/agents/5/scripts/run", body: { versionId: 9, args: { passwort: "geheim" } } }), res(200), { pool });
  assert.equal(r.sent[0].payload.kind, "script");
  assert.equal(r.sent[0].payload.detail, "Bereinigung Temp-Dateien");
  assert.doesNotMatch(JSON.stringify(r.sent), /geheim/);
  assert.deepEqual(pool.calls.find((c) => /rmm_script_versions/.test(c.sql)).params, [9]);
  const long = await run(req({ path: "/api/agents/5/scripts/run", body: { versionId: 9 } }), res(200), { pool: fakePool({ script: { name: `A${"x".repeat(200)}\nB` } }) });
  assert.equal(long.sent[0].payload.detail.length, 120);
  assert.doesNotMatch(long.sent[0].payload.detail, /\n/);
  const none = await run(req({ path: "/api/agents/5/scripts/run", body: { versionId: 9 } }), res(200), { pool: fakePool({ script: null }) });
  assert.equal(none.sent[0].payload.detail, undefined, "kein Name gefunden: Meldung ohne Namen statt gar keiner");
  assert.equal((await run(req({ path: "/api/agents/5/scripts/run", body: {} }), res(200))).sent[0].payload.detail, undefined);
});

test("Fernzugriff: der Modus als Wort (Desktop, Terminal, Dateien), Unbekanntes wie in doku als Desktop", async () => {
  const mode = async (m) => (await run(req({ path: "/api/agents/5/remote/session", body: m === undefined ? {} : { mode: m } }), res(200))).sent[0].payload;
  assert.equal((await mode("desktop")).detail, "Desktop");
  assert.equal((await mode("terminal")).detail, "Terminal");
  assert.equal((await mode("files")).detail, "Dateien");
  assert.equal((await mode("rm -rf")).detail, "Desktop", "ein unbekannter Modus fällt in doku auf den Desktop zurück (remote-routes.js)");
  assert.equal((await mode(undefined)).detail, "Desktop", "ohne Angabe gilt der Vorgabemodus von doku");
  assert.equal((await mode("desktop")).kind, "remote");
});

test("Agent ohne Doku-Gerät oder unbekannt: keine Meldung (es gäbe kein Gerät, an das sie gebunden werden könnte)", async () => {
  assert.equal((await run(req(), res(200), { pool: fakePool({ agent: { ...AGENT, general_device_id: null } }) })).sent.length, 0);
  assert.equal((await run(req(), res(200), { pool: fakePool({ agent: null }) })).sent.length, 0);
  assert.equal((await run(req(), res(200), { pool: fakePool({ agent: { ...AGENT, central_id: null } }) })).sent.length, 0, "Kunde ohne zentrale Kennung");
});

test("Ein Ausfall von tickets (Fehler oder Ablehnung) wird nur protokolliert — die Handlung bleibt gültig", async () => {
  const boom = await run(req(), res(200), { notifyResult: new Error("tickets weg") });
  assert.equal(boom.nexted, true);
  assert.equal(boom.logs.length, 1);
  assert.match(boom.logs[0], /tickets weg/);
  const refused = await run(req(), res(200), { notifyResult: { ok: false, status: 409 } });
  assert.match(refused.logs[0], /409/);
  const dbDown = await run(req(), res(200), { pool: { query: async () => { throw new Error("db weg"); } } });
  assert.equal(dbDown.sent.length, 0);
  assert.match(dbDown.logs[0], /db weg/);
});

// --- notifyTicket ------------------------------------------------------------------------------------
test("notifyTicket: POST an tickets mit JSON, Dienst-Absender doku und dem alten Geheimnis im Übergang", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url: String(url), opts }); return { ok: true, status: 200 }; };
  const r = await N.notifyTicket({ ticketId: 17, payload: { kind: "reboot", outcome: "done", deviceKey: "g12", customer: C, actor: "a.schmidt" } },
    { ticketsUrl: "http://tickets.test:3000/", secret: "alt", fetchImpl });
  assert.deepEqual(r, { ok: true, status: 200 });
  assert.equal(calls[0].url, "http://tickets.test:3000/api/internal/tickets/17/rmm-note");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.headers["content-type"], "application/json");
  assert.equal(calls[0].opts.headers["X-Stack-Caller"], undefined);
  assert.match(String(calls[0].opts.headers["X-Service-Token"] || calls[0].opts.headers["x-service-token"] || ""), /^v1\./);
  assert.deepEqual(JSON.parse(calls[0].opts.body), { kind: "reboot", outcome: "done", deviceKey: "g12", customer: C, actor: "a.schmidt" });
  assert.equal(calls[0].opts.redirect, "manual");
});

test("notifyTicket: Fehlerstatus wird zurückgemeldet, Netzfehler und Zeitüberschreitung werfen nie", async () => {
  const bad = await N.notifyTicket({ ticketId: 17, payload: {} }, { ticketsUrl: "http://t", fetchImpl: async () => ({ ok: false, status: 409 }) });
  assert.deepEqual(bad, { ok: false, status: 409 });
  const down = await N.notifyTicket({ ticketId: 17, payload: {} }, { ticketsUrl: "http://t", fetchImpl: async () => { throw Object.assign(new Error("ECONNREFUSED"), { status: 502 }); } });
  assert.equal(down.ok, false);
  assert.match(down.error, /ECONNREFUSED/);
  const slow = await N.notifyTicket({ ticketId: 17, payload: {} }, { ticketsUrl: "http://t", timeoutMs: 20, fetchImpl: (_u, o) => new Promise((_r, rej) => o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
  assert.equal(slow.ok, false);
});
