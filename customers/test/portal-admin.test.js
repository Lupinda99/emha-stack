// Kundenportal Schritt 4 -- Verwaltung: "Einladung senden", "Sitzungen beenden",
// Portal-Aktivität/CSV, DSGVO-Purge beim Löschen eines Kontakts. customers ruft dafür enge
// Endpunkte im Portal (Auth: Dienst-Token von customers, Review 2026-09-24 Befund 6) und in settings
// (Auth: Dienst-Token von customers, ebenfalls Befund 6) auf -- diese Tests laufen gegen winzige echte
// HTTP-Doubles dafür, kein separater Mock-Pfad.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: [] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-portal-admin-");
require("@emha/stack-core/service-auth-testkit").install("customers");

const state = { inviteLinks: [], revokes: [], purges: [], activity: { lastLoginAt: 1700000000000, events: [{ ts: 1700000000000, kind: "login", label: "Anmeldung" }] }, invitesSent: [], addressMails: [] };

function readJson(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); } });
  });
}

async function startFakePortal() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const invite = url.pathname.match(/^\/api\/internal\/contacts\/(.+)\/invite-link$/);
    if (req.method === "POST" && invite) {
      state.inviteLinks.push(decodeURIComponent(invite[1]));
      res.end(JSON.stringify({ link: "https://portal.example.test/anmelden#t=" + "a".repeat(43) }));
      return;
    }
    const revoke = url.pathname.match(/^\/api\/internal\/contacts\/(.+)\/revoke$/);
    if (req.method === "POST" && revoke) {
      state.revokes.push(decodeURIComponent(revoke[1]));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const activity = url.pathname.match(/^\/api\/internal\/contacts\/(.+)\/activity$/);
    if (req.method === "GET" && activity) {
      res.end(JSON.stringify(state.activity));
      return;
    }
    const purge = url.pathname.match(/^\/api\/internal\/contacts\/(.+)\/purge$/);
    if (req.method === "POST" && purge) {
      state.purges.push(decodeURIComponent(purge[1]));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

async function startFakeSettings() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    // Rechte-Auskunft: mit Dienst-Schlüssel fragt customers settings — Standardrechte wie früher
    // ohne Rechte-Auskunft (customers.portal ist kein Standardrecht → Nicht-Admins 403).
    if (req.method === "GET" && url.pathname === "/api/internal/permissions") {
      res.end(JSON.stringify({ source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/internal/portal/address-changed-mail") {
      state.addressMails.push(await readJson(req));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/internal/portal/invite-mail") {
      const body = await readJson(req);
      state.invitesSent.push(body);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

let portalSvc, settingsSvc, server, base;
const call = caller(() => base);

before(async () => {
  portalSvc = await startFakePortal();
  settingsSvc = await startFakeSettings();
  process.env.PORTAL_URL = `http://127.0.0.1:${portalSvc.address().port}`;
  process.env.SETTINGS_URL = `http://127.0.0.1:${settingsSvc.address().port}`;
  const { createApp } = require("../server");
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => portalSvc.close(r));
  await new Promise((r) => settingsSvc.close(r));
});
beforeEach(() => {
  state.inviteLinks.length = 0;
  state.revokes.length = 0;
  state.purges.length = 0;
  state.invitesSent.length = 0;
  state.addressMails.length = 0;
});

let customer, contact;
test("Vorbereitung: Kunde mit Portal an, ein Ansprechpartner mit Zugang und E-Mail", async () => {
  const c = await call("POST", "/api/customers", { body: { name: "Ostermann Bau GmbH" }, headers: AUTH });
  customer = c.data.customer;
  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 1 }, headers: AUTH });
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Petra Ostermann", email: "petra@ostermann.example" }, headers: AUTH });
  contact = k.data.contact;
  await call("PUT", `/api/contacts/${contact.id}`, { body: { portalAccess: "all" }, headers: AUTH });
});

test("POST /api/contacts/:id/invite: nur Administratoren, verschickt über settings' invite-mail", async () => {
  const asUser = await call("POST", `/api/contacts/${contact.id}/invite`, { headers: USER });
  assert.equal(asUser.status, 403);
  const r = await call("POST", `/api/contacts/${contact.id}/invite`, { headers: AUTH });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(state.inviteLinks.length, 1, "Portal wurde nach einem frischen Link gefragt");
  assert.equal(state.invitesSent.length, 1);
  assert.equal(state.invitesSent[0].to, "petra@ostermann.example", "die Klartext-Adresse kommt von customers, nicht vom Portal");
});

test("POST /api/contacts/:id/invite: ohne Portalzugang oder ohne E-Mail -> 400, keine Mail", async () => {
  const noAccess = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Kolja Ostermann", email: "kolja@ostermann.example" }, headers: AUTH });
  const r1 = await call("POST", `/api/contacts/${noAccess.data.contact.id}/invite`, { headers: AUTH });
  assert.equal(r1.status, 400);

  const noEmail = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Ohne Mail" }, headers: AUTH });
  await call("PUT", `/api/contacts/${noEmail.data.contact.id}`, { body: { portalAccess: "own" }, headers: AUTH });
  const r2 = await call("POST", `/api/contacts/${noEmail.data.contact.id}/invite`, { headers: AUTH });
  assert.equal(r2.status, 400);
  assert.equal(state.invitesSent.length, 0);
});

test("POST /api/contacts/:id/invite: Portal beim Kunden aus -> 400", async () => {
  const c2 = await call("POST", "/api/customers", { body: { name: "Kunde ohne Portal" }, headers: AUTH });
  const k2 = await call("POST", `/api/customers/${c2.data.customer.id}/contacts`, { body: { name: "Jemand", email: "jemand@example.com" }, headers: AUTH });
  await call("PUT", `/api/contacts/${k2.data.contact.id}`, { body: { portalAccess: "all" }, headers: AUTH });
  const r = await call("POST", `/api/contacts/${k2.data.contact.id}/invite`, { headers: AUTH });
  assert.equal(r.status, 400);
});

test("POST /api/contacts/:id/revoke-sessions: nur Administratoren, ruft das Portal auf", async () => {
  const asUser = await call("POST", `/api/contacts/${contact.id}/revoke-sessions`, { headers: USER });
  assert.equal(asUser.status, 403);
  const r = await call("POST", `/api/contacts/${contact.id}/revoke-sessions`, { headers: AUTH });
  assert.equal(r.status, 200);
  assert.deepEqual(state.revokes, [contact.id]);
});

test("GET /api/contacts/:id/activity und .csv liefern die Portal-Aktivität", async () => {
  const r = await call("GET", `/api/contacts/${contact.id}/activity`, { headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.data.lastLoginAt, state.activity.lastLoginAt);
  const csv = await call("GET", `/api/contacts/${contact.id}/activity.csv`, { headers: AUTH, raw: true });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") || "", /text\/csv/);
  assert.match(csv.headers.get("content-disposition") || "", /attachment/);
  const text = await csv.text();
  assert.ok(text.includes("Anmeldung"));
});

test("DELETE /api/contacts/:id: pseudonymisiert/räumt die Portal-Spuren des Kontakts auf (DSGVO)", async () => {
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Zu löschen", email: "weg@example.com" }, headers: AUTH });
  const id = k.data.contact.id;
  await call("DELETE", `/api/contacts/${id}`, { headers: AUTH });
  // deleteContact() löst das im Hintergrund aus (wirft nie, blockiert die Antwort nicht) -- kurz
  // auf das beobachtbare Ergebnis warten statt auf einen internen Promise.
  const start = Date.now();
  while (!state.purges.includes(id) && Date.now() - start < 2000) await new Promise((r) => setTimeout(r, 10));
  assert.ok(state.purges.includes(id), "das Portal wurde zum Aufräumen des gelöschten Kontakts aufgerufen");
});

// Review 2026-09-24, Befund 9: vorher ging ein fehlgeschlagener Purge-Versuch (Portal gerade nicht
// erreichbar) spurlos verloren -- nur ein console.warn, kein erneuter Versuch. Jetzt landet er in
// `pending_portal_purges` und wird vom täglichen Aufräumlauf erneut versucht (lib/trash.js
// schedulePurge -> lib/portal-purge-queue.js).
test("DELETE /api/contacts/:id: ist das Portal gerade unerreichbar, landet der Kontakt in pending_portal_purges statt verloren zu gehen", async () => {
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Portal war weg", email: "portal-weg@example.com" }, headers: AUTH });
  const id = k.data.contact.id;
  await portalSvc.close(); // das Portal ist ab jetzt nicht erreichbar
  await call("DELETE", `/api/contacts/${id}`, { headers: AUTH });
  const { getDb } = require("../lib/db");
  const db = getDb();
  const start = Date.now();
  let queued = null;
  while (!queued && Date.now() - start < 2000) {
    queued = db.prepare("SELECT * FROM pending_portal_purges WHERE contact_central_id = ?").get(id);
    if (!queued) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(queued, "ein fehlgeschlagener Purge-Versuch muss für den nächsten Lauf vorgemerkt werden");
  // Für saubere Aufräumung in after() wieder ein erreichbares Portal (neuer Port -> URL nachziehen).
  portalSvc = await startFakePortal();
  process.env.PORTAL_URL = `http://127.0.0.1:${portalSvc.address().port}`;
});

// --- Tiefe-Audit A4 (customers, Befunde 1-5): Portal-Rechte an interner API, Adresse, Merge ------
const INTERNAL = require("@emha/stack-core/service-auth-testkit").headers("doku", "customers", { "X-Actor": "doku" }); // Dienst-Token (vf-w3b-auth)
async function waitFor(fn, ms = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return fn();
}

test("interne API: Portal einschalten/ausschalten wird abgelehnt, unveränderter Wert bleibt erlaubt", async () => {
  const off = await call("PUT", `/api/internal/customers/${customer.id}`, { body: { portalEnabled: false }, headers: INTERNAL });
  assert.equal(off.status, 400);
  assert.match(off.data.error, /Kundenakte/);
  const same = await call("PUT", `/api/internal/customers/${customer.id}`, { body: { portalEnabled: true, city: "Ulm" }, headers: INTERNAL });
  assert.equal(same.status, 200, "Rundreise eines gelesenen Datensatzes mit unverändertem Wert");
  const created = await call("POST", "/api/internal/customers", { body: { name: "Fremdfirma Portal AG", portalEnabled: true }, headers: INTERNAL });
  assert.equal(created.status, 400, "eine App legt keinen Kunden mit eingeschaltetem Portal an");
});

test("interne API: Ansprechpartner schreiben gibt es nicht (kein Dienst, keine Route) — Portalzugang und Adresse bleiben unberührt", async () => {
  // Früher ließ das gemeinsame Geheimnis diese Pfade zu; seit vf-w4-rest gibt es sie nicht mehr
  // (kein Aufrufer). Jeder Dienst bekommt 403, das alte Geheimnis allein 401.
  const up = await call("PUT", `/api/internal/contacts/${contact.id}`, { body: { portalAccess: "own" }, headers: INTERNAL });
  assert.equal(up.status, 403);
  // Seit dem Kunden-Starter gibt es die Sammel-Anlage für doku — nur mit {contacts:[…]} und immer
  // ohne Portalzugang (starter-internal.test.js). Ein Einzel-Rumpf wie früher wird abgelehnt.
  const add = await call("POST", `/api/internal/customers/${customer.id}/contacts`, { body: { name: "Mallory", email: "mallory@evil.example", portalAccess: "all" }, headers: INTERNAL });
  assert.equal(add.status, 400);
  const mail = await call("PUT", `/api/internal/contacts/${contact.id}`, { body: { email: "mallory@evil.example" }, headers: INTERNAL });
  assert.equal(mail.status, 403);
  const legacy = await call("PUT", `/api/internal/contacts/${contact.id}`, { body: { email: "mallory@evil.example" }, headers: { "X-Internal-Auth": "test" }, legacy: true });
  assert.equal(legacy.status, 401, "altes Geheimnis allein öffnet nichts");
  const check = await call("GET", `/api/internal/customers/${customer.id}/contacts`, { headers: INTERNAL });
  const c = check.data.contacts.find((x) => x.id === contact.id);
  assert.equal(c.email, "petra@ostermann.example");
  assert.equal(c.portalAccess, "all");
  assert.ok(!check.data.contacts.some((x) => x.email === "mallory@evil.example"));
});

test("Kundenakte: Adresse eines Portal-Kontakts ändert nur customers.portal; danach Sitzungen beendet und alte Adresse benachrichtigt", async () => {
  const asUser = await call("PUT", `/api/contacts/${contact.id}`, { body: { email: "neu@ostermann.example" }, headers: USER });
  assert.equal(asUser.status, 403);
  const phoneAsUser = await call("PUT", `/api/contacts/${contact.id}`, { body: { phone: "0731 2" }, headers: USER });
  assert.equal(phoneAsUser.status, 200, "übrige Felder pflegt weiter jeder mit customers.kontakte");
  const sameCase = await call("PUT", `/api/contacts/${contact.id}`, { body: { email: "Petra@Ostermann.example" }, headers: USER });
  assert.equal(sameCase.status, 200, "nur Groß-/Kleinschreibung ist keine Änderung des Zugangs");
  assert.equal(state.revokes.length, 0);

  const r = await call("PUT", `/api/contacts/${contact.id}`, { body: { email: "neu@ostermann.example" }, headers: AUTH });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(await waitFor(() => state.revokes.length === 1 && state.addressMails.length === 1));
  assert.equal(state.revokes[0], contact.id);
  assert.equal(state.addressMails[0].to.toLowerCase(), "petra@ostermann.example", "die BISHERIGE Adresse bekommt den Hinweis");
  assert.deepEqual(Object.keys(state.addressMails[0]), ["to"]);
  const log = await call("GET", `/api/changes?customerId=${customer.id}`, { headers: AUTH });
  const entries = (log.data.changes || []).map((e) => e.summary).join("\n");
  assert.match(entries, /E-Mail-Adresse eines Portal-Kontakts geändert/);
});

test("Protokoll nennt Portalzugang-Änderungen ausdrücklich", async () => {
  await call("PUT", `/api/contacts/${contact.id}`, { body: { portalAccess: "own" }, headers: AUTH });
  const log = await call("GET", `/api/changes?customerId=${customer.id}`, { headers: AUTH });
  const entries = (log.data.changes || []).map((e) => e.summary).join("\n");
  assert.match(entries, /Portalzugang Alle Tickets → Eigene Tickets/);
});

test("Zusammenführen: Kontakte der Quelle verlieren den Portalzugang, die Vorschau nennt sie", async () => {
  const src = await call("POST", "/api/customers", { body: { name: "Ostermann Bau Alt" }, headers: AUTH });
  const k = await call("POST", `/api/customers/${src.data.customer.id}/contacts`, { body: { name: "Rita Alt", email: "rita@alt.example" }, headers: AUTH });
  await call("PUT", `/api/contacts/${k.data.contact.id}`, { body: { portalAccess: "all" }, headers: AUTH });
  const preview = await call("POST", `/api/customers/${src.data.customer.id}/merge-preview`, { body: { targetId: customer.id }, headers: AUTH });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.deepEqual(preview.data.preview.portalAccessRevoked, ["Rita Alt"]);
  const merged = await call("POST", `/api/customers/${src.data.customer.id}/merge`, { body: { targetId: customer.id }, headers: AUTH });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  const contacts = await call("GET", `/api/customers/${customer.id}/contacts`, { headers: AUTH });
  const rita = contacts.data.contacts.find((x) => x.id === k.data.contact.id);
  assert.equal(rita.portalAccess, "none");
});
