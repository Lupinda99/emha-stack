"use strict";
// POST /api/rmm/patches/brake (Fixrunde 4): Rechte wie beim Notaus, nur noch global. Ohne Postgres:
// Fake-App, Fake-Rechte, Pool-Double.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { register } = require("./rmm/patch-routes");

const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || require("@emha/stack-core/stack-scope").SYSTEM }), ...rest); // Kundenkreis: unbeschränkt (ohne Riegel)
function setup(rights) {
  const routes = {};
  const app = new Proxy({}, { get: (_t, m) => (path, h) => { routes[`${String(m).toUpperCase()} ${path}`] = withScope(h); } });
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/count\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 0 }] };
      return { rows: [] };
    },
  };
  const hasPermission = (_req, r) => rights.includes(r);
  const requirePermission = (req, res, r) => { if (hasPermission(req, r)) return true; res.status(403).json({ error: "Dafür fehlt das Recht." }); return false; };
  register(app, { pool, requirePermission, hasPermission, logAudit: async () => {}, currentUser: () => "tester" });
  return { route: routes["POST /api/rmm/patches/brake"], calls };
}
function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test("Notbremse lösen ohne „Notaus lösen“ → 403, nichts geschrieben", async () => {
  for (const rights of [["rmm.patch.approve"], ["rmm.flags.edit"]]) {
    const { route, calls } = setup(rights);
    const res = mockRes();
    await route({ body: { stop: false } }, res);
    assert.equal(res.statusCode, 403, rights.join());
    assert.equal(calls.length, 0);
  }
});
test("Notbremse ziehen mit Freigabe- ODER Funktionsschalter-Recht, lösen mit „Notaus lösen“", async () => {
  for (const [rights, stop] of [[["rmm.patch.approve"], true], [["rmm.flags.edit"], true], [["rmm.patch.approve", "rmm.notaus.loesen"], false]]) {
    const { route, calls } = setup(rights);
    const res = mockRes();
    await route({ body: { stop } }, res);
    assert.equal(res.statusCode, 200, `${rights.join()} ${stop}`);
    assert.ok(calls.some((c) => /INSERT INTO rmm_feature_flags/.test(c.sql) && c.params[0] === !stop));
  }
  const { route } = setup(["rmm.view"]);
  const res = mockRes();
  await route({ body: { stop: true } }, res);
  assert.equal(res.statusCode, 403);
});
test("Notbremse je Kunde nicht mehr über diese Route (ein Weg: Kunde › RMM-Einstellungen)", async () => {
  const { route, calls } = setup(["rmm.patch.approve", "rmm.notaus.loesen"]);
  const res = mockRes();
  await route({ body: { stop: true, customerId: 7 } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});
