const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-db-"));

const { openDb, migrate, MIGRATIONS, getDb } = require("../lib/db");

test("migrate ist idempotent und schreibt schema_version", () => {
  const db = openDb(":memory:");
  assert.equal(migrate(db), MIGRATIONS[MIGRATIONS.length - 1].version);
  assert.equal(migrate(db), MIGRATIONS[MIGRATIONS.length - 1].version);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_version").get().n, 1);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  for (const t of ["customers", "templates", "template_versions", "runs", "run_steps", "users_seen", "schema_version"]) assert.ok(tables.includes(t), t);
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
