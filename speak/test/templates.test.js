const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const { listTemplates, createTemplate, deleteTemplate } = require("../templates");
const { BUILTIN_TEMPLATES } = require("../templates-data");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-tpl-")), "speak.db"));
}

test("listTemplates includes all seeded builtins plus any custom ones", () => {
  const db = freshDb();
  createTemplate(db, { category: "Begrüßung", name: "Eigene Vorlage", body: "Hallo {Firma}" });
  const rows = listTemplates(db);
  assert.equal(rows.length, BUILTIN_TEMPLATES.length + 1);
  assert.ok(rows.some((r) => r.name === "Eigene Vorlage" && r.builtin === 0));
});

test("createTemplate rejects unknown category, empty name/body", () => {
  const db = freshDb();
  assert.throws(() => createTemplate(db, { category: "Nicht existent", name: "x", body: "y" }), /BAD_INPUT|Kategorie/);
  assert.throws(() => createTemplate(db, { category: "Begrüßung", name: "", body: "y" }), /BAD_INPUT|Name/);
  assert.throws(() => createTemplate(db, { category: "Begrüßung", name: "x", body: "" }), /BAD_INPUT|Text/);
});

test("deleteTemplate removes a custom template", () => {
  const db = freshDb();
  const t = createTemplate(db, { category: "Mailbox", name: "Eigene Mailbox", body: "Hallo" });
  assert.ok(deleteTemplate(db, t.id));
  assert.ok(!listTemplates(db).some((r) => r.id === t.id));
});

test("deleteTemplate refuses to delete builtin templates", () => {
  const db = freshDb();
  const builtin = listTemplates(db).find((r) => r.builtin === 1);
  assert.throws(() => deleteTemplate(db, builtin.id), /FORBIDDEN|nicht gelöscht/);
  assert.ok(listTemplates(db).some((r) => r.id === builtin.id));
});

test("deleteTemplate on unknown id returns false", () => {
  const db = freshDb();
  assert.equal(deleteTemplate(db, "does-not-exist"), false);
});
