const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-db-"));

const { openDb, migrate, MIGRATIONS, getDb, withPurgeMarker } = require("../lib/db");
const { sqliteAdapter } = require("@emha/stack-core/customers-sync");

const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

test("migrate ist idempotent und schreibt schema_version", () => {
  const db = openDb(":memory:");
  assert.equal(migrate(db), LATEST_VERSION);
  assert.equal(migrate(db), LATEST_VERSION);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_version").get().n, 1);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  for (const t of ["customers", "templates", "template_versions", "runs", "run_steps", "users_seen", "schema_version"]) assert.ok(tables.includes(t), t);
});

test("Migration v2: central_id/number/active/central_version kommen hinzu, bestehende Zeilen bleiben, central_id ist eindeutig", () => {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[]', 1, 1)").run();
  const oldId = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("Alt GmbH", 123456).lastInsertRowid;
  db.prepare("INSERT INTO runs (template_id, template_version, customer_id, title, created_at) VALUES (1, 1, ?, 'r', 999)").run(oldId);

  const cols = db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  for (const c of ["central_id", "number", "active", "central_version", "created_at"]) assert.ok(cols.includes(c), c);

  const old = db.prepare("SELECT * FROM customers WHERE id = ?").get(oldId);
  assert.equal(old.name, "Alt GmbH");
  assert.equal(old.created_at, 123456, "bestehender Wert bleibt erhalten, created_at bleibt NOT NULL");
  assert.equal(old.active, 1, "DEFAULT 1 gilt rückwirkend für bestehende Zeilen");

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [], "Fremdschlüssel bleiben nach ADD COLUMN intakt");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE customer_id = ?").get(oldId).n, 1);

  // central_id ist eindeutig, mehrere NULL sind erlaubt.
  db.prepare("INSERT INTO customers (name, central_id, created_at) VALUES ('Dup-Quelle', 'abc-123', 1)").run();
  assert.throws(() => db.prepare("INSERT INTO customers (name, central_id, created_at) VALUES ('Dup-Ziel', 'abc-123', 1)").run());
  db.prepare("INSERT INTO customers (name, created_at) VALUES ('NullA', 1)").run();
  db.prepare("INSERT INTO customers (name, created_at) VALUES ('NullB', 1)").run();

  // Idempotent: ein zweiter migrate()-Lauf verändert nichts mehr.
  assert.equal(migrate(db), LATEST_VERSION);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers").get().n, 4);
});

test("sqliteAdapter.insert() mit defaults schreibt central_id/number UND created_at (NOT NULL ohne eigenen DEFAULT)", () => {
  const db = openDb(":memory:");
  migrate(db);
  const adapter = sqliteAdapter(db, { table: "customers", refs: [], defaults: () => ({ created_at: 555 }) });
  const row = adapter.insert({ name: "Neu GmbH", central_id: "abc-123", number: "K-1001", active: 1, central_version: 5 });
  assert.equal(row.central_id, "abc-123");
  assert.equal(row.number, "K-1001");
  assert.equal(row.created_at, 555, "defaults liefert die sonst fehlende Pflichtspalte");

  // Ohne defaults würde derselbe Aufruf an der NOT-NULL-Pflicht scheitern.
  const bare = sqliteAdapter(db, { table: "customers", refs: [] });
  assert.throws(() => bare.insert({ name: "Ohne Defaults GmbH", central_id: "xyz-1", active: 1 }));
});

test("Migration v4: schedules/schedule_customers/schedule_runs entstehen, runs bekommt source/schedule_id/ticket_id, Fremdschlüssel bleiben intakt", () => {
  const db = openDb(":memory:");
  migrate(db);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  for (const t of ["schedules", "schedule_customers", "schedule_runs", "automation_rules"]) assert.ok(tables.includes(t), t);

  const runCols = db.prepare("PRAGMA table_info(runs)").all().map((c) => c.name);
  for (const c of ["source", "schedule_id", "ticket_id"]) assert.ok(runCols.includes(c), c);

  const now = Date.now();
  const tplId = db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[]', ?, ?)").run(now, now).lastInsertRowid;
  const custId = db.prepare("INSERT INTO customers (name, created_at) VALUES ('K', ?)").run(now).lastInsertRowid;
  const schedId = db
    .prepare("INSERT INTO schedules (template_id, interval, weekday, day_of_month, assignee, assignee_kind, active, next_run_at, created_by, created_at) VALUES (?, 'monatlich', NULL, 1, '', 'user', 1, ?, 'x', ?)")
    .run(tplId, now, now).lastInsertRowid;
  db.prepare("INSERT INTO schedule_customers (schedule_id, customer_id) VALUES (?, ?)").run(schedId, custId);
  const runId = db
    .prepare("INSERT INTO runs (template_id, template_version, customer_id, title, created_at, source, schedule_id) VALUES (?, 1, ?, 'r', ?, 'schedule', ?)")
    .run(tplId, custId, now, schedId).lastInsertRowid;
  db.prepare("INSERT INTO schedule_runs (schedule_id, customer_id, due_at, run_id, created_at) VALUES (?, ?, ?, ?, ?)").run(schedId, custId, now, runId, now);
  // Zweite Zeile für dieselbe Fälligkeit verletzt den UNIQUE-Index (Protokoll "schon gestartet").
  assert.throws(() => db.prepare("INSERT INTO schedule_runs (schedule_id, customer_id, due_at, created_at) VALUES (?, ?, ?, ?)").run(schedId, custId, now, now));

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

  // Zeitplan löschen: schedule_customers/schedule_runs fallen per CASCADE weg, der Durchlauf selbst
  // bleibt (ON DELETE SET NULL) — ein automatisch gestarteter Durchlauf verschwindet nicht, nur
  // seine Zuordnung zum (jetzt gelöschten) Zeitplan.
  db.prepare("DELETE FROM schedules WHERE id = ?").run(schedId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schedule_customers WHERE schedule_id = ?").get(schedId).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ?").get(schedId).n, 0);
  const run = db.prepare("SELECT schedule_id FROM runs WHERE id = ?").get(runId);
  assert.equal(run.schedule_id, null, "Durchlauf bleibt erhalten, nur die Zeitplan-Zuordnung fällt weg");

  // Idempotent: ein zweiter migrate()-Lauf verändert nichts mehr.
  assert.equal(migrate(db), LATEST_VERSION);
});

test("Migration v6: Gruppen-Zeitpläne bekommen assignee_group, offene Zeitplan-Durchläufe eine Frist, audit_log entsteht", () => {
  const db = openDb(":memory:");
  // Stand v5 herstellen, Daten wie vor der Tiefe-Runde anlegen, dann auf den neuesten Stand heben.
  for (const step of MIGRATIONS.filter((m) => m.version <= 5)) step.up(db);
  db.prepare("INSERT INTO schema_version (version) VALUES (5)").run();
  const now = Date.UTC(2026, 8, 1);
  const tpl = db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[]', ?, ?)").run(now, now).lastInsertRowid;
  const cust = db.prepare("INSERT INTO customers (name, created_at) VALUES ('K', ?)").run(now).lastInsertRowid;
  const groupSched = db
    .prepare("INSERT INTO schedules (template_id, interval, day_of_month, assignee, assignee_kind, active, next_run_at, created_at) VALUES (?, 'monatlich', 1, 'tool-runbooks', 'group', 1, ?, ?)")
    .run(tpl, now, now).lastInsertRowid;
  const userSched = db
    .prepare("INSERT INTO schedules (template_id, interval, day_of_month, assignee, assignee_kind, active, next_run_at, created_at) VALUES (?, 'monatlich', 1, 'mmustermann', 'user', 1, ?, ?)")
    .run(tpl, now, now).lastInsertRowid;
  const mkRun = (sched, assignee, status, completedAt = null) =>
    db
      .prepare("INSERT INTO runs (template_id, template_version, customer_id, title, assignee, status, created_at, completed_at, source, schedule_id) VALUES (?, 1, ?, 'r', ?, ?, ?, ?, 'schedule', ?)")
      .run(tpl, cust, assignee, status, now, completedAt, sched).lastInsertRowid;
  const openGroupRun = mkRun(groupSched, "tool-runbooks", "offen");
  const handedOverRun = mkRun(groupSched, "mmustermann", "in_arbeit");
  const doneUserRun = mkRun(userSched, "mmustermann", "erledigt", now + 5);
  db.prepare("INSERT INTO schedule_runs (schedule_id, customer_id, due_at, run_id, created_at) VALUES (?, ?, ?, ?, ?)").run(groupSched, cust, now, openGroupRun, now);
  db.prepare("INSERT INTO schedule_runs (schedule_id, customer_id, due_at, run_id, created_at) VALUES (?, ?, ?, ?, ?)").run(groupSched, cust, now - 1, handedOverRun, now);
  db.prepare("INSERT INTO schedule_runs (schedule_id, customer_id, due_at, run_id, created_at) VALUES (?, ?, ?, ?, ?)").run(userSched, cust, now, doneUserRun, now);

  assert.equal(migrate(db), LATEST_VERSION);
  const g = db.prepare("SELECT * FROM runs WHERE id = ?").get(openGroupRun);
  assert.equal(g.assignee, "");
  assert.equal(g.assignee_group, "tool-runbooks");
  assert.equal(g.due_at, now + 7 * 86400000, "offener Zeitplan-Durchlauf bekommt die Vorgabe-Frist");
  const h = db.prepare("SELECT * FROM runs WHERE id = ?").get(handedOverRun);
  assert.equal(h.assignee, "mmustermann", "von Hand übernommene Durchläufe bleiben bei der Person");
  assert.equal(h.assignee_group, "");
  const d = db.prepare("SELECT * FROM runs WHERE id = ?").get(doneUserRun);
  assert.equal(d.due_at, null, "erledigte Durchläufe bekommen keine nachträgliche Frist");
  assert.equal(d.first_completed_at, now + 5);
  const s = db.prepare("SELECT due_days, skip_if_open FROM schedules WHERE id = ?").get(groupSched);
  assert.deepEqual({ ...s }, { due_days: 7, skip_if_open: 1 });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(tables.includes("audit_log"));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(migrate(db), LATEST_VERSION);
});

test("getDb legt Datei im Datenverzeichnis an und schaltet Fremdschlüssel ein", () => {
  const db = getDb();
  assert.ok(fs.existsSync(path.join(process.env.RUNBOOKS_DATA_DIR, "runbooks.sqlite")));
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  // Kaskade: Durchlauf löschen entfernt seine Schritte.
  const now = Date.now();
  const t = db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('x', '[]', ?, ?)").run(now, now).lastInsertRowid;
  const r = db.prepare("INSERT INTO runs (template_id, template_version, title, created_at) VALUES (?, 1, 'r', ?)").run(t, now).lastInsertRowid;
  db.prepare("INSERT INTO run_steps (run_id, position, title) VALUES (?, 1, 's')").run(r);
  db.prepare("DELETE FROM runs WHERE id = ?").run(r);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM run_steps").get().n, 0);
});

test("Migration v7: audit_log bekommt customer_id (Altbestand über run_id), ist unveränderlich und geht nur beim Purge mit", () => {
  const db = openDb(":memory:");
  for (const step of MIGRATIONS.filter((m) => m.version <= 6)) step.up(db);
  db.prepare("INSERT INTO schema_version (version) VALUES (6)").run();
  const now = Date.now();
  const tpl = db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[]', ?, ?)").run(now, now).lastInsertRowid;
  const cust = db.prepare("INSERT INTO customers (name, created_at) VALUES ('K', ?)").run(now).lastInsertRowid;
  const other = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Ziel', ?)").run(now).lastInsertRowid;
  const run = db.prepare("INSERT INTO runs (template_id, template_version, customer_id, title, created_at) VALUES (?, 1, ?, 'r', ?)").run(tpl, cust, now).lastInsertRowid;
  const ev = db.prepare("INSERT INTO audit_log (run_id, entity, action, after_json, at) VALUES (?, 'step', 'step_done', '{\"note\":\"Kundendaten\"}', ?)").run(run, now).lastInsertRowid;
  const tplEv = db.prepare("INSERT INTO audit_log (entity, entity_id, action, at) VALUES ('template', ?, 'template_archived', ?)").run(tpl, now).lastInsertRowid;

  assert.equal(migrate(db), LATEST_VERSION);
  assert.equal(db.prepare("SELECT customer_id FROM audit_log WHERE id = ?").get(ev).customer_id, cust);
  assert.throws(() => db.prepare("UPDATE audit_log SET reason = 'x' WHERE id = ?").run(ev), /unveränderlich/);
  assert.throws(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(ev), /endgültigen Löschen/, "aktiver Kunde: kein Löschen");
  assert.throws(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(tplEv), /endgültigen Löschen/, "ohne Kundenbezug: kein Löschen");

  // Zusammenführen hängt nur customer_id um — erlaubt.
  const adapter = withPurgeMarker(db, sqliteAdapter(db, { table: "customers", refs: [["runs", "customer_id"], ["audit_log", "customer_id"]] }));
  adapter.remapRefs(cust, other);
  assert.equal(db.prepare("SELECT customer_id FROM audit_log WHERE id = ?").get(ev).customer_id, other);
  // Re-Audit R3 R-R1: Papierkorb (active = 0) allein erlaubt KEIN Löschen mehr.
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(other);
  assert.throws(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(ev), /endgültigen Löschen/, "Papierkorb: kein Löschen");
  // Endgültiges Löschen (Purge mit Merker) nimmt das Protokoll mit; der Merker bleibt nicht stehen.
  adapter.purge(other);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_purge").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE id = ?").get(ev).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE id = ?").get(tplEv).n, 1);
});

test("Migration v9 (Re-Audit R3 R-R1): sichtbare Nachweise an den Abschlussstand gebunden, sonst ausgeblendet", () => {
  const db = openDb(":memory:");
  for (const step of MIGRATIONS.filter((m) => m.version <= 8)) step.up(db);
  db.prepare("INSERT INTO schema_version (version) VALUES (8)").run();
  const now = Date.now();
  const tpl = db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[]', ?, ?)").run(now, now).lastInsertRowid;
  const cust = db.prepare("INSERT INTO customers (name, created_at) VALUES ('K', ?)").run(now).lastInsertRowid;
  const mkRun = (status) =>
    db.prepare("INSERT INTO runs (template_id, template_version, customer_id, title, created_at, status, portal_visible, portal_ref) VALUES (?, 1, ?, 'Live-Titel', ?, ?, 1, ?)")
      .run(tpl, cust, now, status, `ref-${status}-${Math.random()}`).lastInsertRowid;
  const withSnap = mkRun("erledigt");
  const completion = { sha256: "a".repeat(64), snapshot: { run: { title: "Festgeschrieben", completedAt: now }, steps: [{ position: 1, title: "S1", done: true, doneAt: now, note: "INTERN" }] } };
  db.prepare("INSERT INTO audit_log (run_id, entity, action, after_json, at, customer_id) VALUES (?, 'run', 'run_completed', ?, ?, ?)").run(withSnap, JSON.stringify(completion), now, cust);
  const noSnap = mkRun("erledigt");
  const reopened = mkRun("in_arbeit");

  assert.equal(migrate(db), LATEST_VERSION);
  const a = db.prepare("SELECT * FROM runs WHERE id = ?").get(withSnap);
  assert.equal(a.portal_visible, 1);
  assert.equal(a.portal_sha256, "a".repeat(64));
  assert.equal(a.portal_released_by, "übernommen");
  const view = JSON.parse(a.portal_snapshot);
  assert.equal(view.title, "Festgeschrieben");
  assert.ok(!a.portal_snapshot.includes("INTERN"), "keine Notizen in der Kundensicht");
  assert.equal(db.prepare("SELECT portal_visible FROM runs WHERE id = ?").get(noSnap).portal_visible, 0);
  assert.equal(db.prepare("SELECT portal_visible FROM runs WHERE id = ?").get(reopened).portal_visible, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'run_portal' AND actor = 'system'").get().n, 3);
  // Papierkorb (active = 0) erlaubt kein Löschen des Protokolls, ein fehlender Kunde schon.
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(cust);
  assert.throws(() => db.prepare("DELETE FROM audit_log WHERE customer_id = ?").run(cust), /endgültigen Löschen/);
});
