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

test("re-saving after migration keeps the new shape stable across a second load", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify([{ id: "x", token: "t", filename: "a.txt", storedName: "s", size: 1, mime: "text/plain", uploadedAt: 1, expiresAt: 9999999999999, downloadCount: 0, createdBy: "a" }]));
  const store = createStore(dir);
  const first = store.loadIndex();
  store.saveIndex(first);
  const second = createStore(dir).loadIndex();
  assert.deepEqual(second, first);
});
