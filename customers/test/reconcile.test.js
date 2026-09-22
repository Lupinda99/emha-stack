// Kundenstamm-Hygiene: Dublettenschutz auf DB-Ebene, Befunde aus Push und lokalem Lauf,
// Abgleich-Ansicht. Kein Auto-Merge — Befunde sind Hinweise.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-reconcile-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { getDb, migrate, upsertFinding, ensureNameUniqueIndex } = require("../lib/db");
const reconcile = require("../lib/reconcile");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ fetch: async () => new Response("{}", { status: 404 }) }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// --- Dublettenschutz ----------------------------------------------------------------------------
test("Der partielle UNIQUE-Index verhindert zwei lebende Kunden mit gleichem Namen", () => {
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ux_customers_norm_live'").get(), "Index fehlt");
  const row = db.prepare("SELECT * FROM customers LIMIT 1").get();
  assert.equal(row, undefined);
});

test("Die Anlage desselben Namens antwortet mit 409 und nennt den Bestandskunden", async () => {
  const first = await call("POST", "/api/customers", { body: { name: "Doppel GmbH" } });
  assert.equal(first.status, 201);
  const second = await call("POST", "/api/customers", { body: { name: "  doppel   gmbh " } });
  assert.equal(second.status, 409);
  assert.equal(second.data.existing.id, first.data.customer.id);
});

test("Zusammengeführte und endgültig gelöschte Kunden geben den Namen wieder frei", () => {
  const db = new Database(":memory:");
  migrate(db);
  const now = Date.now();
  const insert = db.prepare("INSERT INTO customers (id, name, name_norm, status, created_at, updated_at, version, merged_into, purged_at) VALUES (?, ?, ?, 'aktiv', ?, ?, ?, ?, ?)");
  insert.run("a", "Weg GmbH", "weg gmbh", now, now, 1, "b", null); // zusammengeführt
  insert.run("c", "Weg GmbH", "weg gmbh", now, now, 2, null, now); // endgültig gelöscht
  insert.run("d", "Weg GmbH", "weg gmbh", now, now, 3, null, null); // lebend
  assert.throws(() => insert.run("e", "Weg GmbH", "weg gmbh", now, now, 4, null, null), /UNIQUE/);
});

test("Bestehende Dubletten verhindern den Index, erzeugen aber einen Befund statt eines Startfehlers", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);`);
  migrate(db);
  db.exec("DROP INDEX ux_customers_norm_live");
  const now = Date.now();
  const insert = db.prepare("INSERT INTO customers (id, name, name_norm, status, created_at, updated_at, version) VALUES (?, ?, ?, 'aktiv', ?, ?, ?)");
  insert.run("a", "Alt GmbH", "alt gmbh", now, now, 1);
  insert.run("b", "ALT GMBH", "alt gmbh", now, now, 2);

  const r = ensureNameUniqueIndex(db);
  assert.equal(r.created, false);
  assert.equal(r.duplicates, 1);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ux_customers_norm_live'").get(), undefined);
  const finding = db.prepare("SELECT * FROM reconcile_findings WHERE kind = 'dubletten-verdacht'").get();
  assert.ok(finding);
  assert.equal(JSON.parse(finding.detail_json).candidates.length, 2);

  // Nach dem Aufräumen entsteht der Index beim nächsten Start von selbst.
  db.prepare("UPDATE customers SET merged_into = 'a' WHERE id = 'b'").run();
  assert.equal(ensureNameUniqueIndex(db).created, true);
});

// --- Befunde -------------------------------------------------------------------------------------
test("Ähnliche Namen werden als Vorschlag gemeldet, nie zusammengeführt", () => {
  const db = new Database(":memory:");
  migrate(db);
  const now = Date.now();
  const insert = db.prepare("INSERT INTO customers (id, name, name_norm, status, number, created_at, updated_at, version) VALUES (?, ?, ?, 'aktiv', ?, ?, ?, ?)");
  insert.run("a", "Musterbau GmbH", "musterbau gmbh", "K-1", now, now, 1);
  insert.run("b", "Musterbau GmBh.", "musterbau gmbh.", "K-2", now, now, 2);
  insert.run("c", "Ganz Anders AG", "ganz anders ag", "K-3", now, now, 3);

  const r = reconcile.findSimilarNames(db);
  assert.equal(r.found, 1);
  const findings = reconcile.listFindings(db);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "dubletten-verdacht");
  assert.equal(findings[0].detail.candidates.length, 2);
  // Nichts wurde verändert.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE merged_into IS NOT NULL").get().n, 0);

  // Zweiter Lauf legt keinen zweiten Befund an.
  reconcile.findSimilarNames(db);
  assert.equal(reconcile.listFindings(db).length, 1);
});

test("Levenshtein bricht über der Schwelle ab", () => {
  assert.equal(reconcile.distance("abc", "abc"), 0);
  assert.equal(reconcile.distance("abc", "abd"), 1);
  assert.equal(reconcile.distance("abc", "axy"), 2);
  assert.ok(reconcile.distance("abc", "xyz") > 2);
  assert.ok(reconcile.distance("kurz", "sehr viel laenger") > 2);
});

test("sync-status legt Befunde an und schließt sie wieder", async () => {
  const fehler = await call("POST", "/api/internal/sync-status", {
    headers: { "X-Internal-Auth": "test", "X-Origin-App": "tickets" },
    body: { app: "tickets", lastPullAt: Date.now(), lastError: "Kundenstamm nicht erreichbar", version: 12, unadopted: 3 },
  });
  assert.equal(fehler.status, 200);
  let r = await call("GET", "/api/reconcile", { headers: AUTH });
  const kinds = r.data.findings.map((f) => f.kind);
  assert.ok(kinds.includes("sync-fehler"));
  assert.ok(kinds.includes("unadoptiert"));
  assert.equal(r.data.syncStates.find((s) => s.app === "tickets").unadopted, 3);

  await call("POST", "/api/internal/sync-status", {
    headers: { "X-Internal-Auth": "test", "X-Origin-App": "tickets" },
    body: { app: "tickets", lastPullAt: Date.now(), lastError: null, version: 13, unadopted: 0 },
  });
  r = await call("GET", "/api/reconcile", { headers: AUTH });
  assert.ok(!r.data.findings.some((f) => f.kind === "sync-fehler"));
  assert.ok(!r.data.findings.some((f) => f.kind === "unadoptiert"));
});

test("Ein geschlossener Befund lebt wieder auf, wenn die Ursache zurückkommt", async () => {
  const head = { "X-Internal-Auth": "test", "X-Origin-App": "doku" };
  const meldung = (lastError) => call("POST", "/api/internal/sync-status", { headers: head, body: { app: "doku", lastPullAt: Date.now(), lastError, version: 1, unadopted: 0 } });
  const offen = async () => (await call("GET", "/api/reconcile", { headers: AUTH })).data.findings.some((f) => f.kind === "sync-fehler" && f.app === "doku");

  await meldung("Kundenstamm nicht erreichbar");
  assert.equal(await offen(), true, "erster Fehler steht in der Liste");
  await meldung(null);
  assert.equal(await offen(), false, "nach der Entwarnung verschwindet er");
  await meldung("Wieder weg");
  assert.equal(await offen(), true, "der ZWEITE Fehler muss wieder sichtbar sein");
});

test("Ignorieren ist Administratoren vorbehalten und schließt den Befund dauerhaft", async () => {
  const db = getDb();
  upsertFinding(db, { kind: "waise", app: "doku", subjectId: "x-1", subjectLabel: "Waise in doku" });
  const open = await call("GET", "/api/reconcile", { headers: AUTH });
  const finding = open.data.findings.find((f) => f.kind === "waise");
  assert.ok(finding);

  const verboten = await call("POST", `/api/reconcile/${finding.id}/ignore`, { headers: USER });
  assert.equal(verboten.status, 403);

  const ok = await call("POST", `/api/reconcile/${finding.id}/ignore`, { headers: AUTH });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.finding.ignoredAt, "Ignorieren setzt ignored_at, nicht resolved_at");
  assert.equal(ok.data.finding.resolvedAt, null);

  // Ein erneuter Lauf holt den abgehakten Befund nicht zurück — anders als bei closeFinding()
  // ist „Ignorieren" die Entscheidung eines Menschen und überlebt jeden Upsert.
  upsertFinding(db, { kind: "waise", app: "doku", subjectId: "x-1", subjectLabel: "Waise in doku" });
  const again = await call("GET", "/api/reconcile", { headers: AUTH });
  assert.ok(!again.data.findings.some((f) => f.kind === "waise"));
});

test("Offene Befunde erscheinen in der Attention Queue als Warnung des Moduls customers", async () => {
  const db = getDb();
  upsertFinding(db, { kind: "dubletten-verdacht", app: "customers", subjectId: "paar-1", subjectLabel: "A ↔ B" });
  const r = await call("GET", "/api/console/attention", { headers: CONSOLE });
  const item = r.data.items.find((i) => i.module === "customers");
  assert.ok(item, "Befund fehlt in der Queue");
  assert.equal(item.severity, "warning");
  assert.equal(item.action.url, "https://customers.beispiel.test/#/abgleich");
  assert.match(item.problem, /sehen fast gleich aus/);
});
