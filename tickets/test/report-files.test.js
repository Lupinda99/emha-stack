// Paket H1 „Härtung klein“, Punkt 4: freigegebene Monatsberichte als Dateien statt BLOB in
// tickets.sqlite. Migration 55 (Tabelle neu, pdf darf NULL sein, file_path), Datenschritt beim Start
// (BLOB → Datei, mehrfach ausführbar, Fehler lässt den BLOB stehen), Dateiname = portal_ref (kein
// Traversal), Freigabe/Zurücknahme/Ersetzen räumen Dateien mit, Download liest die Datei und meldet
// eine fehlende sauber mit 404.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-report-files-"));
delete process.env.TICKETS_REPORTS_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "settings", "know", "runbooks", "emergency", "share", "status");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
delete process.env.TICKETS_SMTP_HOST;

const RF = require("../lib/report-files");
const { openDb, migrate, SCHEMA, MIGRATIONS, getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");

const PDF = Buffer.from("%PDF-1.4\n% Testbericht\n%%EOF\n");
const REF = "AbCdEfGhIjKlMnOpQrStUvWx"; // 24 Zeichen base64url wie crypto.randomBytes(18)
const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// Datenbank im Stand vor Migration 55 (Version 54) mit einem freigegebenen Bericht als BLOB.
function legacyDb() {
  const db = openDb(":memory:");
  db.exec(SCHEMA);
  for (const m of MIGRATIONS.filter((x) => x.version <= 54)) {
    db.transaction(() => {
      m.up(db);
      db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(m.version, 1);
    })();
  }
  const cust = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Muster GmbH', 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO portal_reports (customer_id, month, portal_ref, file_name, pdf, released_by, released_at) VALUES (?, '2026-09', ?, 'Monatsbericht.pdf', ?, 'a.schmidt', 5)")
    .run(cust, REF, PDF);
  return { db, cust };
}

test("Migration 55: file_path dazu, pdf darf NULL sein, Daten 1:1, Inhalt Pflicht (CHECK), zweimal ohne Wirkung", () => {
  const { db, cust } = legacyDb();
  migrate(db);
  const cols = Object.fromEntries(db.prepare("PRAGMA table_info(portal_reports)").all().map((c) => [c.name, c]));
  assert.ok(cols.file_path, "Spalte file_path");
  assert.equal(cols.pdf.notnull, 0, "pdf darf NULL sein");
  const row = db.prepare("SELECT * FROM portal_reports").get();
  assert.equal(row.portal_ref, REF);
  assert.ok(Buffer.from(row.pdf).equals(PDF), "BLOB erhalten, bis der Datenschritt ihn verschiebt");
  assert.equal(row.file_path, null);
  assert.throws(() => db.prepare("INSERT INTO portal_reports (customer_id, month, portal_ref, file_name, released_at) VALUES (?, '2026-08', 'x', 'y', 1)").run(cust), /CHECK/);
  MIGRATIONS.find((m) => m.version === 55).up(db); // nochmals: keine Änderung
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM portal_reports").get().n, 1);
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 55").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_portal_reports_customer'").get(), "Index wieder da");
});

test("Datenschritt: BLOB → Datei (Name = portal_ref), gegengelesen, pdf NULL; zweiter Lauf tut nichts", () => {
  const { db } = legacyDb();
  migrate(db);
  const dir = tmpDir("tickets-reports-");
  assert.deepEqual(RF.moveBlobs(db, { dir, log: { error() {} } }), { moved: 1, failed: 0 });
  const row = db.prepare("SELECT pdf, file_path FROM portal_reports").get();
  assert.equal(row.pdf, null);
  assert.equal(row.file_path, `${REF}.pdf`);
  assert.ok(fs.readFileSync(path.join(dir, `${REF}.pdf`)).equals(PDF));
  assert.deepEqual(RF.moveBlobs(db, { dir, log: { error() {} } }), { moved: 0, failed: 0 });
});

test("Datenschritt: Ablage nicht beschreibbar → BLOB bleibt, Fehler gemeldet, später erneut", () => {
  const { db } = legacyDb();
  migrate(db);
  const blocker = path.join(tmpDir("tickets-reports-blocked-"), "datei-statt-verzeichnis");
  fs.writeFileSync(blocker, "x"); // mkdir auf eine Datei scheitert
  const errors = [];
  assert.deepEqual(RF.moveBlobs(db, { dir: blocker, log: { error: (m) => errors.push(m) } }), { moved: 0, failed: 1 });
  assert.ok(db.prepare("SELECT pdf FROM portal_reports").get().pdf, "BLOB nicht angetastet");
  assert.match(errors[0], /1 Monatsbericht\(e\) noch in der Datenbank/);
  const dir = tmpDir("tickets-reports-ok-");
  assert.equal(RF.moveBlobs(db, { dir, log: { error() {} } }).moved, 1, "nächster Start klappt");
});

// Review Welle G: Rückweg vor einem Zurückrollen auf eine Fassung vor Migration 55. Die liest nur
// portal_reports.pdf — ohne diesen Schritt bekäme das Portal für verschobene Berichte eine leere Antwort.
test("Rückweg: Datei → BLOB (wie vor Migration 55 lesbar), mehrfach ausführbar; fehlende Datei gemeldet, Zeile bleibt", () => {
  const { db, cust } = legacyDb();
  migrate(db);
  const dir = tmpDir("tickets-reports-back-");
  RF.moveBlobs(db, { dir, log: { error() {} } });
  const REF2 = "ZyXwVuTsRqPoNmLkJiHgFeDc";
  db.prepare("INSERT INTO portal_reports (customer_id, month, portal_ref, file_name, pdf, file_path, released_by, released_at) VALUES (?, '2026-08', ?, 'Alt.pdf', NULL, ?, 'a.schmidt', 4)")
    .run(cust, REF2, `${REF2}.pdf`); // Zeile ohne Datei (Volume verloren)
  const errors = [];
  assert.deepEqual(RF.restoreBlobs(db, { dir, log: { error: (m) => errors.push(m) } }), { restored: 1, missing: 1 });
  // So liest die Fassung vor Migration 55 den Bericht (portal-internal.js: nur die Spalte pdf).
  const old = db.prepare("SELECT pdf FROM portal_reports WHERE portal_ref = ?").get(REF);
  assert.ok(old.pdf && Buffer.from(old.pdf).equals(PDF), "BLOB wieder da");
  assert.equal(db.prepare("SELECT file_path FROM portal_reports WHERE portal_ref = ?").get(REF).file_path, null);
  assert.ok(fs.existsSync(path.join(dir, `${REF}.pdf`)), "die Datei bleibt liegen (kein Löschen beim Rückweg)");
  const missing = db.prepare("SELECT pdf, file_path FROM portal_reports WHERE portal_ref = ?").get(REF2);
  assert.deepEqual([missing.pdf, missing.file_path], [null, `${REF2}.pdf`], "ohne Datei bleibt die Zeile, wie sie war");
  assert.match(errors[0], /1 Monatsbericht\(e\) ohne Datei/);
  assert.deepEqual(RF.restoreBlobs(db, { dir, log: { error() {} } }), { restored: 0, missing: 1 }, "zweiter Lauf: nichts mehr zu tun");
  // Wieder vorwärts (neue Fassung startet erneut): derselbe Bericht wandert wieder in die Datei.
  assert.equal(RF.moveBlobs(db, { dir, log: { error() {} } }).moved, 1);
  assert.equal(db.prepare("SELECT pdf FROM portal_reports WHERE portal_ref = ?").get(REF).pdf, null);
});

test("Dateinamen: nur portal_ref-Zeichen, nie aus dem Verzeichnis heraus", () => {
  const dir = tmpDir("tickets-reports-names-");
  assert.equal(RF.fileNameFor(REF), `${REF}.pdf`);
  for (const bad of ["", "kurz", "../../etc/passwd", "a/b", "AbCdEfGhIjKlMnOp/x", "AbCdEfGhIjKlMnOp\\x", "AbCdEfGhIjKlMnOp.."]) {
    assert.equal(RF.fileNameFor(bad), null, bad);
  }
  for (const bad of ["../x.pdf", "..\\x.pdf", "/etc/passwd", "x.pdf", `${REF}.pdf/..`, `${REF}.PDF`]) {
    assert.equal(RF.safePath(dir, bad), null, bad);
    assert.equal(RF.readReport(dir, bad), null, bad);
  }
  assert.equal(RF.readReport(dir, `${REF}.pdf`), null, "fehlende Datei → null, kein Fehler");
  assert.throws(() => RF.writeReport(dir, "../boese.pdf", PDF), /Ungültiger Dateiname/);
});

test("Verwaiste Dateien: ohne Zeile weg, mit Zeile und fremde Dateien bleiben, frische Zwischendateien auch", () => {
  const { db } = legacyDb();
  migrate(db);
  const dir = tmpDir("tickets-reports-sweep-");
  RF.moveBlobs(db, { dir, log: { error() {} } });
  const orphan = "ZzZzZzZzZzZzZzZzZzZzZzZz.pdf";
  fs.writeFileSync(path.join(dir, orphan), "alt");
  fs.writeFileSync(path.join(dir, "notiz.txt"), "bleibt");
  fs.writeFileSync(path.join(dir, `${orphan}.tmp-1-abcd`), "läuft");
  assert.equal(RF.sweepOrphans(db, { dir }), 1);
  assert.ok(!fs.existsSync(path.join(dir, orphan)));
  assert.ok(fs.existsSync(path.join(dir, `${REF}.pdf`)));
  assert.ok(fs.existsSync(path.join(dir, "notiz.txt")));
  assert.ok(fs.existsSync(path.join(dir, `${orphan}.tmp-1-abcd`)));
  assert.equal(RF.sweepOrphans(db, { dir, now: Date.now() + 2 * 3600 * 1000 }), 1, "alte Zwischendatei nach einer Stunde weg");
});

test("Vorgabe: TICKETS_REPORTS_DIR, sonst <TICKETS_DATA_DIR>/reports (= /data/reports im Stack)", () => {
  assert.equal(RF.reportsDir({ TICKETS_REPORTS_DIR: "/srv/berichte" }), "/srv/berichte");
  assert.equal(RF.reportsDir({ TICKETS_DATA_DIR: "/data" }), path.join("/data", "reports"));
  assert.equal(RF.reportsDir({}), path.join("/data", "reports"));
});

// --- Über die echten Routen ----------------------------------------------------------------------------
const { createApp } = require("../server");
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PORTAL = () => (require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": portalContext.sign({ contactCentralId: "contact-r1", customerCentralId: "cust-r", scope: "all", portalEnabledAt: 1, name: "Rita R", email: null }, process.env.PORTAL_CONTEXT_SECRET) }));
let server;
let base;
let custId;
before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
  custId = getDb().prepare("INSERT INTO customers (name, central_id, created_at) VALUES ('Rita GmbH', 'cust-r', 1)").run().lastInsertRowid;
});
after(() => server && server.close());
async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch { /* PDF */ }
  return { status: res.status, data, buf, type: res.headers.get("content-type") };
}
const dir = () => RF.reportsDir();
const rowOf = () => getDb().prepare("SELECT * FROM portal_reports WHERE customer_id = ?").get(custId);

test("Route: Freigabe legt die Datei ab, die Zeile hat nur file_path; Portal lädt genau diese Datei", async () => {
  const rel = await call("PUT", "/api/reports/monatsbericht/portal", { body: { customerId: custId, month: "2026-09" } });
  assert.equal(rel.status, 200, JSON.stringify(rel.data));
  const row = rowOf();
  assert.equal(row.pdf, null);
  assert.equal(row.file_path, `${row.portal_ref}.pdf`);
  const onDisk = fs.readFileSync(path.join(dir(), row.file_path));
  assert.equal(onDisk.subarray(0, 4).toString(), "%PDF");
  const dl = await call("GET", `/api/internal/portal/reports/${row.portal_ref}`, { headers: PORTAL() });
  assert.equal(dl.status, 200);
  assert.match(dl.type, /application\/pdf/);
  assert.ok(dl.buf.equals(onDisk));
});

test("Route: erneute Freigabe ersetzt Zeile und Datei, alte Datei weg", async () => {
  const old = rowOf();
  await call("PUT", "/api/reports/monatsbericht/portal", { body: { customerId: custId, month: "2026-09" } });
  const neu = rowOf();
  assert.notEqual(neu.portal_ref, old.portal_ref);
  assert.ok(!fs.existsSync(path.join(dir(), old.file_path)), "alte Fassung entfernt");
  assert.ok(fs.existsSync(path.join(dir(), neu.file_path)));
});

test("Route: Datei fehlt → sauberes 404 mit Wort, kein 500", async () => {
  const row = rowOf();
  fs.unlinkSync(path.join(dir(), row.file_path));
  const dl = await call("GET", `/api/internal/portal/reports/${row.portal_ref}`, { headers: PORTAL() });
  assert.equal(dl.status, 404);
  assert.equal(dl.data.error, "Der Bericht ist nicht mehr verfügbar.");
});

test("Route: Zurücknehmen entfernt Zeile und Datei", async () => {
  await call("PUT", "/api/reports/monatsbericht/portal", { body: { customerId: custId, month: "2026-09" } });
  const row = rowOf();
  assert.ok(fs.existsSync(path.join(dir(), row.file_path)));
  const off = await call("DELETE", "/api/reports/monatsbericht/portal", { body: { customerId: custId, month: "2026-09" } });
  assert.equal(off.status, 200);
  assert.equal(off.data.released, false);
  assert.equal(rowOf(), undefined);
  assert.ok(!fs.existsSync(path.join(dir(), row.file_path)));
});

test("Route: Altbestand mit BLOB (vor dem Datenschritt) bleibt abrufbar", async () => {
  getDb().prepare("INSERT INTO portal_reports (customer_id, month, portal_ref, file_name, pdf, released_by, released_at) VALUES (?, '2026-07', ?, 'Alt.pdf', ?, 'x', 1)")
    .run(custId, REF, PDF);
  const dl = await call("GET", `/api/internal/portal/reports/${REF}`, { headers: PORTAL() });
  assert.equal(dl.status, 200);
  assert.ok(dl.buf.equals(PDF));
});
