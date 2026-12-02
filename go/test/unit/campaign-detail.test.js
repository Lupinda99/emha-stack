"use strict";
// Audit C12 (2026-12-02): das Kampagnendetail lieferte den scrypt-Hash passwortgeschützter Links
// an jedes tool-go-Mitglied. Pool und Kundenproxy gestubbt (kein Postgres im Unit-Test).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..", "..");
function stub(rel, exportsValue) {
  const file = path.resolve(ROOT, rel);
  const m = new Module(file);
  m.filename = file;
  m.loaded = true;
  m.exports = exportsValue;
  require.cache[file] = m;
}

test("GET /api/campaigns/:id: Links ohne password_hash, nur password_set", async () => {
  stub("lib/db.js", {
    pool: {
      async query(sql) {
        if (/FROM campaigns WHERE id/.test(sql)) return { rows: [{ id: 1, name: "c1", customer_central_id: null }] };
        if (/FROM links c/.test(sql)) {
          return { rows: [{ id: 7, short_code: "abc", password_hash: "scrypt:aa:bb", hit_count: 0 }, { id: 8, short_code: "def", password_hash: null, hit_count: 0 }] };
        }
        return { rows: [] };
      },
    },
  });
  stub("lib/customers.js", { sharedCustomersProxy: () => ({ trashedIds: async () => new Set() }) });
  const routes = {};
  const app = { get: (p, h) => (routes[`GET ${p}`] = h), post() {}, put() {}, patch() {}, delete() {} };
  const campaignsPath = path.resolve(ROOT, "routes/campaigns.js");
  delete require.cache[campaignsPath];
  require(campaignsPath).mount(app);
  let body;
  await routes["GET /api/campaigns/:id"]({ params: { id: "1" }, query: {} }, { status() { return this; }, json(b) { body = b; } });
  const [withPw, without] = body.carriers.link.items;
  assert.equal("password_hash" in withPw, false);
  assert.equal(withPw.password_set, true);
  assert.equal("password_hash" in without, false);
  assert.equal(without.password_set, false);
  assert.equal(withPw.short_code, "abc");
  for (const p of ["lib/db.js", "lib/customers.js"]) delete require.cache[path.resolve(ROOT, p)];
  delete require.cache[campaignsPath];
});
