// Patchen – Rechte und Rückgängig ohne Datenbank (Review 3 zum Patch-Commit, 2026-12-21):
// B1 Trennen/Umstecken braucht doku.delete (Sperre aus dem Rumpf UND Route), W1 Abnehmen von Dosen, W2 Dosenliste-CSV
// nur mit doku.export, W3 Rückgängig-Nachweis (signiert, an Stand/Benutzer/Sitzung gebunden), K1/K2/K4.
// Die Fälle mit Datenbank (Papierkorb, fremde Änderung unter Sperre, W4) stehen in rack-patch-db.test.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const gates = require("./lib/permission-gates");
const registerRackPatchRoutes = require("./rack-patch-routes");
const P = require("./public/racks-patch");

const T = registerRackPatchRoutes._test;

test("B1: Sperre aus dem Rumpf – Trennen und Umstecken brauchen doku.delete, Stecken nicht", () => {
  const path = "/api/customers/7/patch";
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "connect", port_a_id: 1, port_b_id: 2 }] }), false);
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "disconnect", id: 5 }] }), true);
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "move", id: 5, from_port_id: 1, to_port_id: 3 }] }), true);
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "connect" }, { op: "disconnect", id: 5 }] }), true, "versteckt in einer Reihe");
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "disconnect", id: 5, undo: true }] }), true, "Client-Schalter zählt nicht");
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [null] }), true, "Unlesbares sicherheitshalber gesperrt");
  // Rückgängig mit Nachweis: die Route entscheidet (siehe unten).
  assert.equal(gates.needsDeletePermission("POST", path, { ops: [{ op: "disconnect", id: 5, undo_token: "x.y" }] }), false);
  assert.equal(gates.needsDeletePermission("POST", "/api/customers/%37/patch", { ops: [{ op: "disconnect", id: 5 }] }), true, "kodiert");
  assert.equal(gates.needsDeletePermission("GET", path, { ops: [{ op: "disconnect", id: 5 }] }), false);
});

test("W1: Abnehmen von Dosen/Strecken (clear) braucht doku.delete, Anlegen nicht", () => {
  const path = "/api/customers/7/outlets";
  assert.equal(gates.needsDeletePermission("PUT", path, { items: [{ port_id: 1, label: "2.01" }] }), false);
  assert.equal(gates.needsDeletePermission("PUT", path, { items: [], clear: [1] }), true);
  assert.equal(gates.needsDeletePermission("PUT", path, { items: [], clear: [] }), false);
});

test("W2: Dosenliste als CSV braucht doku.export", () => {
  assert.equal(gates.needsExportPermission("GET", "/api/customers/3/outlets.csv"), true);
  assert.equal(gates.needsExportPermission("GET", "/api/customers/%33/outlets.csv"), true);
  assert.equal(gates.needsExportPermission("GET", "/api/customers/3/patch"), false, "Patch-Daten bleiben lesbar");
});

test("Middleware reicht den Rumpf an die Sperre durch", () => {
  const asked = [];
  const mw = gates.permissionGates((_req, res, name) => {
    asked.push(name);
    res.status(403).json({});
    return false;
  });
  const res = { status() { return this; }, json() { return this; } };
  let next = false;
  mw({ method: "POST", path: "/api/customers/1/patch", body: { ops: [{ op: "disconnect", id: 9 }] } }, res, () => (next = true));
  assert.deepEqual(asked, ["doku.delete"]);
  assert.equal(next, false);
});

// Route ohne Datenbank: Kunde existiert (pool.query), danach darf ohne Recht nichts mehr passieren.
function routeHarness({ perms }) {
  const routes = {};
  const app = { get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h), put: (p, h) => (routes[`PUT ${p}`] = h) };
  let connected = 0;
  const pool = {
    query: async () => ({ rows: [{ name: "Kunde" }] }),
    connect: async () => {
      connected++;
      throw new Error("darf nicht verbinden");
    },
  };
  registerRackPatchRoutes(app, {
    pool, logAudit: async () => {}, currentUser: () => "anna",
    hasPermission: (_req, p) => perms.includes(p),
    requirePermission: (_req, res, p) => {
      if (perms.includes(p)) return true;
      res.status(403).json({ permission: p });
      return false;
    },
  });
  return { routes, connected: () => connected };
}
const fakeRes = () => {
  const r = { code: 200, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  return r;
};

test("B1: Route lehnt Trennen und Umstecken ohne doku.delete ab, bevor sie die Datenbank anfasst", async () => {
  for (const op of [{ op: "disconnect", id: 5 }, { op: "move", id: 5, from_port_id: 1, to_port_id: 2 }, { op: "disconnect", id: 5, undo: true }]) {
    const h = routeHarness({ perms: ["doku.write"] });
    const res = fakeRes();
    await h.routes["POST /api/customers/:id/patch"]({ params: { id: "3" }, body: { ops: [op] } }, res);
    assert.equal(res.code, 403, JSON.stringify(op));
    assert.equal(res.body.permission, "doku.delete");
    assert.equal(h.connected(), 0);
  }
});

test("B1: ohne übergebene Rechte-Helfer gilt „kein Löschrecht“", async () => {
  const routes = {};
  registerRackPatchRoutes({ get() {}, post: (p, h) => (routes[p] = h), put() {} }, {
    pool: { query: async () => ({ rows: [{ name: "K" }] }), connect: async () => { throw new Error("nein"); } },
    logAudit: async () => {}, currentUser: () => "x",
  });
  const res = fakeRes();
  await routes["/api/customers/:id/patch"]({ params: { id: "1" }, body: { ops: [{ op: "disconnect", id: 2 }] } }, res);
  assert.equal(res.code, 403);
});

test("W3: Rückgängig-Nachweis – gefälscht, verändert oder fremd gilt nicht", () => {
  const conn = { id: 4, port_a_id: 10, port_b_id: 11, vlan: null, cable_type: "Cat6a", speed: "", note: "", trunk: false, tagged_vlans: "", purpose: "", length_cm: 50, cable_color: "blau" };
  assert.equal(T.undoToken("created", conn, "anna", ""), undefined, "ohne Sitzung kein Nachweis");
  const tok = T.undoToken("created", conn, "anna", "sitzung-123");
  const t = T.readUndoToken(tok);
  assert.deepEqual([t.k, t.c, t.a, t.b, t.u, t.s], ["created", 4, 10, 11, "anna", "sitzung-123"]);
  assert.equal(t.h, T.connState(conn));
  // Inhalt ändern (anderer Benutzer) → Unterschrift passt nicht mehr.
  const [data, mac] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, "base64url").toString()), u: "bert" })).toString("base64url");
  assert.equal(T.readUndoToken(`${forged}.${mac}`), null);
  assert.equal(T.readUndoToken("kaputt"), null);
  assert.equal(T.readUndoToken(""), null);
  // Fremde Änderung an Feldern oder Enden ändert den Stand.
  assert.notEqual(T.connState({ ...conn, note: "umgebaut" }), t.h);
  assert.notEqual(T.connState({ ...conn, vlan: 20 }), t.h);
  assert.notEqual(T.connState({ ...conn, port_b_id: 12 }), t.h);
});

test("K1/K4: Kennungen und VLAN streng", () => {
  assert.equal(T.intOf("12"), 12);
  assert.equal(T.intOf(12), 12);
  assert.equal(T.intOf("12abc"), null);
  assert.equal(T.intOf("2147483648"), null, "über INTEGER");
  assert.equal(T.intOf(2147483647), 2147483647);
  assert.equal(T.intOf(0), null);
  assert.match(P.outletFieldsFrom({ label: "x", location_id: 2147483648 }).error, /Standort/);
});

test("K1: VLAN im Patch-Modus wie beim Verbinden per Dialog (kein „12abc“ → 12)", async () => {
  const h = routeHarness({ perms: ["doku.write", "doku.delete"] });
  const res = fakeRes();
  await h.routes["POST /api/customers/:id/patch"]({ params: { id: "3" }, body: { ops: [{ op: "connect", port_a_id: 1, port_b_id: 2, vlan: "12abc" }] } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /VLAN/);
  assert.equal(h.connected(), 0);
});

test("K2: CSV entschärft auch führendes Tab und Zeilenende", () => {
  assert.equal(P.csvCell("\t=1+1"), `"'\t=1+1"`);
  assert.equal(P.csvCell("\r=1+1"), `"'\r=1+1"`);
});
