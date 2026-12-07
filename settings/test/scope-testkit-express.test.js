// scope-testkit gegen ECHTES express 4 (Sicherheits-Review Kundenkreis, N6/M2).
//
// packages/stack-core hat bewusst keine Abhängigkeiten; sein eigener express-Test entfällt im
// nackten CI-Container. Hier läuft er im Image stack-settings, das express mitbringt — so prüft die
// CI bei jedem Lauf, dass listRoutes die Struktur von Express so liest, wie die Apps sie bauen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const kit = require("@emha/stack-core/scope-testkit");

test("listRoutes mit echtem express: Router, Mount-Parameter, app.route, Middleware an der Wurzel", () => {
  const app = express();
  const r = express.Router();
  r.get("/agents/:id", () => {});
  r.post("/", () => {});
  app.use(express.json());
  app.use("/api/rmm", r);
  app.use("/api/c/:cid", express.Router({ mergeParams: true }).get("/d", () => {}));
  app.route("/api/m").get(() => {}).put(() => {});
  assert.deepEqual(kit.listRoutes(app).map((x) => x.key), ["GET /api/rmm/agents/:id", "POST /api/rmm", "GET /api/c/:cid/d", "GET /api/m", "PUT /api/m"]);
});

test("echtes express: Handler unter eigenem Pfad ohne Route → unresolved (M2), allowMiddleware gibt frei", () => {
  const app = express();
  app.use("/files", (req, res) => res.send("x"));
  app.use("/uploads", express.static(__dirname));
  const api = express.Router();
  api.use("/relay", (req, res) => res.end());
  api.get("/x", () => {});
  app.use("/api", api);
  app.get("/api/me", () => {});
  assert.throws(() => kit.listRoutes(app), /Handler ohne Route/);
  const r = kit.listRoutes(app, { strict: false });
  assert.deepEqual(r.unresolved.map((u) => u.mount), ["/files", "/uploads", "/api/relay"]);
  assert.deepEqual(kit.listRoutes(app, { allowMiddleware: ["/files", "/uploads", "/api/relay"] }).map((x) => x.key), ["GET /api/x", "GET /api/me"]);
});

test("echtes express: RegExp-Mount wird nicht zum Literalpfad (N6)", () => {
  const app = express();
  const r = express.Router();
  r.get("/x", () => {});
  app.use(/^\/re/, r);
  app.use(/^\/dl/, (req, res) => res.end());
  const out = kit.listRoutes(app, { strict: false });
  assert.equal(out.length, 0, "keine Route mit erfundenem Pfad /re/x");
  assert.equal(out.unresolved.length, 2);
  assert.throws(() => kit.listRoutes(app), /nicht auslesbare/);
});
