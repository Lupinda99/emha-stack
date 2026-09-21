const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createStore } = require("../../lib/store");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "share-store-"));
}

test("fresh store starts empty and creates its subdirectories", () => {
  const dir = tmpDir();
  const store = createStore(dir);
  assert.deepEqual(store.loadIndex(), []);
  assert.ok(fs.existsSync(store.FILES_DIR));
  assert.ok(fs.existsSync(store.TMP_DIR));
  assert.ok(fs.existsSync(store.BRANDING_DIR));
});

test("save/load roundtrip preserves shares", () => {
  const store = createStore(tmpDir());
  const share = { id: "s1", kind: "send", token: "tok1", title: "Test", files: [] };
  store.saveIndex([share]);
  const loaded = store.loadIndex();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, "s1");
  assert.equal(loaded[0].token, "tok1");
});

test("migrates a v1 flat-array index.json into v2 shares with one file each", () => {
  const dir = tmpDir();
  const legacy = [
    {
      id: "old1",
      token: "tokA",
      filename: "vertrag.pdf",
      storedName: "stored-1",
      size: 1234,
      mime: "application/pdf",
      uploadedAt: 1000,
      expiresAt: 2000,
      deleteAfterDownload: true,
      downloadCount: 2,
      createdBy: "staff@emha.app",
    },
  ];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(legacy));
  const store = createStore(dir);
  const shares = store.loadIndex();
  assert.equal(shares.length, 1);
  const s = shares[0];
  assert.equal(s.kind, "send");
  assert.equal(s.token, "tokA");
  assert.equal(s.maxDownloads, 1); // deleteAfterDownload:true -> maxDownloads 1
  assert.equal(s.files.length, 1);
  assert.equal(s.files[0].filename, "vertrag.pdf");
  assert.equal(s.files[0].storedName, "stored-1");
  assert.equal(s.files[0].size, 1234);
});

test("mutate serialisiert 20 parallele Index-Aenderungen — kein Eintrag geht verloren", async () => {
  const store = createStore(tmpDir());
  // Jede Mutation wartet asynchron unterschiedlich lange zwischen Laden und Speichern — genau das
  // Fenster, in dem sich Requests frueher gegenseitig ueberschrieben haben.
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      store.mutate(async (shares) => {
        await new Promise((r) => setTimeout(r, (20 - i) % 4));
        shares.push({ id: `s${i}`, kind: "send", token: `tok${i}`, title: `T${i}`, files: [] });
      })
    )
  );
  const ids = store.loadIndex().map((s) => s.id).sort();
  assert.equal(ids.length, 20);
  assert.deepEqual(ids, Array.from({ length: 20 }, (_, i) => `s${i}`).sort());
});

test("mutate liefert das Ergebnis von fn und schreibt bei UNCHANGED nichts", async () => {
  const store = createStore(tmpDir());
  const created = await store.mutate((shares) => {
    shares.push({ id: "a", kind: "send", token: "t", title: "A", files: [] });
    return shares.length;
  });
  assert.equal(created, 1);
  const before = fs.statSync(store.INDEX_PATH).mtimeMs;
  const untouched = await store.mutate((shares) => {
    shares.push({ id: "verworfen" });
    return store.UNCHANGED;
  });
  assert.equal(untouched, undefined);
  assert.equal(fs.statSync(store.INDEX_PATH).mtimeMs, before, "kein Schreibzugriff");
  assert.deepEqual(store.loadIndex().map((s) => s.id), ["a"]);
});

test("ein Fehler in einer Mutation reisst die Warteschlange nicht ab", async () => {
  const store = createStore(tmpDir());
  const failing = store.mutate(() => {
    throw new Error("kaputt");
  });
  const following = store.mutate((shares) => {
    shares.push({ id: "danach", kind: "send", token: "t2", title: "B", files: [] });
  });
  await assert.rejects(failing, /kaputt/);
  await following;
  assert.deepEqual(store.loadIndex().map((s) => s.id), ["danach"]);
});

test("re-saving after migration keeps the new shape stable across a second load", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify([{ id: "x", token: "t", filename: "a.txt", storedName: "s", size: 1, mime: "text/plain", uploadedAt: 1, expiresAt: 9999999999999, downloadCount: 0, createdBy: "a" }]));
  const store = createStore(dir);
  const first = store.loadIndex();
  store.saveIndex(first);
  const second = createStore(dir).loadIndex();
  assert.deepEqual(second, first);
});
