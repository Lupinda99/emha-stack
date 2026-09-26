// attachments-access.test.js — Zugriff auf Anhänge über ihre eigene ID (Härtung 2026-09-26).
//
// Geprüft wird das VERHALTEN der echten Routen aus attachments-routes.js (Fake-app, Pool-Double):
// Anhänge eines Zugangs nur mit doku.secrets (canViewSecrets), Anhänge eines Kunden im Papierkorb
// gar nicht. attachments-routes.test.js prüft dagegen nur, dass server.js secretsOnly verdrahtet.
//
// multer wird durch ein Double ersetzt: der Test läuft so auch im nackten node-Image ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const Module = require("module");

const fakeMulter = () => ({ single: () => (req, res, cb) => cb() });
fakeMulter.diskStorage = () => ({});
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "multer") return fakeMulter;
  return origLoad.call(this, request, ...rest);
};
const { makeAttachmentRoutes } = require("./attachments-routes");

// Kunde 1 lebt, Kunde 2 liegt im Papierkorb. Anhang 10 hängt an Zugang 5 (Kunde 1), Anhang 11 an
// Schrank 6 (Kunde 1), Anhang 12 an Schrank 7 (Kunde 2).
const ATTACHMENTS = {
  10: { id: 10, entity_type: "access_credential", entity_id: 5, filename: "a.png", original_name: "zugang.png" },
  11: { id: 11, entity_type: "rack", entity_id: 6, filename: "b.png", original_name: "schrank.png" },
  12: { id: 12, entity_type: "rack", entity_id: 7, filename: "c.png", original_name: "alt.png" },
};
const OWNERS = { access_credential: { 5: 1 }, rack: { 6: 1, 7: 2 } };

function setup(canViewSecrets) {
  const routes = {};
  const app = {};
  for (const m of ["get", "post", "delete"]) app[m] = (p, h) => (routes[`${m.toUpperCase()} ${p}`] = h);
  const pool = {
    async query(sql, params) {
      if (/FROM attachments WHERE id = \$1/.test(sql)) return { rows: ATTACHMENTS[params[0]] ? [ATTACHMENTS[params[0]]] : [] };
      if (/FROM attachments\s+WHERE entity_type/.test(sql)) return { rows: [] };
      if (/FROM customers WHERE id = \$1 AND deleted_at IS NULL/.test(sql)) return { rows: params[0] === 1 ? [{ "?column?": 1 }] : [] };
      if (/^DELETE FROM attachments/.test(sql)) return { rows: [] };
      throw new Error("unerwartete Abfrage: " + sql);
    },
  };
  const register = makeAttachmentRoutes(app, {
    pool, uploadDir: os.tmpdir(), currentUser: () => "tester", logAudit: async () => {}, customerNameOf: async () => "Kunde",
    canViewSecrets: () => canViewSecrets,
  });
  const lookup = (type) => async (id) => {
    const c = OWNERS[type][Number(id)];
    return c ? { customer_id: c, name: `${type} ${id}` } : null;
  };
  register("access-credentials", "access_credential", lookup("access_credential"), "Zugang", { secretsOnly: true });
  register("racks", "rack", lookup("rack"), "Schrank");
  return routes;
}

function call(routes, key, id) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ code: this.statusCode, body: b }); },
      send(b) { resolve({ code: this.statusCode, body: b }); },
      end() { resolve({ code: this.statusCode }); },
      download(file, name) { resolve({ code: this.statusCode, download: name }); },
    };
    Promise.resolve(routes[key]({ params: { id: String(id) }, header: () => "0" }, res)).catch((e) => resolve({ error: e }));
  });
}

test("Anhang eines Zugangs: Download und Löschen ohne doku.secrets → 403, mit → erlaubt", async () => {
  const without = setup(false);
  assert.equal((await call(without, "GET /api/attachments/:id/download", 10)).code, 403);
  assert.equal((await call(without, "DELETE /api/attachments/:id", 10)).code, 403);
  assert.equal((await call(without, "GET /api/access-credentials/:id/attachments", 5)).code, 403);
  const withSecrets = setup(true);
  assert.equal((await call(withSecrets, "GET /api/attachments/:id/download", 10)).download, "zugang.png");
  assert.equal((await call(withSecrets, "GET /api/access-credentials/:id/attachments", 5)).code, 200);
});

test("Anhang eines gewöhnlichen Datensatzes braucht doku.secrets nicht", async () => {
  assert.equal((await call(setup(false), "GET /api/attachments/:id/download", 11)).download, "schrank.png");
});

test("Anhang eines Kunden im Papierkorb → 404, auch mit allen Rechten", async () => {
  const routes = setup(true);
  assert.equal((await call(routes, "GET /api/attachments/:id/download", 12)).code, 404);
  assert.equal((await call(routes, "DELETE /api/attachments/:id", 12)).code, 404);
});
