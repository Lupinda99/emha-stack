// Export-Paket der Kundenakte (Paket P13 on-offboarding, Teil B): Orchestrator, ZIP mit Ordner je
// App + manifest.json (Prüfsummen), Ablage im Volume mit Rechten 600 und Ablauf 24 h, Download nur
// für Administratoren mit Protokoll, Rate-Limit, Aufräumjob, Löschen mit dem Kunden und die
// interne Abfrage für doku. Die sieben Apps sind über options.fetch gefälscht.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers"); // Dienst-Schlüssel (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-export-");
const EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-export-dir-"));
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const KIT = require("@emha/stack-core/customer-export-kit");
const PKG = require("../lib/export-package");
const { readZip } = require("../lib/zip");

const asked = [];
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  if (u.pathname !== "/api/internal/export") return json(404, {});
  const customer = u.searchParams.get("customer");
  asked.push({ app: u.hostname, customer, auth: init.headers["X-Service-Token"], origin: init.headers["X-Origin-App"] });
  if (u.hostname === "know") return json(500, { error: "kaputt" });
  const env = KIT.createEnvelope({ app: u.hostname, version: `${u.hostname}-1.0`, customer });
  if (u.hostname === "share") env.notFound();
  else if (u.hostname === "doku") env.addBinary("IT-Dokumentation.pdf", Buffer.from(`%PDF doku ${customer}`), "application/pdf");
  else env.addJson(`${u.hostname}.json`, { customer, app: u.hostname });
  if (u.hostname === "tickets") env.note("Interne Kommentare sind nicht enthalten.");
  return json(200, env.toJSON());
}

let server;
let call;
let customer;
let otherCustomer;
let noDirServer;
let callNoDir;

before(async () => {
  server = await listen(createApp({ fetch: fakeFetch, exportEnv: { CUSTOMERS_EXPORT_DIR: EXPORT_DIR }, appSecrets: new Map([["doku", "doku-eigen"], ["tickets", "tickets-eigen"]]) }));
  call = caller(() => `http://127.0.0.1:${server.address().port}`);
  noDirServer = await listen(createApp({ fetch: fakeFetch, exportEnv: {} }));
  callNoDir = caller(() => `http://127.0.0.1:${noDirServer.address().port}`);
  customer = (await call("POST", "/api/customers", { body: { name: "Export Muster AG" } })).data.customer;
  otherCustomer = (await call("POST", "/api/customers", { body: { name: "Anderer Kunde GmbH" } })).data.customer;
  await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Erika Export", email: "erika@export.example" } });
});
after(() => {
  server && server.close();
  noDirServer && noDirServer.close();
});

test("ohne CUSTOMERS_EXPORT_DIR: klarer Fehler, nichts geschrieben, keine App gefragt", async () => {
  const before = asked.length;
  const r = await callNoDir("POST", `/api/customers/${customer.id}/export-package`);
  assert.equal(r.status, 503);
  assert.match(r.data.error, /CUSTOMERS_EXPORT_DIR/);
  assert.equal(asked.length, before);
  const list = await callNoDir("GET", `/api/customers/${customer.id}/export-packages`);
  assert.equal(list.data.configured, false);
});

test("exportDirFrom: kein Pfad im App-Verzeichnis, nur absolut", () => {
  assert.match(PKG.exportDirFrom({}).error, /CUSTOMERS_EXPORT_DIR/);
  assert.match(PKG.exportDirFrom({ CUSTOMERS_EXPORT_DIR: "exports" }).error, /absolut/);
  assert.match(PKG.exportDirFrom({ CUSTOMERS_EXPORT_DIR: path.join(__dirname, "..", "public") }).error, /Image/);
  assert.equal(PKG.exportDirFrom({ CUSTOMERS_EXPORT_DIR: EXPORT_DIR }).dir, path.resolve(EXPORT_DIR));
});

let created;
test("Paket: Ordner je App, Kundenstamm, Manifest mit Prüfsummen, fehlende App mit Grund, Rechte 600", async () => {
  const r = await call("POST", `/api/customers/${customer.id}/export-package`);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  created = r.data.package;
  assert.match(created.file, PKG.FILE_RE);
  assert.ok(created.file.startsWith(`${customer.id}-`));
  assert.equal(created.available, true);
  assert.ok(Math.abs(created.expiresAt - created.createdAt - 24 * 3600 * 1000) < 1000);
  assert.deepEqual([...new Set(asked.map((a) => a.app))].sort(), PKG.EXPORT_APPS.map((a) => a.slug).sort());
  assert.ok(asked.every((a) => a.customer === customer.id && /^v1\./.test(String(a.auth)) && a.origin === undefined), "nur dieser Kunde, Fan-out-Geheimnis");
  const full = path.join(EXPORT_DIR, created.file);
  assert.ok(fs.existsSync(full));
  if (process.platform !== "win32") assert.equal(fs.statSync(full).mode & 0o777, 0o600);
  const entries = new Map(readZip(fs.readFileSync(full)).map((e) => [e.name, e.data]));
  for (const p of ["manifest.json", "LIESMICH.txt", "kundenstamm/kunde.json", "kundenstamm/ansprechpartner.json", "kundenstamm/ansprechpartner.csv", "kundenstamm/aenderungen.json", "tickets/tickets.json", "doku/IT-Dokumentation.pdf", "runbooks/runbooks.json", "emergency/emergency.json", "status/status.json"]) {
    assert.ok(entries.has(p), `${p} fehlt im ZIP`);
  }
  assert.ok(![...entries.keys()].some((k) => k.startsWith("know/") || k.startsWith("share/")));
  const manifest = JSON.parse(entries.get("manifest.json").toString());
  assert.equal(manifest.kunde.id, customer.id);
  assert.equal(manifest.erstelltVon, "a.schmidt");
  assert.equal(manifest.versionen.tickets, "tickets-1.0");
  const byApp = Object.fromEntries(manifest.apps.map((a) => [a.app, a]));
  assert.equal(byApp.know.status, "fehler");
  assert.match(byApp.know.reason, /500/);
  assert.equal(byApp.share.status, "leer");
  assert.equal(byApp.tickets.status, "ok");
  assert.ok(byApp.tickets.notes.some((n) => /Interne Kommentare/.test(n)));
  for (const f of manifest.dateien) {
    assert.ok(entries.has(f.path), `${f.path} im Manifest, aber nicht im ZIP`);
    assert.equal(crypto.createHash("sha256").update(entries.get(f.path)).digest("hex"), f.sha256, `Prüfsumme ${f.path}`);
  }
  const all = [...entries.values()].map((b) => b.toString("latin1")).join("\n");
  assert.ok(!all.includes(otherCustomer.id), "Daten eines anderen Kunden im Paket");
  assert.ok(entries.get("kundenstamm/ansprechpartner.json").toString().includes("Erika Export"));
  const changes = getDb().prepare("SELECT summary, kind FROM changes WHERE customer_id = ?").all(customer.id);
  assert.ok(changes.some((c) => /Export-Paket erstellt .*fehlt: know/.test(c.summary) && c.kind === "system"));
});

test("Liste und Download: nur Administratoren, Download protokolliert, fremde/ungültige Namen abgelehnt", async () => {
  const list = await call("GET", `/api/customers/${customer.id}/export-packages`);
  assert.equal(list.status, 200);
  assert.equal(list.data.packages[0].file, created.file);
  assert.equal(list.data.configured, true);
  assert.equal((await call("GET", `/api/customers/${customer.id}/export-packages`, { headers: USER })).status, 403);
  assert.equal((await call("POST", `/api/customers/${customer.id}/export-package`, { headers: USER })).status, 403);
  assert.equal((await call("GET", `/api/customers/${customer.id}/export-package/${created.file}`, { headers: USER })).status, 403);
  const res = await call("GET", `/api/customers/${customer.id}/export-package/${created.file}`, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.match(res.headers.get("content-disposition"), /attachment/);
  const body = Buffer.from(await res.arrayBuffer());
  assert.ok(body.equals(fs.readFileSync(path.join(EXPORT_DIR, created.file))));
  assert.equal(crypto.createHash("sha256").update(body).digest("hex"), created.sha256);
  const changes = getDb().prepare("SELECT summary FROM changes WHERE customer_id = ?").all(customer.id).map((c) => c.summary);
  assert.ok(changes.some((s) => /heruntergeladen/.test(s)));
  assert.equal((await call("GET", `/api/customers/${customer.id}/export-package/..%2F..%2Fcustomers.sqlite`)).status, 400);
  assert.equal((await call("GET", `/api/customers/${otherCustomer.id}/export-package/${created.file}`)).status, 404);
});

test("doku fragt das letzte Paket ab (Allowlist nur doku)", async () => {
  const doku = await call("GET", `/api/internal/customers/${customer.id}/export-package/latest`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("doku", "customers") } });
  assert.equal(doku.status, 200);
  assert.equal(doku.data.latest.createdAt, created.createdAt);
  assert.equal(doku.data.freshDays, 7);
  const none = await call("GET", `/api/internal/customers/${otherCustomer.id}/export-package/latest`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("doku", "customers") } });
  assert.equal(none.data.latest, null);
  const tickets = await call("GET", `/api/internal/customers/${customer.id}/export-package/latest`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers") } });
  assert.equal(tickets.status, 403);
});

test("Rate-Limit: höchstens drei Pakete je Kunde und Stunde", async () => {
  assert.equal((await call("POST", `/api/customers/${customer.id}/export-package`)).status, 201);
  assert.equal((await call("POST", `/api/customers/${customer.id}/export-package`)).status, 201);
  const r = await call("POST", `/api/customers/${customer.id}/export-package`);
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
});

test("Aufräumjob: abgelaufene und verwaiste Pakete weg, fremde Dateien und frische Zwischendateien bleiben", () => {
  const db = getDb();
  const now = Date.now();
  const expired = `${customer.id}-${PKG.stamp(now - 48 * 3600 * 1000)}.zip`;
  fs.writeFileSync(path.join(EXPORT_DIR, expired), "x");
  db.prepare("INSERT INTO export_packages (customer_id, file, created_at, expires_at) VALUES (?, ?, ?, ?)").run(customer.id, expired, now - 48 * 3600 * 1000, now - 24 * 3600 * 1000);
  const orphan = `${otherCustomer.id}-${PKG.stamp(now - 1000)}.zip`;
  fs.writeFileSync(path.join(EXPORT_DIR, orphan), "x");
  fs.writeFileSync(path.join(EXPORT_DIR, "notiz.txt"), "bleibt");
  const tmp = `${orphan}.tmp-1-${now}`;
  fs.writeFileSync(path.join(EXPORT_DIR, tmp), "läuft");
  const removed = PKG.cleanupExports(db, EXPORT_DIR, { now });
  assert.ok(removed >= 2);
  assert.ok(!fs.existsSync(path.join(EXPORT_DIR, expired)));
  assert.ok(!fs.existsSync(path.join(EXPORT_DIR, orphan)));
  assert.ok(fs.existsSync(path.join(EXPORT_DIR, "notiz.txt")));
  assert.ok(fs.existsSync(path.join(EXPORT_DIR, tmp)));
  assert.ok(fs.existsSync(path.join(EXPORT_DIR, created.file)), "gültiges Paket bleibt");
  assert.ok(db.prepare("SELECT deleted_at FROM export_packages WHERE file = ?").get(expired).deleted_at);
  PKG.cleanupExports(db, EXPORT_DIR, { now: now + 2 * 3600 * 1000 + 25 * 3600 * 1000 });
  assert.ok(!fs.existsSync(path.join(EXPORT_DIR, tmp)), "alte Zwischendatei weg");
  assert.ok(!fs.existsSync(path.join(EXPORT_DIR, created.file)), "nach 24 h abgelaufen");
});

test("Aufbewahrung (Paket H1): Nachweis eines Pakets 90 Tage, danach auch die Zeile", () => {
  const db = getDb();
  const now = Date.now();
  const DAY = 24 * 3600 * 1000;
  const ins = db.prepare("INSERT INTO export_packages (customer_id, file, created_at, expires_at, deleted_at) VALUES (?, ?, ?, ?, ?)");
  const old = `${customer.id}-${PKG.stamp(now - 91 * DAY)}.zip`;
  const young = `${customer.id}-${PKG.stamp(now - 89 * DAY)}.zip`;
  ins.run(customer.id, old, now - 91 * DAY, now - 90 * DAY, now - 90 * DAY);
  ins.run(customer.id, young, now - 89 * DAY, now - 88 * DAY, now - 88 * DAY);
  PKG.cleanupExports(db, EXPORT_DIR, { now });
  assert.equal(PKG.RECORD_KEEP_DAYS, 90);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM export_packages WHERE file = ?").get(old).n, 0, "älter als 90 Tage: Zeile weg");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM export_packages WHERE file = ?").get(young).n, 1, "jünger: Nachweis bleibt");
});

test("endgültiges Löschen des Kunden entfernt Pakete und Einrichtungszustand", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Weg Damit GmbH" } })).data.customer;
  const p = (await call("POST", `/api/customers/${c.id}/export-package`)).data.package;
  assert.ok(fs.existsSync(path.join(EXPORT_DIR, p.file)));
  await call("POST", `/api/customers/${c.id}/onboarding/steps/wissen`, { body: { state: "done" } });
  await call("DELETE", `/api/customers/${c.id}`);
  const purge = await call("POST", `/api/customers/${c.id}/purge`);
  assert.equal(purge.status, 200, JSON.stringify(purge.data));
  assert.ok(!fs.existsSync(path.join(EXPORT_DIR, p.file)));
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM export_packages WHERE customer_id = ?").get(c.id).n, 0);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM onboarding_steps WHERE customer_id = ?").get(c.id).n, 0);
});
