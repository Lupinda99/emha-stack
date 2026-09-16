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
