// Audit E6 (2026-12-02): share löscht die Freigaben endgültig gelöschter Kunden (purgedAt) samt
// Dateien und Logo. Echter Store in einem Wegwerf-Verzeichnis.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("share");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStore } = require("../../lib/store");
const { purgeCustomerShares, safeName } = require("../../lib/customer-purge");
const { createCustomersProxy } = require("../../lib/customersProxy");

function share(id, customerCentralId, files, extra = {}) {
  return { id, kind: "send", token: `t-${id}`, title: id, customerCentralId, files: files.map((n) => ({ id: n, storedName: n })), deletedAt: null, ...extra };
}
const quietLog = () => { const lines = []; return { lines, log: (m) => lines.push(String(m)), error: (m) => lines.push("ERR " + m) }; };

test("löscht nur Freigaben des endgültig gelöschten Kunden (auch im Papierkorb) samt Dateien und Logo", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-purge-"));
  const store = createStore(dir);
  for (const n of ["g1", "g2", "g3", "k1", "f1", "x1"]) fs.writeFileSync(path.join(store.FILES_DIR, n), n);
  fs.writeFileSync(path.join(store.BRANDING_DIR, "logo-g"), "l");
  store.saveIndex([
    share("gone-a", "gone", ["g1", "g2"], { brandingLogo: "logo-g" }),
    share("gone-trash", "gone", ["g3"], { deletedAt: 1 }),
    share("kept", "lebt", ["k1"]),
    share("free", null, ["f1"], { customerName: "Freitext" }),
    share("evil", "gone", ["../index.json"]),
  ]);
  const log = quietLog();
  const r = await purgeCustomerShares({ store, purged: new Set(["gone"]), log });

  assert.deepEqual(store.loadIndex().map((s) => s.id).sort(), ["free", "kept"]);
  for (const n of ["g1", "g2", "g3"]) assert.equal(fs.existsSync(path.join(store.FILES_DIR, n)), false, n);
  assert.equal(fs.existsSync(path.join(store.BRANDING_DIR, "logo-g")), false);
  for (const n of ["k1", "f1", "x1"]) assert.equal(fs.existsSync(path.join(store.FILES_DIR, n)), true, n);
  assert.equal(fs.existsSync(store.INDEX_PATH), true, "Pfad statt Dateiname wird nie gelöscht");
  assert.equal(r.shares, 3);
  assert.equal(r.customers, 1);
  assert.equal(r.files, 4);
  assert.deepEqual(r.removedShareIds.sort(), ["evil", "gone-a", "gone-trash"]);
  assert.ok(log.lines.some((l) => l.includes("Kunden gone entfernt")));
  assert.ok(log.lines.some((l) => l.startsWith("ERR") && l.includes("../index.json")));
});

test("zweiter Lauf und leere Menge: nichts geschrieben, keine Protokollzeile", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-purge-"));
  const store = createStore(dir);
  store.saveIndex([share("kept", "lebt", [])]);
  const before = fs.statSync(store.INDEX_PATH).mtimeMs;
  const log = quietLog();
  assert.equal((await purgeCustomerShares({ store, purged: new Set(), log })).shares, 0);
  assert.equal((await purgeCustomerShares({ store, purged: new Set(["gone"]), log })).shares, 0);
  assert.equal(fs.statSync(store.INDEX_PATH).mtimeMs, before);
  assert.equal(log.lines.length, 0);
});

test("safeName: nur reine Dateinamen", () => {
  assert.equal(safeName("abc"), "abc");
  for (const bad of ["", ".", "..", "../x", "a/b", "a\\b", undefined]) assert.equal(safeName(bad), null);
});

test("purgedIds(): leer ohne erfolgreichen Abruf, sonst gelöschte Kunden samt zusammengeführter Quellen", async () => {
  let mode = "down";
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    cacheMs: 0,
    fetchImpl: async () => {
      if (mode === "down") throw new Error("ECONNREFUSED");
      return { ok: true, json: async () => ({ customers: [{ id: "p", deletedAt: 1, purgedAt: 2 }, { id: "m", mergedInto: "p", deletedAt: 1 }, { id: "t", deletedAt: 1 }, { id: "a" }] }) };
    },
  });
  assert.equal((await proxy.purgedIds(1000)).size, 0);
  mode = "ok";
  assert.deepEqual([...(await proxy.purgedIds(5000))].sort(), ["m", "p"]);
});
