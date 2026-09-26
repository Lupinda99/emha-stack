// Feinschliff A (Tiefe-Audit T1): E11 Vorfall-Lebenszyklus (Abschluss aus doku, „Heute“),
// E12 Kundenzusammenführung ohne Dubletten, E13 Einwilligungs-Abgleich der Mitarbeiterkontakte.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-feinschliff-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_INTERNAL_SECRET = "console-secret";
process.env.EMERGENCY_INCIDENT_SECRET = "incident-secret";
process.env.PORTAL_API_SECRET = "portal-api-secret";
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";

// profile-/Kundenstamm-Attrappe: wer hat der Übernahme zugestimmt?
let consenting = [];
let profileDown = false;
const stub = http.createServer((req, res) => {
  const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.headers["x-internal-auth"] !== "console-secret") return send(404, {});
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
const CONSOLE = { "X-Internal-Auth": "console-secret" };
const DOKU = { "X-Internal-Auth": "incident-secret", "X-Doku-Actor": encodeURIComponent("Max Technik") };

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

test("Migrationen 9 und 10: Spalten und Tabelle vorhanden", () => {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const c of ["closed_at", "closed_by", "duties_continue"]) assert.ok(cols("incidents").includes(c), c);
  for (const c of ["source_username", "consent_revoked_at"]) assert.ok(cols("contacts").includes(c), c);
  assert.ok(cols("revoked_numbers").includes("phone_hash"));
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
  assert.match(r.data.incident.closedBy, /über doku: Max Technik/);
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

test("E12: Zusammenführen behält Einstufung, Stufen und Pflichten des Ziels — keine Dubletten", () => {
  const { sqliteAdapter } = require("../lib/customers-sync");
  const { withMergeDedupe } = require("../lib/merge-dedupe");
  const refs = ["contacts", "handbook_meta", "notification_profile", "notification_duties", "alarm_chain", "alarm_levels", "revoked_numbers"].map((t) => [t, "customer_id"]);
  const adapter = withMergeDedupe(db, sqliteAdapter(db, { table: "customers", refs }), { log() {} });
  const ins = db.prepare("INSERT INTO customers (name, number, active, created_at) VALUES (?, ?, 1, ?)");
  const from = Number(ins.run("Quelle", "K-Q", Date.now()).lastInsertRowid);
  const to = Number(ins.run("Ziel", "K-Z", Date.now()).lastInsertRowid);
  for (const [cid, cls] of [[from, "besonders_wichtig"], [from, "wichtig"], [to, "keine"]]) db.prepare("INSERT INTO notification_profile (customer_id, nis2_class) VALUES (?, ?)").run(cid, cls);
  db.prepare("INSERT INTO handbook_meta (customer_id, storage_note) VALUES (?, 'Quelle')").run(from);
  db.prepare("INSERT INTO handbook_meta (customer_id, storage_note) VALUES (?, 'Ziel')").run(to);
  const contact = (cid, name) => Number(db.prepare("INSERT INTO contacts (customer_id, role, name, phone) VALUES (?, 'Bereitschaft', ?, '0711 1')").run(cid, name).lastInsertRowid);
  const cq = contact(from, "Q");
  const cz = contact(to, "Z");
  for (const [cid, level] of [[from, "notfall"], [from, "krise"], [to, "notfall"]]) db.prepare("INSERT INTO alarm_levels (customer_id, level, criteria) VALUES (?, ?, ?)").run(cid, level, cid === to ? "Ziel" : "Quelle");
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id) VALUES (?, 'notfall', ?)").run(from, cq);
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id) VALUES (?, 'krise', ?)").run(from, cq);
  db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id) VALUES (?, 'notfall', ?)").run(to, cz);
  const duty = (cid, key, order) => db.prepare("INSERT INTO notification_duties (customer_id, key, label, order_index) VALUES (?, ?, ?, ?)").run(cid, key, `${key}-${cid === to ? "Ziel" : "Quelle"}`, order);
  duty(from, "dsgvo33", 0); duty(from, "eigen", 1); duty(to, "dsgvo33", 0); duty(to, "nis2", 1);
  db.prepare("INSERT INTO revoked_numbers (customer_id, phone_hash, revoked_at) VALUES (?, 'h1', 1), (?, 'h2', 1), (?, 'h1', 1)").run(from, from, to);

  adapter.remapRefs(from, to);

  const profiles = db.prepare("SELECT nis2_class FROM notification_profile WHERE customer_id = ?").all(to);
  assert.deepEqual(profiles.map((p) => p.nis2_class), ["keine"], "genau eine Einstufung, die des Ziels");
  assert.equal(db.prepare("SELECT storage_note FROM handbook_meta WHERE customer_id = ?").get(to).storage_note, "Ziel");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM handbook_meta WHERE customer_id = ?").get(from).n, 0);
  const levels = db.prepare("SELECT level, criteria FROM alarm_levels WHERE customer_id = ? ORDER BY level").all(to);
  assert.deepEqual(levels, [{ level: "krise", criteria: "Quelle" }, { level: "notfall", criteria: "Ziel" }]);
  const chain = db.prepare("SELECT level, contact_id FROM alarm_chain WHERE customer_id = ? ORDER BY level").all(to);
  assert.deepEqual(chain, [{ level: "krise", contact_id: cq }, { level: "notfall", contact_id: cz }], "Kette des Ziels bleibt, neue Stufe kommt mit");
  const duties = db.prepare("SELECT key, label, order_index FROM notification_duties WHERE customer_id = ? ORDER BY order_index").all(to);
  assert.deepEqual(duties.map((d) => d.key), ["dsgvo33", "nis2", "eigen"]);
  assert.equal(duties[0].label, "dsgvo33-Ziel");
  assert.deepEqual(db.prepare("SELECT phone_hash FROM revoked_numbers WHERE customer_id = ? ORDER BY phone_hash").all(to).map((r) => r.phone_hash), ["h1", "h2"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(to).n, 2, "Kontakte wandern unverändert mit");

  // Ohne Einstufung im Ziel: nur die jüngste der Quelle bleibt.
  const from2 = Number(ins.run("Quelle 2", "K-Q2", Date.now()).lastInsertRowid);
  const to2 = Number(ins.run("Ziel 2", "K-Z2", Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO notification_profile (customer_id, nis2_class) VALUES (?, 'alt'), (?, 'neu')").run(from2, from2);
  adapter.remapRefs(from2, to2);
  assert.deepEqual(db.prepare("SELECT nis2_class FROM notification_profile WHERE customer_id = ?").all(to2).map((p) => p.nis2_class), ["neu"]);
});

// --- E13 ---------------------------------------------------------------------------------------

test("E13: Einwilligung entzogen → Nummern raus, Portal blendet sie aus der Freigabe aus, Hinweis neu freigeben", async () => {
  const staffConsent = require("../lib/staff-consent");
  consenting = [{ username: "anna", name: "Anna Keller", telefon: "0731 111", mobil: "0171 222" }, { username: "bob", name: "Bob", telefon: "0731 333", mobil: "" }];
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Bereitschaft", name: "Anna Keller", phone: "0731 111", phone_alt: "0171 222", source_username: "anna" } })).status, 201);
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "Bob", phone: "0731 333", source_username: "bob" } })).status, 201);
  assert.equal((await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "X", phone: "0731 9", source_username: "böse name" } })).status, 400);
  db.prepare("UPDATE handbook_meta SET portal_visible = 1 WHERE customer_id = ?").run(idA);
  assert.equal((await call("POST", `/api/customers/${idA}/releases`, { body: { approvedBy: "Frau Chefin" } })).status, 201);

  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, revoked: 0 });

  consenting = [{ username: "bob", name: "Bob", telefon: "0731 333", mobil: "" }];
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, revoked: 1 });
  const anna = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND source_username = 'anna'").get(idA);
  assert.equal(anna.phone, "");
  assert.equal(anna.phone_alt, "");
  assert.ok(anna.consent_revoked_at);
  assert.equal(anna.name, "Anna Keller", "Name und Rolle bleiben — Kontakt prüfen");
  const hashes = db.prepare("SELECT phone_hash FROM revoked_numbers WHERE customer_id = ?").all(idA).map((r) => r.phone_hash).sort();
  assert.deepEqual(hashes, [staffConsent.phoneHash("0731 111"), staffConsent.phoneHash("0171 222")].sort());
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM revoked_numbers").all()).includes("0731 111"), "nie die Nummer selbst");
  const rev = db.prepare("SELECT summary FROM revisions WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(idA);
  assert.match(rev.summary, /Einwilligung entzogen/);
  // Zweiter Lauf: nichts mehr zu tun.
  assert.deepEqual(await app.runStaffConsentSync(), { checked: true, revoked: 0 });

  // Portal: Annas Nummern sind aus der freigegebenen Fassung ausgeblendet, Bobs nicht.
  const portalContext = require("../lib/portal-context");
  const headers = { "X-Internal-Auth": "portal-api-secret", "X-Portal-Context": portalContext.sign({ contactCentralId: "k1", customerCentralId: CENTRAL_A, scope: "all" }, "portal-context-secret") };
  const p = (await call("GET", "/api/internal/portal/notfall", { headers })).data;
  const pa = p.contacts.find((c) => c.name === "Anna Keller");
  assert.equal(pa.phone, "");
  assert.equal(pa.phoneAlt, "");
  assert.equal(p.contacts.find((c) => c.name === "Bob").phone, "0731 333");

  // Freigabestatus und Heute: neu freigeben.
  const status = (await call("GET", `/api/customers/${idA}/releases`)).data.status;
  assert.equal(status.revokedInRelease, true);
  const items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.ok(items.some((i) => i.id === `emergency:consent-revoked-${idA}` && i.severity === "warning"));

  // Von Hand neue Nummer eingetragen → normaler Kontakt ohne Verknüpfung.
  const put = await call("PUT", `/api/customers/${idA}/contacts/${anna.id}`, { body: { role: "Bereitschaft", name: "Anna Keller", phone: "0731 999" } });
  assert.equal(put.status, 200);
  const after1 = db.prepare("SELECT source_username, consent_revoked_at FROM contacts WHERE id = ?").get(anna.id);
  assert.deepEqual(after1, { source_username: "", consent_revoked_at: null });
  // Neu freigeben → Hinweis weg.
  await call("POST", `/api/customers/${idA}/releases`, { body: { approvedBy: "Frau Chefin" } });
  assert.equal((await call("GET", `/api/customers/${idA}/releases`)).data.status.revokedInRelease, false);
});

test("E13: profile nicht erreichbar oder meldet niemanden bei mehreren Betroffenen → nichts entfernen", async () => {
  await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "Carla", phone: "0731 444", source_username: "carla" } });
  await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "IT", name: "Dora", phone: "0731 555", source_username: "dora" } });
  profileDown = true;
  assert.deepEqual(await app.runStaffConsentSync(), { checked: false, revoked: 0 });
  profileDown = false;
  consenting = [];
  const r = await app.runStaffConsentSync();
  assert.equal(r.checked, false);
  assert.ok(r.skipped >= 2);
  assert.equal(db.prepare("SELECT phone FROM contacts WHERE source_username = 'carla'").get().phone, "0731 444");
});

test("E13: staff-consent — Normalisierung, Schwärzen der Alarmierungskette, Prüfung der Freigabe", () => {
  const sc = require("../lib/staff-consent");
  assert.equal(sc.normalizePhone("+49 (731) 11-1"), "+49731111");
  assert.equal(sc.normalizePhone("0049 731 111"), "+49731111");
  assert.equal(sc.phoneHash("12"), null);
  const hashes = new Set([sc.phoneHash("0731 111")]);
  const snap = { contacts: [{ name: "A", phone: "0731/111", phone_alt: "0171" }], alarm: [{ level: "notfall", chain: [{ name: "A", phone: "0731-111" }, { name: "B", phone: "0711" }] }] };
  assert.equal(sc.snapshotHasRevoked(snap, hashes), true);
  const red = sc.redactSnapshot(snap, hashes);
  assert.equal(red.contacts[0].phone, null);
  assert.equal(red.contacts[0].phone_alt, "0171");
  assert.equal(red.alarm[0].chain[0].phone, "");
  assert.equal(red.alarm[0].chain[1].phone, "0711");
  assert.equal(snap.contacts[0].phone, "0731/111", "Original unverändert");
  assert.equal(sc.redactSnapshot(snap, new Set()), snap);
  assert.deepEqual(sc.sourceUsernameOf({}), { value: undefined });
  assert.deepEqual(sc.sourceUsernameOf({ source_username: "" }), { value: "" });
  assert.ok(sc.sourceUsernameOf({ source_username: "a b" }).error);
});
