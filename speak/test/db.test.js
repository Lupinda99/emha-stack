const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb, migrateJsonLibrary } = require("../db");
const { BUILTIN_TEMPLATES } = require("../templates-data");

function tmpDbPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-db-")), "speak.db");
}

test("createDb seeds all builtin templates", () => {
  const db = createDb(tmpDbPath());
  const rows = db.prepare("SELECT * FROM templates WHERE builtin = 1").all();
  assert.equal(rows.length, BUILTIN_TEMPLATES.length);
  db.close();
});

test("createDb is idempotent (re-running does not duplicate builtins)", () => {
  const p = tmpDbPath();
  createDb(p).close();
  const db2 = createDb(p);
  const rows = db2.prepare("SELECT * FROM templates WHERE builtin = 1").all();
  assert.equal(rows.length, BUILTIN_TEMPLATES.length);
  db2.close();
});

test("migrateJsonLibrary imports legacy library.json exactly once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-mig-"));
  const jsonPath = path.join(dir, "library.json");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify([
      { id: "abc-1", name: "Alte Ansage", text: "Hallo", engine: "piper", voice: "de_DE-thorsten-high", bitDepth: "16", speed: 1, volume: 1, createdAt: "2026-01-01T00:00:00.000Z", createdBy: "test@example.com" },
    ])
  );
  const db = createDb(path.join(dir, "speak.db"));
  const n1 = migrateJsonLibrary(db, jsonPath);
  assert.equal(n1, 1);
  const rows = db.prepare("SELECT * FROM library").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "abc-1");
  assert.equal(rows[0].preset, "generic");

  const n2 = migrateJsonLibrary(db, jsonPath);
  assert.equal(n2, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM library").get().n, 1);
  db.close();
});

test("migrateJsonLibrary is a no-op when there is no legacy file", () => {
  const db = createDb(tmpDbPath());
  const n = migrateJsonLibrary(db, "/does/not/exist.json");
  assert.equal(n, 0);
  db.close();
});
