// Feinschliff A (Tiefe-Audit T1): E11 Vorfall-Lebenszyklus (Abschluss aus doku, „Heute“),
// E12 Kundenzusammenführung ohne Dubletten, E13 Einwilligungs-Abgleich der Mitarbeiterkontakte.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-feinschliff-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("emergency");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";

// profile-/Kundenstamm-Attrappe: wer hat der Übernahme zugestimmt?
let consenting = [];
let profileDown = false;
const stub = http.createServer((req, res) => {
  const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(404, {});
  if (req.url.startsWith("/api/internal/customers")) return send(200, { version: 0, customers: [], contacts: [] });
  if (req.url === "/api/internal/staff-contacts") {
    if (profileDown) return send(500, { error: "kaputt" });
    return send(200, { contacts: consenting });
  }
  send(404, {});
});

let app;
let server;
let base;
let db;
let idA;
const CENTRAL_A = "aaaaaaaa-1111-0000-0000-000000000001";
const STAFF = { "X-Internal-Auth": "test", "X-Authentik-Username": "tester", "X-Authentik-Name": "Tina Tester", "X-Authentik-Groups": "admins|tool-emergency" };
const CONSOLE = require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency"); // Dienst-Token (vf-w3b-auth)
const DOKU = require("@emha/stack-core/service-auth-testkit").headers("doku", "emergency", { "X-Doku-Actor": encodeURIComponent("Max Technik") }); // Dienst-Token (vf-w3b-auth)

async function call(method, urlPath, { body, headers = STAFF } = {}) {
  const res = await fetch(base + urlPath, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data };
}

before(async () => {
  stub.listen(0, "127.0.0.1");
  await new Promise((r) => stub.once("listening", r));
  const url = `http://127.0.0.1:${stub.address().port}`;
  process.env.CUSTOMERS_URL = url;
  process.env.PROFILE_URL = url;
  const { createApp } = require("../server");
  db = require("../lib/db").getDb();
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  idA = Number(db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)").run("Alpha GmbH", CENTRAL_A, "K-1", Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(idA);
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
  stub.close();
});

test("Migrationen 9 und 10: Spalten vorhanden", () => {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const c of ["closed_at", "closed_by", "duties_continue"]) assert.ok(cols("incidents").includes(c), c);
  for (const c of ["source_username", "consent_revoked_at", "consent_reviewed_at"]) assert.ok(cols("contacts").includes(c), c);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'revoked_numbers'").get().n, 0);
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  assert.ok(versions.includes(9) && versions.includes(10));
});

// --- E11 ---------------------------------------------------------------------------------------

const fristen = async () => (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items.filter((i) => i.kind === "frist");

test("E11: Abschluss aus doku — ohne „Fristen laufen weiter“ verschwindet der Vorfall aus Heute", async () => {
  const p = `/api/internal/customers/${CENTRAL_A}/incidents/doku/501`;
  assert.equal((await call("POST", p, { headers: DOKU, body: { title: "Vorfall #501", openedAt: Date.now() - 80 * 3600e3 } })).status, 201);
  assert.ok((await fristen()).some((i) => i.id.startsWith("emergency:meldefrist-")), "offene Frist erscheint");
  assert.equal((await call("POST", `${p}/close`, { headers: DOKU, body: {} })).status, 400, "closedAt fehlt");
  assert.equal((await call("POST", `${p}/close`, { headers: DOKU, body: { closedAt: Date.now(), continueDuties: "ja" } })).status, 400);
  assert.equal((await call("POST", `${p}/close`, { headers: CONSOLE, body: { closedAt: Date.now() } })).status, 404, "nur mit dem doku-Geheimnis");
  const r = await call("POST", `${p}/close`, { headers: DOKU, body: { closedAt: Date.now(), continueDuties: false } });
  assert.equal(r.status, 200);
  assert.ok(r.data.incident.closedAt);
  assert.equal(r.data.incident.continueDuties, false);
  assert.match(r.data.incident.closedBy, /über Dokumentation: Max Technik/);
  assert.equal((await fristen()).length, 0, "abgeschlossen → nicht mehr in Heute");
  // Idempotent: ein zweiter Abschluss ändert nichts.
  const again = await call("POST", `${p}/close`, { headers: DOKU, body: { closedAt: Date.now(), continueDuties: true } });
  assert.equal(again.data.alreadyClosed, true);
  assert.equal(again.data.incident.continueDuties, false);
  // Unbekannter Vorfall wird durch close nie angelegt.
  assert.equal((await call("POST", `/api/internal/customers/${CENTRAL_A}/incidents/doku/999/close`, { headers: DOKU, body: { closedAt: Date.now() } })).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE source_ref = '999'").get().n, 0);
  // Liste der eigenen Oberfläche zeigt den Abschluss.
  const list = (await call("GET", `/api/customers/${idA}/incidents`)).data.incidents;
  assert.ok(list.find((i) => i.title === "Vorfall #501").closedAt);
});

test("E11: „Fristen laufen weiter“ hält offene Fristen in Heute; Nachzug entscheidet nach Anmeldezeitpunkt", async () => {
  const p = `/api/internal/customers/${CENTRAL_A}/incidents/doku/502`;
  await call("POST", p, { headers: DOKU, body: { title: "Vorfall #502", openedAt: Date.now() - 80 * 3600e3 } });
  await call("POST", `${p}/close`, { headers: DOKU, body: { closedAt: Date.now(), continueDuties: true } });
  assert.ok((await fristen()).some((i) => i.id.startsWith(`emergency:meldefrist-`) && i.object.label === "Vorfall #502"));

  // Altfall: in doku längst abgeschlossen, hier erst später (Lesezugriff) angemeldet → Nachzug
  // ohne continueDuties blendet ihn aus.
  const old = `/api/internal/customers/${CENTRAL_A}/incidents/doku/503`;
  await call("POST", old, { headers: DOKU, body: { title: "Vorfall #503", openedAt: Date.now() - 400 * 24 * 3600e3 } });
  const r = await call("POST", `${old}/close`, { headers: DOKU, body: { closedAt: Date.now() - 300 * 24 * 3600e3 } });
  assert.equal(r.data.incident.continueDuties, false);
  assert.ok(!(await fristen()).some((i) => i.object.label === "Vorfall #503"));
  // Vor dem Abschluss angemeldet und ohne Entscheidung abgeschlossen (vor dem Deploy) → vorsichtig
  // „laufen weiter“.
  const known = `/api/internal/customers/${CENTRAL_A}/incidents/doku/504`;
  await call("POST", known, { headers: DOKU, body: { title: "Vorfall #504", openedAt: Date.now() - 80 * 3600e3 } });
  const k = await call("POST", `${known}/close`, { headers: DOKU, body: { closedAt: Date.now() + 1000 } });
  assert.equal(k.data.incident.continueDuties, true);
});

// --- E12 ---------------------------------------------------------------------------------------

test("E12: Zusammenführen — strengere Einstufung gewinnt, fehlende Stufen/Pflichten wandern mit, Protokoll", () => {
  const { sqliteAdapter } = require("@emha/stack-core/customers-sync");
  const { withMergeDedupe } = require("../lib/merge-dedupe");
  const refs = ["contacts", "handbook_meta", "notification_profile", "notification_duties", "alarm_chain", "alarm_levels"].map((t) => [t, "customer_id"]);
  const merged = [];
  const adapter = withMergeDedupe(db, sqliteAdapter(db, { table: "customers", refs }), { log: null, onMerged: (toId, summary, detail) => merged.push({ toId, summary, detail }) });
  const ins = db.prepare("INSERT INTO customers (name, number, active, created_at) VALUES (?, ?, 1, ?)");
  const from = Number(ins.run("Quelle", "K-Q", Date.now()).lastInsertRowid);
  const to = Number(ins.run("Ziel", "K-Z", Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO notification_profile (customer_id, nis2_class, kritis, insurer, insurance_deadline_hours) VALUES (?, 'wichtig', 0, '', 72)").run(from);
  db.prepare("INSERT INTO notification_profile (customer_id, nis2_class, kritis, insurer, insurance_deadline_hours) VALUES (?, 'besonders_wichtig', 1, 'Q-Versicherung', 24)").run(from);
  db.prepare("INSERT INTO notification_profile (customer_id, nis2_class, kritis, insurer, insurance_deadline_hours) VALUES (?, 'nicht_betroffen', 0, '', 48)").run(to);
  db.prepare("INSERT INTO handbook_meta (customer_id, storage_note) VALUES (?, 'Quelle')").run(from);
  db.prepare("INSERT INTO handbook_meta (customer_id, storage_note) VALUES (?, 'Ziel')").run(to);
  const contact = (cid, name) => Number(db.prepare("INSERT INTO contacts (customer_id, role, name, phone) VALUES (?, 'Bereitschaft', ?, '0711 1')").run(cid, name).lastInsertRowid);
  const cq = contact(from, "Q");
  const cz = contact(to, "Z");
  for (const [cid, level] of [[from, "notfall"], [from, "krise"], [to, "notfall"]]) db.prepare("INSERT INTO alarm_levels (customer_id, level, criteria) VALUES (?, ?, ?)").run(cid, level, cid === to ? "Ziel" : "Quelle");
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id, order_index) VALUES (?, 'notfall', ?, 0)").run(from, cq);
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id, order_index) VALUES (?, 'krise', ?, 0)").run(from, cq);
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id, order_index) VALUES (?, 'notfall', ?, 0)").run(to, cz);
  const duty = (cid, key, order) => db.prepare("INSERT INTO notification_duties (customer_id, key, label, order_index) VALUES (?, ?, ?, ?)").run(cid, key, `${key}-${cid === to ? "Ziel" : "Quelle"}`, order);
  duty(from, "dsgvo33", 0); duty(from, "eigen", 1); duty(to, "dsgvo33", 0); duty(to, "nis2", 1);

  adapter.remapRefs(from, to);

  const profiles = db.prepare("SELECT * FROM notification_profile WHERE customer_id = ?").all(to);
  assert.equal(profiles.length, 1, "genau eine Einstufung");
  assert.equal(profiles[0].nis2_class, "besonders_wichtig", "strengere NIS2-Klasse");
  assert.equal(profiles[0].kritis, 1);
  assert.equal(profiles[0].insurance_deadline_hours, 24, "kürzere Meldefrist");
  assert.equal(profiles[0].insurer, "Q-Versicherung", "leeres Feld aus der Quelle gefüllt");
  assert.equal(db.prepare("SELECT storage_note FROM handbook_meta WHERE customer_id = ?").get(to).storage_note, "Ziel");
  const levels = db.prepare("SELECT level, criteria FROM alarm_levels WHERE customer_id = ? ORDER BY level").all(to);
  assert.deepEqual(levels, [{ level: "krise", criteria: "Quelle" }, { level: "notfall", criteria: "Ziel" }]);
  const chain = db.prepare("SELECT level, contact_id, order_index FROM alarm_chain WHERE customer_id = ? ORDER BY level, order_index").all(to);
  assert.deepEqual(chain, [
    { level: "krise", contact_id: cq, order_index: 0 },
    { level: "notfall", contact_id: cz, order_index: 0 },
    { level: "notfall", contact_id: cq, order_index: 1 },
  ], "Kettenglieder der Quelle hinten angehängt, nichts verworfen");
  const duties = db.prepare("SELECT key, label FROM notification_duties WHERE customer_id = ? ORDER BY order_index").all(to);
  assert.deepEqual(duties.map((d) => d.key), ["dsgvo33", "nis2", "eigen"]);
  assert.equal(duties[0].label, "dsgvo33-Ziel");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].toId, to);
  assert.match(merged[0].summary, /strengere/);
  assert.deepEqual(merged[0].detail.before.nis2_class, "nicht_betroffen");
  assert.deepEqual(merged[0].detail.after.nis2_class, "besonders_wichtig");

  // Ohne Einstufung im Ziel: nur die jüngste der Quelle bleibt.
  const from2 = Number(ins.run("Quelle 2", "K-Q2", Date.now()).lastInsertRowid);
  const to2 = Number(ins.run("Ziel 2", "K-Z2", Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO notification_profile (customer_id, nis2_class) VALUES (?, 'wichtig'), (?, 'nicht_betroffen')").run(from2, from2);
  adapter.remapRefs(from2, to2);
  assert.deepEqual(db.prepare("SELECT nis2_class FROM notification_profile WHERE customer_id = ?").all(to2).map((p) => p.nis2_class), ["nicht_betroffen"]);
});

// --- E13 ---------------------------------------------------------------------------------------

test("E13: Widerruf markiert nur, schwärzt für Kunden, Heute mit „Nummer entfernen“/„erledigt“, erneute Zustimmung hebt auf", async () => {
  consenting = [{ username: "anna", name: "Anna Keller", telefon: "0731 111", mobil: "0171 222" }, { username: "bob", name: "Bob", telefon: "0731 333", mobil: "" }];
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Bereitschaft", name: "Anna Keller", phone: "0731 111", phone_alt: "0171 222", source_username: "anna" } })).status, 201);
  // Zentrale: gleiche Nummer wie Anna in einem anderen Kontakt — darf NICHT geschwärzt werden.
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Zentrale", name: "Zentrale", phone: "0731 111" } })).status, 201);
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "Bob", phone: "0731 333", source_username: "bob" } })).status, 201);
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "X", phone: "0731 9", source_username: "böse name" } })).status, 400);
  db.prepare("UPDATE handbook_meta SET portal_visible = 1 WHERE customer_id = ?").run(idA);
  assert.equal((await call("POST", `/api/customers/${idA}/releases`, { body: { approvedBy: "Frau Chefin" } })).status, 201);
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, marked: 0, unmarked: 0 });

  consenting = [{ username: "bob", name: "Bob", telefon: "0731 333", mobil: "" }];
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, marked: 1, unmarked: 0 });
  const anna = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND source_username = 'anna'").get(idA);
  assert.equal(anna.phone, "0731 111", "nichts überschrieben");
  assert.equal(anna.phone_alt, "0171 222");
  assert.ok(anna.consent_revoked_at);
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, marked: 0, unmarked: 0 }, "zweiter Lauf: nichts zu tun");

  const portalContext = require("@emha/stack-core/portal-context");
  const headers = require("@emha/stack-core/service-auth-testkit").headers("portal", "emergency", { "X-Portal-Context": portalContext.sign({ contactCentralId: "k1", customerCentralId: CENTRAL_A, scope: "all" }, "portal-context-secret") });
  let p = (await call("GET", "/api/internal/portal/notfall", { headers })).data;
  assert.equal(p.contacts.find((c) => c.name === "Anna Keller").phone, "", "aus der Freigabe geschwärzt");
  assert.equal(p.contacts.find((c) => c.name === "Anna Keller").phoneAlt, "");
  assert.equal(p.contacts.find((c) => c.name === "Zentrale").phone, "0731 111", "je Kontakt, nicht je Nummer");
  assert.equal(p.contacts.find((c) => c.name === "Bob").phone, "0731 333");
  assert.equal((await call("GET", `/api/customers/${idA}/handbook.pdf`)).status, 200);

  let items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.ok(items.some((i) => i.id === `emergency:consent-revoked-${anna.id}` && /Einwilligung widerrufen/.test(i.problem)));
  assert.equal((await call("POST", `/api/customers/${idA}/contacts/${anna.id}/consent/unbekannt`)).status, 404);
  const bob = db.prepare("SELECT id FROM contacts WHERE source_username = 'bob'").get();
  assert.equal((await call("POST", `/api/customers/${idA}/contacts/${bob.id}/consent/done`)).status, 409, "ohne Widerruf nichts zu tun");

  // „Nummer entfernen“ — alter Wert im Änderungsprotokoll, Punkt aus Heute.
  const rm = await call("POST", `/api/customers/${idA}/contacts/${anna.id}/consent/remove-number`);
  assert.equal(rm.status, 200);
  assert.equal(rm.data.contact.phone, "");
  const rev = db.prepare("SELECT summary, before_json FROM revisions WHERE customer_id = ? AND entity_id = ? ORDER BY id DESC LIMIT 1").get(idA, anna.id);
  assert.match(rev.summary, /entfernt/);
  assert.deepEqual(JSON.parse(rev.before_json), { phone: "0731 111", phone_alt: "0171 222" });
  items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.ok(!items.some((i) => i.id === `emergency:consent-revoked-${anna.id}`));

  // Erneute Zustimmung hebt die Markierung auf.
  consenting = [{ username: "anna", name: "Anna", telefon: "0731 111", mobil: "" }, { username: "bob", name: "Bob", telefon: "0731 333", mobil: "" }];
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, marked: 0, unmarked: 1 });
  const again = db.prepare("SELECT consent_revoked_at, consent_reviewed_at, source_username FROM contacts WHERE id = ?").get(anna.id);
  assert.deepEqual(again, { consent_revoked_at: null, consent_reviewed_at: null, source_username: "anna" });

  // „erledigt“ bei Bob nach Widerruf; Schwärzung bleibt.
  consenting = [{ username: "anna", name: "Anna", telefon: "0731 111", mobil: "" }];
  await app.runStaffConsentSync();
  assert.equal((await call("POST", `/api/customers/${idA}/contacts/${bob.id}/consent/done`)).status, 200);
  items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.ok(!items.some((i) => i.id === `emergency:consent-revoked-${bob.id}`));
  p = (await call("GET", "/api/internal/portal/notfall", { headers })).data;
  assert.equal(p.contacts.find((c) => c.name === "Bob").phone, "", "erledigt, aber weiter geschwärzt");
});

test("E13: Nummer eines übernommenen Kontakts von Hand geändert → Verknüpfung weg; andere Änderung behält sie", async () => {
  consenting = [{ username: "carla", name: "Carla", telefon: "0731 444", mobil: "" }];
  const id = (await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "Carla", phone: "0731 444", source_username: "carla" } })).data.id;
  await call("PUT", `/api/customers/${idA}/contacts/${id}`, { body: { role: "IT-Leitung", name: "Carla", phone: "0731 444" } });
  assert.equal(db.prepare("SELECT source_username FROM contacts WHERE id = ?").get(id).source_username, "carla");
  consenting = [];
  await app.runStaffConsentSync();
  assert.ok(db.prepare("SELECT consent_revoked_at FROM contacts WHERE id = ?").get(id).consent_revoked_at);
  await call("PUT", `/api/customers/${idA}/contacts/${id}`, { body: { role: "IT-Leitung", name: "Carla", phone: "0731 000" } });
  assert.deepEqual(db.prepare("SELECT source_username, consent_revoked_at FROM contacts WHERE id = ?").get(id), { source_username: "", consent_revoked_at: null });
  profileDown = true;
  assert.deepEqual(await app.runStaffConsentSync(), { checked: false, marked: 0, unmarked: 0 });
  profileDown = false;
});

test("E13: staff-consent — Plan und Schwärzen je Kontakt-id", () => {
  const sc = require("../lib/staff-consent");
  const plan = sc.planConsentChanges([
    { id: 1, source_username: "a" },
    { id: 2, source_username: "b", consent_revoked_at: 5 },
    { id: 3, source_username: "c", consent_revoked_at: 5 },
    { id: 4, source_username: "" },
  ], new Set(["b"]));
  assert.deepEqual(plan.mark.map((c) => c.id), [1]);
  assert.deepEqual(plan.unmark.map((c) => c.id), [2]);
  const data = { contacts: [{ id: 1, phone: "1", phone_alt: "2" }, { id: 9, phone: "1" }], alarm: [{ level: "notfall", chain: [{ contactId: 1, phone: "1" }, { contactId: 9, phone: "1" }] }] };
  const red = sc.redactContacts(data, new Set([1]));
  assert.equal(red.contacts[0].phone, "");
  assert.equal(red.contacts[1].phone, "1");
  assert.equal(red.alarm[0].chain[0].phone, "");
  assert.equal(red.alarm[0].chain[1].phone, "1");
  assert.equal(data.contacts[0].phone, "1", "Original unverändert");
  assert.equal(sc.redactContacts(data, new Set()), data);
  assert.deepEqual(sc.sourceUsernameOf({}), { value: undefined });
  assert.ok(sc.sourceUsernameOf({ source_username: "a b" }).error);
});

// Audit E5 (2026-12-02): Löschen oder Entmarkieren eines widerrufenen Kontakts darf seine Nummern
// in der freigegebenen Fassung nicht wieder sichtbar machen.
test("E5: widerrufener Kontakt gelöscht bzw. Nummer geändert → Freigabe bleibt geschwärzt, aktueller Stand zeigt die neue Nummer", async () => {
  const portalContext = require("@emha/stack-core/portal-context");
  const headers = require("@emha/stack-core/service-auth-testkit").headers("portal", "emergency", { "X-Portal-Context": portalContext.sign({ contactCentralId: "k1", customerCentralId: CENTRAL_A, scope: "all" }, "portal-context-secret") });
  const portal = async () => (await call("GET", "/api/internal/portal/notfall", { headers })).data;
  // Stand aus dem E13-Test: Bob hat widerrufen (markiert), Anna hat wieder zugestimmt.
  const bob = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND name = 'Bob'").get(idA);
  assert.ok(bob.consent_revoked_at);
  assert.equal((await call("DELETE", `/api/customers/${idA}/contacts/${bob.id}`)).status, 200);
  let p = await portal();
  assert.equal(p.contacts.find((c) => c.name === "Bob").phone, "", "nach dem Löschen weiter geschwärzt");
  for (const level of p.alarm || []) for (const c of level.chain || []) if (c.contactId === bob.id) assert.equal(c.phone, "");

  consenting = [];
  await app.runStaffConsentSync();
  const anna = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND source_username = 'anna'").get(idA);
  assert.ok(anna.consent_revoked_at);
  await call("PUT", `/api/customers/${idA}/contacts/${anna.id}`, { body: { role: "Bereitschaft", name: "Anna Keller", phone: "0731 999" } });
  assert.equal(db.prepare("SELECT consent_revoked_at FROM contacts WHERE id = ?").get(anna.id).consent_revoked_at, null);
  p = await portal();
  assert.equal(p.contacts.find((c) => c.name === "Anna Keller").phone, "", "Nummernänderung entmarkiert, die Freigabe bleibt geschwärzt");
  assert.equal(p.contacts.find((c) => c.name === "Zentrale").phone, "0731 111");
  const current = (await call("GET", `/api/customers/${idA}/contacts`)).data.contacts.find((c) => c.id === anna.id);
  assert.equal(current.phone, "0731 999", "aktueller Stand unverändert");
  consenting = [{ username: "anna", name: "Anna", telefon: "0731 111", mobil: "" }];
});
