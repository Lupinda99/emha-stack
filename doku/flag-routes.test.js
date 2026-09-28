"use strict";
// PUT/DELETE /api/rmm/flags: Rechte wie bei der Patch-Notbremse (lib/brake-rights.js). Ohne
// Postgres: Fake-App, Fake-Rechte, Pool-Double (wie patch-brake-route.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { register } = require("./flag-routes");

function setup(rights, existing = null) {
  const routes = {};
  const app = new Proxy({}, { get: (_t, m) => (path, h) => { routes[`${String(m).toUpperCase()} ${path}`] = h; } });
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/^SELECT flag, enabled FROM rmm_feature_flags/.test(sql)) return { rows: existing ? [existing] : [] };
      if (/^SELECT 1 FROM/.test(sql)) return { rows: [{ "?column?": 1 }] };
      if (/count\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 0 }] };
      if (/^\s*INSERT INTO rmm_feature_flags/.test(sql)) return { rows: [{ id: 1, flag: params[0], enabled: params[1] }] };
      if (/^DELETE FROM rmm_feature_flags/.test(sql)) return { rows: [{ flag: existing.flag, scope: "customer", scope_id: 7 }] };
      return { rows: [] };
    },
  };
  const hasPermission = (_req, r) => rights.includes(r);
  const requirePermission = (req, res, r) => { if (hasPermission(req, r)) return true; res.status(403).json({ error: "Dafür fehlt das Recht." }); return false; };
  register(app, { pool, requirePermission, hasPermission, logAudit: async () => {}, currentUser: () => "tester", revokeRemoteForLock: () => {} });
  return { put: routes["PUT /api/rmm/flags"], del: routes["DELETE /api/rmm/flags/:id"], calls };
}
function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
}
const writes = (calls) => calls.filter((c) => /INSERT INTO|DELETE FROM/.test(c.sql)).length;

test("PUT: Notaus lösen ohne „Notaus lösen“ → 403, nichts geschrieben", async () => {
  for (const [flag, rights] of [["patch_rollout", ["rmm.patch.approve"]], ["patch_rollout", ["rmm.flags.edit"]], ["agent_commands", ["rmm.flags.edit"]]]) {
    const { put, calls } = setup(rights);
    const res = mockRes();
    await put({ body: { flag, scope: "customer", scope_id: 7, enabled: true } }, res);
    assert.equal(res.statusCode, 403, `${flag} ${rights.join()}`);
    assert.equal(writes(calls), 0);
  }
});
test("PUT: Patch-Notbremse ziehen mit „Updates freigeben“, andere Notaus nur mit Feature Flags", async () => {
  {
    const { put, calls } = setup(["rmm.patch.approve"]);
    const res = mockRes();
    await put({ body: { flag: "patch_rollout", scope: "customer", scope_id: 7, enabled: false } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(writes(calls), 1);
  }
  {
    const { put, calls } = setup(["rmm.patch.approve"]);
    const res = mockRes();
    await put({ body: { flag: "agent_commands", scope: "customer", scope_id: 7, enabled: false } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(writes(calls), 0);
  }
  {
    const { put } = setup(["rmm.patch.approve", "rmm.notaus.loesen"]);
    const res = mockRes();
    await put({ body: { flag: "patch_rollout", scope: "customer", scope_id: 7, enabled: true } }, res);
    assert.equal(res.statusCode, 200);
  }
});
test("DELETE: AUS-Zeile eines Notaus entfernen (= lösen) ohne „Notaus lösen“ → 403", async () => {
  for (const rights of [["rmm.flags.edit"], ["rmm.patch.approve"]]) {
    const { del, calls } = setup(rights, { flag: "patch_rollout", enabled: false });
    const res = mockRes();
    await del({ params: { id: "5" } }, res);
    assert.equal(res.statusCode, 403, rights.join());
    assert.equal(writes(calls), 0);
  }
  const { del } = setup(["rmm.flags.edit", "rmm.notaus.loesen"], { flag: "patch_rollout", enabled: false });
  const res = mockRes();
  await del({ params: { id: "5" } }, res);
  assert.equal(res.statusCode, 204);
});
