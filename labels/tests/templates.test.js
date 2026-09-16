const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createTemplateStore } = require("../lib/templates");

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-templates-test-"));
  return createTemplateStore(path.join(dir, "templates.json"));
}

test("list() on a store with no file yet returns an empty array", () => {
  const store = tempStore();
  assert.deepEqual(store.list(), []);
});

test("save() creates a record with a generated id and timestamp", () => {
  const store = tempStore();
  const record = store.save({ name: "Kunde AG", type: "asset", formatId: "avery-l7160" });
  assert.ok(record.id);
  assert.ok(record.createdAt);
  assert.equal(record.name, "Kunde AG");
  assert.equal(record.codeType, "qr"); // default
  assert.equal(record.blackWhite, false); // default
});

test("list() never includes logo bytes, only a hasLogo flag", () => {
  const store = tempStore();
  store.save({ name: "Mit Logo", type: "asset", formatId: "x", logoBase64: "AAAA", logoMime: "image/png" });
  const [entry] = store.list();
  assert.equal(entry.hasLogo, true);
  assert.equal(entry.logoBase64, undefined);
});

test("get() returns the full record including logo bytes", () => {
  const store = tempStore();
  const saved = store.save({ name: "Mit Logo", type: "asset", formatId: "x", logoBase64: "AAAA", logoMime: "image/png" });
  const fetched = store.get(saved.id);
  assert.equal(fetched.logoBase64, "AAAA");
  assert.equal(fetched.logoMime, "image/png");
});

test("get() returns null for an unknown id", () => {
  assert.equal(tempStore().get("does-not-exist"), null);
});

test("remove() deletes the record and returns true, false if not found", () => {
  const store = tempStore();
  const saved = store.save({ name: "X", type: "text", formatId: "y" });
  assert.equal(store.remove(saved.id), true);
  assert.equal(store.get(saved.id), null);
  assert.equal(store.remove(saved.id), false);
});

test("duplicate() copies a template under a new id with a (Kopie) suffix", () => {
  const store = tempStore();
  const saved = store.save({ name: "Original", type: "asset", formatId: "x" });
  const copy = store.duplicate(saved.id);
  assert.notEqual(copy.id, saved.id);
  assert.equal(copy.name, "Original (Kopie)");
  assert.equal(store.list().length, 2);
});

test("duplicate() of an unknown id returns null", () => {
  assert.equal(tempStore().duplicate("does-not-exist"), null);
});

test("data survives across a fresh store instance pointed at the same file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-templates-test-"));
  const filePath = path.join(dir, "templates.json");
  createTemplateStore(filePath).save({ name: "Persisted", type: "text", formatId: "x" });
  const reopened = createTemplateStore(filePath);
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.list()[0].name, "Persisted");
});

test("save() falls back to a default name and clamps an overlong one", () => {
  const store = tempStore();
  const noName = store.save({ type: "text", formatId: "x" });
  assert.equal(noName.name, "Unbenannte Vorlage");
  const longName = store.save({ name: "x".repeat(200), type: "text", formatId: "x" });
  assert.equal(longName.name.length, 120);
});
