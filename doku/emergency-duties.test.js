// Meldepflichten im Vorfall-Modus (emergency-tiefe E4): Client zu emergency (lib/emergency-duties.js)
// und die doku-Routen /api/rmm/incidents/:id/duties* — ohne Datenbank (Attrappen-Pool) und ohne
// emergency (Attrappen-fetch bzw. eingesetzter Client).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { createDutiesClient, EmergencyUnavailableError } = require("./lib/emergency-duties");

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, opts) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method: opts.method, auth: opts.headers["X-Service-Token"], actor: decodeURIComponent(opts.headers["X-Doku-Actor"] || ""), body });
    const r = await handler({ url, method: opts.method, body });
    if (r === "down") throw new Error("ECONNREFUSED");
    return { status: r.status, json: async () => r.data };
  };
  return { impl, calls };
}
const INC = { id: 41, title: "Vorfall #41: PC-07 (Ransomware)", url: "https://doku.test/#/rmm/vorfaelle/41", openedAt: "2026-09-26T08:00:00Z" };

test("Client: ohne Dienst-Schlüssel oder ohne Kundenkennung nichts anfragen", async () => {
  const f = fakeFetch(() => ({ status: 200, data: {} }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => {
    const off = createDutiesClient({ baseUrl: "http://emergency:3000", fetchImpl: f.impl });
    assert.equal(off.enabled, false);
    assert.equal((await off.load("c1", INC)).available, false);
    assert.equal(await off.register("c1", INC), null);
  });
  const on = createDutiesClient({ baseUrl: "http://emergency:3000", fetchImpl: f.impl });
  assert.match((await on.load(null, INC)).reason, /Kundenstamm/);
  assert.equal(f.calls.length, 0);
});

test("Client: Anmelden schickt Öffnungszeit in ms und wirft nie", async () => {
  const f = fakeFetch(() => ({ status: 201, data: { incident: { id: 1 } } }));
  const c = createDutiesClient({ baseUrl: "http://emergency:3000/", secret: "s", fetchImpl: f.impl });
  assert.deepEqual(await c.register("c1", INC, "Anna"), { incident: { id: 1 } });
  assert.equal(f.calls[0].url, "http://emergency:3000/api/internal/customers/c1/incidents/doku/41");
  assert.match(String(f.calls[0].auth), /^v1./);
  assert.equal(f.calls[0].body.openedAt, Date.parse(INC.openedAt));
  assert.equal(f.calls[0].actor, "Anna", "Name im Kopf, nicht im Body");
  assert.equal(f.calls[0].body.actor, undefined);
  const down = createDutiesClient({ baseUrl: "http://emergency:3000", secret: "s", fetchImpl: fakeFetch(() => "down").impl });
  assert.equal(await down.register("c1", INC), null);
});

test("Client: unbekannter Vorfall wird nachgemeldet; unbekannter Kunde ist „nicht verfügbar“; Fehler klar", async () => {
  let registered = false;
  const f = fakeFetch(({ method }) => {
    if (method === "GET" && !registered) return { status: 404, data: { error: "Vorfall nicht gefunden", unknown: true } };
    if (method === "POST") { registered = true; return { status: 201, data: { clock: { rows: [] } } }; }
    return { status: 200, data: { clock: { rows: [] } } };
  });
  const c = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: f.impl });
  const r = await c.load("c1", INC, "Anna");
  assert.equal(r.available, true);
  assert.deepEqual(f.calls.map((x) => x.method), ["GET", "POST"]);

  const unknownCustomer = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => ({ status: 404, data: { error: "Kunde nicht gefunden" } })).impl });
  assert.equal((await unknownCustomer.load("c9", INC)).available, false);

  const invalid = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => ({ status: 400, data: { error: "Gemeldet an erforderlich" } })).impl });
  await assert.rejects(() => invalid.log("c1", 41, {}), (err) => err.status === 400 && /Gemeldet an/.test(err.message));
  const broken = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => ({ status: 500, data: null })).impl });
  await assert.rejects(() => broken.update("c1", 41, {}), EmergencyUnavailableError);
  const down = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => "down").impl });
  await assert.rejects(() => down.load("c1", INC), EmergencyUnavailableError);
});

// --- Feinschliff A (E11): Lebenszyklus --------------------------------------------------------

test("E11 Client: abgeschlossener, unbekannter Vorfall wird NICHT nachgemeldet („nicht erfasst“)", async () => {
  const f = fakeFetch(({ method }) => (method === "GET" ? { status: 404, data: { error: "Vorfall nicht gefunden", unknown: true } } : { status: 201, data: {} }));
  const c = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: f.impl });
  const r = await c.load("c1", { ...INC, open: false }, "Anna");
  assert.equal(r.available, false);
  assert.equal(r.notRecorded, true);
  assert.match(r.reason, /Nicht erfasst/);
  assert.deepEqual(f.calls.map((x) => x.method), ["GET"], "kein POST — Lesen schreibt nichts");
});

test("E11 Client: ohne rmm.incident (mayRegister false) wird auch ein offener Vorfall nicht angemeldet", async () => {
  const f = fakeFetch(({ method }) => (method === "GET" ? { status: 404, data: { unknown: true } } : { status: 201, data: {} }));
  const c = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: f.impl });
  const r = await c.load("c1", { ...INC, open: true }, "Leser", { mayRegister: false });
  assert.equal(r.available, false);
  assert.deepEqual(f.calls.map((x) => x.method), ["GET"]);
  // Bekannte Vorfälle liest auch ein reiner Leser weiter.
  const known = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => ({ status: 200, data: { clock: { rows: [] } } })).impl });
  assert.equal((await known.load("c1", { ...INC, open: false }, "Leser", { mayRegister: false })).available, true);
});

test("E11 Client: openDuties liefert nur offene/überfällige Fristen, ohne nachzumelden; close meldet den Abschluss", async () => {
  const f = fakeFetch(({ method, url }) => {
    if (method === "GET") {
      return { status: 200, data: { clock: { rows: [
        { key: "dsgvo33", label: "Art. 33", state: "ueberfaellig", deadlineText: "72 Stunden", check: true },
        { key: "nis2", label: "NIS2", state: "nicht_relevant", deadlineText: "24 Stunden" },
        { key: "vers", label: "Versicherung", state: "gemeldet", deadlineText: "48 Stunden" },
      ] } } };
    }
    if (method === "POST" && url.endsWith("/close")) return { status: 200, data: { incident: { closedAt: 1 } } };
    return { status: 500, data: null };
  });
  const c = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: f.impl });
  const open = await c.openDuties("c1", 41);
  assert.deepEqual(open, { checked: true, known: true, rows: [{ key: "dsgvo33", label: "Art. 33", state: "ueberfaellig", deadlineText: "72 Stunden", check: true }] });
  const closed = await c.close("c1", 41, { closedAt: "2026-09-26T10:00:00Z", continueDuties: true }, "Anna");
  assert.deepEqual(closed, { incident: { closedAt: 1 } });
  const call = f.calls.at(-1);
  assert.equal(call.url, "http://e/api/internal/customers/c1/incidents/doku/41/close");
  assert.deepEqual(call.body, { closedAt: Date.parse("2026-09-26T10:00:00Z"), continueDuties: true });
  // Nachzug: continueDuties weglassen → emergency entscheidet.
  await c.close("c1", 41, { closedAt: "2026-09-26T10:00:00Z" }, "system");
  assert.equal("continueDuties" in f.calls.at(-1).body, false);

  const unknown = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => ({ status: 404, data: { unknown: true } })).impl });
  assert.deepEqual(await unknown.openDuties("c1", 41), { checked: true, known: false, rows: [] });
  assert.deepEqual(await unknown.close("c1", 41, { closedAt: Date.now() }), { unknown: true });
  const down = createDutiesClient({ baseUrl: "http://e", secret: "s", fetchImpl: fakeFetch(() => "down").impl });
  assert.deepEqual(await down.openDuties("c1", 41), { checked: false });
  assert.equal(await down.close("c1", 41, { closedAt: Date.now() }), null, "wirft nie");
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => {
    const off = createDutiesClient({ baseUrl: "http://e", fetchImpl: f.impl });
    assert.deepEqual(await off.openDuties("c1", 41), { checked: false });
  });
});

// --- Routen mit Attrappen ----------------------------------------------------------------------
// Ohne node_modules (ci.sh: nacktes node:24-alpine) werden die Routen-Tests übersprungen; die
// Client-Tests oben laufen immer. express wird erst im Test geladen (Muster console-api.test.js).
const hasExpress = (() => { try { require.resolve("express"); return true; } catch { return false; } })();
let server;
let base;
const audit = [];
const events = [];
const clientCalls = [];
let clientMode = "ok";

const incidentRow = { id: 41, customer_id: 3, customer_name: "Alpha GmbH", central_id: "c1", general_device_id: 9, device_name: "PC-07", kind: "ransomware", status: "closed", isolation: "none", opened_at: new Date("2026-09-26T08:00:00Z") };
const openRow = { ...incidentRow, id: 42, status: "open", alert_id: null };
const closeUpdates = [];
const fakePool = {
  async query(sql, params) {
    if (/FROM rmm_incidents i JOIN customers c/.test(sql)) return { rows: params[0] === 41 ? [incidentRow] : params[0] === 42 ? [{ ...openRow }] : [] };
    if (/UPDATE rmm_incidents SET status = 'closed'/.test(sql)) { closeUpdates.push(params); return { rows: [], rowCount: 1 }; }
    if (/INSERT INTO rmm_incident_events/.test(sql)) { events.push({ kind: params[1], title: params[3], detail: params[4], actor: params[8] }); return { rows: [{ id: 1, at: new Date() }] }; }
    return { rows: [] };
  },
};
const view = (extra = {}) => ({ incident: { awareAt: Date.parse("2026-09-26T06:00:00Z"), personalData: "ja", significant: "unklar" }, labels: { personalData: { ja: "ja" }, significant: { unklar: "unklar" } }, clock: { rows: [{ key: "dsgvo33", label: "Meldung an die Datenschutz-Aufsichtsbehörde" }] }, ...extra });
let openDutiesMode = "none";
const fakeClient = {
  enabled: true,
  async register() { return null; },
  async load(centralId, ref, actor, opts) { clientCalls.push({ fn: "load", centralId, ref, actor, opts }); return { available: true, ...view() }; },
  async openDuties(centralId, id) {
    clientCalls.push({ fn: "openDuties", centralId, id });
    if (openDutiesMode === "down") return { checked: false };
    if (openDutiesMode === "open") return { checked: true, known: true, rows: [{ key: "dsgvo33", label: "Meldung an die Datenschutz-Aufsichtsbehörde", state: "offen", deadlineText: "72 Stunden", check: true }] };
    return { checked: true, known: true, rows: [] };
  },
  async close(centralId, id, body, actor) { clientCalls.push({ fn: "close", centralId, id, body, actor }); return { incident: {} }; },
  async update(centralId, id, body, actor) {
    clientCalls.push({ fn: "update", centralId, id, body, actor });
    if (clientMode === "down") throw new EmergencyUnavailableError();
    return { available: true, ...view() };
  },
  async log(centralId, id, body, actor) {
    clientCalls.push({ fn: "log", centralId, id, body, actor });
    if (clientMode === "invalid") { const e = new Error("Gemeldet an erforderlich"); e.status = 400; throw e; }
    return { available: true, ...view() };
  },
};

let started = null;
function start() {
  if (!started) started = startServer();
  return started;
}
async function startServer() {
  const express = require("express");
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  app.use(express.json());
  require("./incident-routes").register(app, {
    pool: fakePool,
    logAudit: async (_db, e) => { audit.push(e); },
    currentUser: () => "anna@example.com",
    requirePermission: (req, res, p) => { if (req.headers["x-deny"] === p) { res.status(403).json({ error: "Keine Berechtigung." }); return false; } return true; },
    hasPermission: (req, p) => req.headers["x-deny"] !== p,
    dutiesClient: fakeClient,
  });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
}
after(() => (server ? new Promise((r) => server.close(r)) : null));

const http = async (method, url, body, headers = {}) => {
  await start();
  const res = await fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};

test("GET …/duties: rmm.view genügt; Kundenkennung und Vorfall-Link gehen an emergency; may = rmm.incident", { skip: !hasExpress }, async () => {
  assert.equal((await http("GET", "/api/rmm/incidents/41/duties", undefined, { "x-deny": "rmm.view" })).status, 403);
  assert.equal((await http("GET", "/api/rmm/incidents/99/duties")).status, 404);
  const r = await http("GET", "/api/rmm/incidents/41/duties", undefined, { "x-deny": "rmm.incident" });
  assert.equal(r.status, 200);
  assert.equal(r.data.may, false);
  const call = clientCalls.find((c) => c.fn === "load");
  assert.equal(call.centralId, "c1");
  assert.deepEqual(call.opts, { mayRegister: false }, "E11: ohne rmm.incident kein Nachmelden");
  assert.equal(call.ref.open, false, "E11: abgeschlossener Vorfall");
  await http("GET", "/api/rmm/incidents/41/duties");
  assert.deepEqual(clientCalls.filter((c) => c.fn === "load").at(-1).opts, { mayRegister: true });
  assert.match(call.ref.url, /#\/rmm\/vorfaelle\/41$/);
  assert.match(call.ref.title, /PC-07/);
});

test("PUT …/duties: nur mit rmm.incident, auch nach Abschluss; Zeitleiste und Audit; emergency weg → 503", { skip: !hasExpress }, async () => {
  assert.equal((await http("PUT", "/api/rmm/incidents/41/duties", { personalData: "ja" }, { "x-deny": "rmm.incident" })).status, 403);
  const r = await http("PUT", "/api/rmm/incidents/41/duties", { personalData: "ja", awareAt: "2026-09-26T06:00:00Z", fremd: "x" });
  assert.equal(r.status, 200, "Vorfall ist abgeschlossen — Meldefristen laufen trotzdem weiter");
  const sent = clientCalls.filter((c) => c.fn === "update").pop();
  assert.deepEqual(Object.keys(sent.body).sort(), ["awareAt", "personalData"], "nur erlaubte Felder");
  assert.equal(sent.actor, "anna@example.com", "Name aus der doku-Anmeldung");
  assert.equal(events.at(-1).title, "Meldepflichten: Einschätzung");
  assert.match(events.at(-1).detail, /personenbezogene Daten: ja/);
  assert.equal(audit.at(-1).action, "incident-duties-assessed");
  clientMode = "down";
  assert.equal((await http("PUT", "/api/rmm/incidents/41/duties", { significant: "ja" })).status, 503);
  clientMode = "ok";
});

test("POST …/duties/notifications: Meldung protokolliert, Fehler von emergency als 400 weitergereicht", { skip: !hasExpress }, async () => {
  const ok = await http("POST", "/api/rmm/incidents/41/duties/notifications", { dutyKey: "dsgvo33", recipient: "LfDI BW", reference: "AZ-7", reportedAt: Date.now() });
  assert.equal(ok.status, 201);
  assert.equal(events.at(-1).title, "Meldung protokolliert");
  assert.equal(events.at(-1).detail, "Meldung an die Datenschutz-Aufsichtsbehörde an LfDI BW (Az. AZ-7)");
  assert.equal(audit.at(-1).action, "incident-duty-logged");
  clientMode = "invalid";
  const bad = await http("POST", "/api/rmm/incidents/41/duties/notifications", { dutyKey: "dsgvo33" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Gemeldet an/);
  clientMode = "ok";
});

test("E11 Abschluss: offene Meldefristen → 409 mit Liste; mit Bestätigung abgeschlossen, emergency erfährt „laufen weiter“", { skip: !hasExpress }, async () => {
  openDutiesMode = "open";
  const first = await http("POST", "/api/rmm/incidents/42/close", { note: "Fehlalarm" });
  assert.equal(first.status, 409);
  assert.equal(first.data.code, "open-duties");
  assert.equal(first.data.openDuties[0].key, "dsgvo33");
  assert.equal(closeUpdates.length, 0, "nicht abgeschlossen");
  assert.equal(clientCalls.filter((c) => c.fn === "close").length, 0);
  const ok = await http("POST", "/api/rmm/incidents/42/close", { note: "Fehlalarm", dutiesConfirmed: true });
  assert.equal(ok.status, 200);
  assert.equal(closeUpdates.length, 1);
  const sent = clientCalls.filter((c) => c.fn === "close").at(-1);
  assert.equal(sent.id, 42);
  assert.equal(sent.body.continueDuties, true);
  assert.ok(events.some((e) => e.title === "Meldefristen laufen weiter" && /Datenschutz-Aufsichtsbehörde/.test(e.detail)));
  assert.match(audit.at(-1).detail, /Meldefristen laufen weiter/);
  openDutiesMode = "none";
});

test("E11 Abschluss: ohne offene Fristen direkt; emergency nicht erreichbar blockiert nicht, meldet aber „ungeprüft“", { skip: !hasExpress }, async () => {
  openDutiesMode = "none";
  const ok = await http("POST", "/api/rmm/incidents/42/close", { note: "erledigt" });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.dutiesUnchecked, false);
  assert.equal(clientCalls.filter((c) => c.fn === "close").at(-1).body.continueDuties, false);
  openDutiesMode = "down";
  const before = clientCalls.filter((c) => c.fn === "close").length;
  const down = await http("POST", "/api/rmm/incidents/42/close", { note: "erledigt" });
  assert.equal(down.status, 200);
  assert.equal(down.data.dutiesUnchecked, true);
  assert.equal(clientCalls.filter((c) => c.fn === "close").length, before, "ohne Prüfung kein Abschluss an emergency (Nachzug beim Start)");
  openDutiesMode = "none";
});
