const test = require("node:test");
const assert = require("node:assert/strict");
const { isEnabled, setEnabled, recordEntry, decryptEntry, removeEntry, clearAll, loadList, MAX_ENTRIES } = require("../public/lib/history.js");

function fakeStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("history is disabled by default and recording is a no-op", async () => {
  const store = fakeStore();
  assert.equal(isEnabled(store), false);
  await recordEntry(store, { mode: "random", value: "geheim1234", entropyBits: 60 });
  assert.deepEqual(loadList(store), []);
});

test("enabling history lets entries be recorded and decrypted", async () => {
  const store = fakeStore();
  setEnabled(store, true);
  assert.equal(isEnabled(store), true);
  await recordEntry(store, { mode: "random", value: "s3hr-geheim!", entropyBits: 70 });
  const list = loadList(store);
  assert.equal(list.length, 1);
  assert.equal(list[0].mode, "random");
  assert.ok(!list[0].ciphertext.includes("geheim"), "ciphertext darf den Klartext nicht enthalten");
  const decrypted = await decryptEntry(store, list[0].id);
  assert.equal(decrypted, "s3hr-geheim!");
});

test("disabling history clears any stored entries", async () => {
  const store = fakeStore();
  setEnabled(store, true);
  await recordEntry(store, { mode: "random", value: "abc", entropyBits: 10 });
  assert.equal(loadList(store).length, 1);
  setEnabled(store, false);
  assert.deepEqual(loadList(store), []);
});

test("removeEntry deletes only the targeted entry", async () => {
  const store = fakeStore();
  setEnabled(store, true);
  await recordEntry(store, { mode: "random", value: "one", entropyBits: 10 });
  await recordEntry(store, { mode: "random", value: "two", entropyBits: 10 });
  const [newest, oldest] = loadList(store);
  removeEntry(store, oldest.id);
  const remaining = loadList(store);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, newest.id);
});

test("the list is capped at MAX_ENTRIES, dropping the oldest", async () => {
  const store = fakeStore();
  setEnabled(store, true);
  for (let i = 0; i < MAX_ENTRIES + 5; i++) {
    await recordEntry(store, { mode: "random", value: `value-${i}`, entropyBits: 10 });
  }
  const list = loadList(store);
  assert.equal(list.length, MAX_ENTRIES);
  const newest = await decryptEntry(store, list[0].id);
  assert.equal(newest, `value-${MAX_ENTRIES + 4}`);
});

test("clearAll removes the list and the encryption key", async () => {
  const store = fakeStore();
  setEnabled(store, true);
  await recordEntry(store, { mode: "random", value: "abc", entropyBits: 10 });
  clearAll(store);
  assert.deepEqual(loadList(store), []);
});

// Audit E8 (2026-12-02): Verlauf je Konto, nicht je Browserprofil.
test("bindOwner: zweites Konto im selben Browser sieht den Verlauf des ersten nicht", async () => {
  const { bindOwner } = require("../public/lib/history.js");
  const store = fakeStore();
  setEnabled(store, true);
  await recordEntry(store, { mode: "random", value: "von-alice-123", entropyBits: 60 });
  assert.equal(bindOwner(store, "uid-alice"), false, "Altbestand geht an das erste Konto");
  assert.equal(loadList(store).length, 1);
  assert.equal(bindOwner(store, "uid-alice"), false);
  assert.equal(loadList(store).length, 1);
  assert.equal(bindOwner(store, "uid-bob"), true);
  assert.deepEqual(loadList(store), []);
  assert.equal(store.getItem("pass_history_key"), null, "Schlüssel weg");
  assert.equal(isEnabled(store), false);
  assert.equal(bindOwner(store, ""), false, "ohne uid nichts ändern");
});

test("server.js: /api/me liefert die uid, app.js bindet den Verlauf vor dem ersten Anzeigen", () => {
  const fs = require("fs");
  const path = require("path");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /res\.json\(\{ name: u\.name, email: u\.email, uid: u\.uid,/);
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /async function init\(\) \{\s*await bindHistoryOwner\(\);\s*render\(\);/);
});
