// Favoriten, „Zuletzt besucht" und Einstellungen je Benutzer (Ninja-Rahmen Welle 1, 2026-09-30):
// Validierung, Auflösung, Benutzertrennung und Routen — ohne Postgres (Speicher im RAM), dazu eine
// Prüfung, dass jede SQL-Anweisung der Datenschicht auf den eigenen user_key filtert. Das echte SQL
// läuft in user-nav-db.test.js (TEST_DB=1).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test".
// Die Routentests laufen deshalb zusätzlich im stack-doku-Schritt (scripts/ci.sh); hier ohne express nur die reinen Funktionen.
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP_ROUTES = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";
const nav = require("./user-nav-routes");

// --- reine Funktionen ---------------------------------------------------------------------------
test("parseRef: Kunde und Gerät, der Rest wird abgelehnt", () => {
  assert.deepEqual(nav.parseRef("customer", "33"), { ok: true, kind: "customer", ref: "33", customerId: 33, deviceKey: null, deviceType: null, deviceId: null });
  assert.deepEqual(nav.parseRef("customer", 33), { ok: true, kind: "customer", ref: "33", customerId: 33, deviceKey: null, deviceType: null, deviceId: null });
  assert.deepEqual(nav.parseRef("device", "33:513"), { ok: true, kind: "device", ref: "33:513", customerId: 33, deviceKey: "513", deviceType: "general", deviceId: 513 });
  // Agent ohne Gerät: der heutige Routenschlüssel agent-<id> gilt; die Kurzform a<id> wird angenommen und vereinheitlicht
  assert.deepEqual(nav.parseRef("device", "33:agent-12"), { ok: true, kind: "device", ref: "33:agent-12", customerId: 33, deviceKey: "agent-12", deviceType: "agent", deviceId: 12 });
  assert.equal(nav.parseRef("device", "33:a12").ref, "33:agent-12");
  assert.equal(nav.parseRef("device", "33:r7").deviceType, "rack");
  assert.equal(nav.parseRef("device", "33:513").deviceType, "general");
  assert.equal(nav.parseRef("device", "33:r7").ref, "33:r7");
  for (const [kind, ref] of [
    ["customer", ""], ["customer", "0"], ["customer", "-1"], ["customer", "1.5"], ["customer", "abc"], ["customer", "1234567890"],
    ["customer", "33:1"], ["device", "33"], ["device", "513"], ["device", "33:"], ["device", ":513"], ["device", "33:x1"],
    ["device", "33:a"], ["device", "33:agent-"], ["device", "33:agent-0"], ["device", "33:agentx1"], ["device", "33:513:2"], ["device", "0:5"], ["device", "33:0"], ["device", "33:a0"],
    ["folder", "1"], [undefined, "1"], ["customer", undefined], ["customer", null], ["customer", {}], ["device", ["33:1"]],
    ["customer", "1; DROP TABLE customers"], ["device", "33:1' OR '1'='1"],
  ]) {
    const r = nav.parseRef(kind, ref);
    assert.equal(r.ok, false, `${kind} ${JSON.stringify(ref)}`);
    assert.ok(r.error);
  }
});

test("parseRef: Schrank und Raum tragen nur ihre eigene ID (der Kunde kommt beim Auflösen)", () => {
  assert.deepEqual(nav.parseRef("rack", "32"), { ok: true, kind: "rack", ref: "32", customerId: null, placeId: 32 });
  assert.deepEqual(nav.parseRef("room", 3), { ok: true, kind: "room", ref: "3", customerId: null, placeId: 3 });
  for (const [kind, ref] of [["rack", ""], ["rack", "0"], ["rack", "1:32"], ["rack", "abc"], ["room", "-1"], ["schrank", "32"]]) assert.equal(nav.parseRef(kind, ref).ok, false, `${kind} ${ref}`);
});

test("Schrank und Raum: aufgelöst mit Kunde und Adresse; Papierkorb und fremder Kundenkreis fehlen", async () => {
  const s = memoryStore();
  const rows = [{ kind: "rack", ref: "32" }, { kind: "room", ref: "3" }, { kind: "rack", ref: "33" }, { kind: "rack", ref: "99" }, { kind: "customer", ref: "2" }];
  const all = await nav.resolveItems(s, rows, { canRmm: true });
  assert.deepEqual(all, [
    { kind: "rack", ref: "32", label: "Verteiler 1", customerId: 1, customerName: "Musterbau GmbH", sub: "Musterbau GmbH", href: "#/schrank/32" },
    { kind: "room", ref: "3", label: "Serverraum", customerId: 1, customerName: "Musterbau GmbH", sub: "Musterbau GmbH", href: "#/raum/3" },
    { kind: "customer", ref: "2", label: "Kanzlei Muster", customerId: 2, customerName: "Kanzlei Muster", sub: "K-1002", href: "#/kunden/2" },
  ]);
  // Kundenkreis: ein alter Favorit nennt keinen Schrank eines Kunden, den der Benutzer nicht mehr sehen darf.
  const scoped = await nav.resolveItems(s, rows, { canRmm: true, scope: { has: (id) => id === 2 } });
  assert.deepEqual(scoped.map((i) => i.kind), ["customer"]);
  // Reihenfolge der Favoriten: Kunden, Geräte, Schränke, Räume.
  assert.deepEqual(nav.sortFavorites([all[1], all[0], { kind: "device", label: "Z", ref: "1:1" }, all[2]]).map((i) => i.kind), ["customer", "device", "rack", "room"]);
});

test("validatePref: feste Liste, höchstens 4 KB, Form je Schlüssel", () => {
  assert.equal(nav.validatePref("gibt-es-nicht", true).ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", undefined).ok, false);
  assert.deepEqual(nav.validatePref("work-side-collapsed", true), { ok: true, value: { collapsed: true } });
  assert.deepEqual(nav.validatePref("work-side-collapsed", { collapsed: false, groups: { fav: true, rec: false } }),
    { ok: true, value: { collapsed: false, groups: { fav: true, rec: false } } });
  assert.equal(nav.validatePref("work-side-collapsed", "ja").ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", { collapsed: "ja" }).ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", { groups: { fav: 1 } }).ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", { groups: { xyz: true } }).ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", { fremd: 1 }).ok, false);
  assert.equal(nav.validatePref("device-table-columns", ["name", "typ", "ip"]).ok, true);
  assert.equal(nav.validatePref("device-table-columns", { columns: ["name"], sort: "urgency" }).ok, true);
  assert.equal(nav.validatePref("device-table-columns", "name").ok, false);
  assert.equal(nav.validatePref("device-table-columns", 5).ok, false);
  assert.equal(nav.validatePref("device-table-columns", null).ok, false);
  assert.equal(nav.validatePref("device-table-columns", new Array(101).fill("a")).ok, false);
  // 4 KB: genau am Rand geht, ein Byte mehr nicht (Umlaute zählen als Bytes)
  const fits = ["x".repeat(4096 - 4)];
  assert.equal(Buffer.byteLength(JSON.stringify(fits)), 4096);
  assert.equal(nav.validatePref("device-table-columns", fits).ok, true);
  assert.equal(nav.validatePref("device-table-columns", ["x".repeat(4096 - 3)]).ok, false);
  assert.equal(nav.validatePref("device-table-columns", ["ä".repeat(2047)]).ok, false);
  // Gemessen wird der Text, den Postgres aus jsonb macht (Leerzeichen nach „,"): 100 Einträge à 36 Zeichen sind
  // kompakt 3901, als jsonb-Text 4000 Byte — 100 à 37 sind kompakt 4001 (unter 4096), als jsonb-Text 4100 (drüber).
  assert.equal(nav.validatePref("device-table-columns", new Array(100).fill("x".repeat(36))).ok, true);
  assert.equal(nav.validatePref("device-table-columns", new Array(100).fill("x".repeat(37))).ok, false);
  assert.equal(nav.validatePref("device-table-columns", { columns: ["a", "b"] }).ok, true);
  // nicht speicherbar in jsonb: U+0000, Exponentenschreibweise
  assert.equal(nav.validatePref("device-table-columns", ["a\u0000b"]).ok, false);
  assert.equal(nav.validatePref("device-table-columns", { "a\u0000": 1 }).ok, false);
  assert.equal(nav.validatePref("device-table-columns", [1e21]).ok, false);
  assert.equal(nav.validatePref("device-table-columns", [1.5, -2, 0]).ok, true);
});

test("jsonbText: Text wie value::text in Postgres (Leerzeichen nach : und ,)", () => {
  assert.equal(nav.jsonbText({ a: 1, b: [1, 2, { c: null }], d: "x,y", e: true }), '{"a": 1, "b": [1, 2, {"c": null}], "d": "x,y", "e": true}');
  assert.equal(nav.jsonbText([]), "[]");
  assert.equal(nav.jsonbText({}), "{}");
  assert.equal(nav.jsonbText("ä\"q"), '"ä\\"q"');
  assert.equal(nav.jsonbText(undefined), null);
  assert.equal(nav.jsonbText(NaN), null);
});

test("userKeyOf: klein geschrieben, ohne Kopf kein Benutzer", () => {
  const of = (u) => nav.userKeyOf(() => u, {});
  assert.equal(of("Anna@Example.COM"), "anna@example.com");
  assert.equal(of("  anna "), "anna");
  assert.equal(of("unbekannt"), "");
  assert.equal(of(""), "");
  assert.equal(of(undefined), "");
});

test("isUserNavPath: nur die drei persönlichen Bereiche (für die Schreibsperre)", () => {
  for (const p of ["/api/me/favorites", "/api/me/favorites/device/33:1", "/api/me/recent", "/api/me/prefs/work-side-collapsed"]) assert.equal(nav.isUserNavPath(p), true, p);
  for (const p of ["/api/me", "/api/me/", "/api/me/favorites-x", "/api/customers", "/api/me/other", "/api/rmm/me/favorites", ""]) assert.equal(nav.isUserNavPath(p), false, p);
});

test("sortFavorites: Kunden zuerst, dann Geräte, je nach Name", () => {
  const items = [
    { kind: "device", ref: "1:2", label: "b-server" }, { kind: "customer", ref: "9", label: "Zahnarzt" },
    { kind: "device", ref: "1:1", label: "A-PC" }, { kind: "customer", ref: "2", label: "Ärzte" }, { kind: "customer", ref: "3", label: "Bau" },
  ];
  assert.deepEqual(nav.sortFavorites(items).map((i) => i.label), ["Ärzte", "Bau", "Zahnarzt", "A-PC", "b-server"]);
});

// --- Datenschicht: jede Anweisung auf user_* filtert auf den eigenen Benutzer ---------------------------
test("createStore: jede SQL-Anweisung auf user_* trägt user_key = $1 mit dem Benutzer als erstem Parameter", async () => {
  const seen = [];
  const pool = { query: async (sql, params) => { seen.push({ sql: sql.replace(/\s+/g, " "), params }); return { rows: [{ n: 0, has: false, value: null }] }; } };
  const store = nav.createStore(pool);
  await store.listFavorites("anna");
  await store.favoriteState("anna", "customer", "1");
  await store.addFavorite("anna", "customer", "1");
  await store.removeFavorite("anna", "customer", "1");
  await store.listRecent("anna");
  await store.touchRecent("anna", "customer", "1");
  await store.getPref("anna", "work-side-collapsed");
  await store.setPref("anna", "work-side-collapsed", { collapsed: true });
  const userStatements = seen.filter((s) => /user_(favorites|recent|prefs)/.test(s.sql));
  assert.equal(userStatements.length, 9); // touchRecent = Upsert + Aufräumen
  for (const s of userStatements) {
    assert.equal(s.params[0], "anna", s.sql);
    if (/^(SELECT|DELETE)/i.test(s.sql)) assert.match(s.sql, /user_key = \$1/, s.sql);
    else assert.match(s.sql, /VALUES \(\$1, \$2/, s.sql); // INSERT: user_key ist der erste Wert
  }
  // das Aufräumen des Verlaufs sortiert und begrenzt ebenfalls je Benutzer
  const trim = userStatements.find((s) => /^DELETE FROM user_recent/.test(s.sql));
  assert.equal((trim.sql.match(/user_key = \$1/g) || []).length, 2);
  assert.deepEqual(trim.params, ["anna", nav.RECENT_MAX]);
  // Einstellungen werden als JSON-Text geschrieben
  assert.equal(userStatements.find((s) => /INTO user_prefs/.test(s.sql)).params[2], '{"collapsed":true}');
});

// --- Routen mit Speicher im RAM -------------------------------------------------------------------
function memoryStore() {
  const data = {
    customers: [{ id: 1, name: "Musterbau GmbH", number: "K-1001" }, { id: 2, name: "Kanzlei Muster", number: "K-1002" }, { id: 3, name: "Papierkorb GmbH", number: "" }],
    trashed: new Set([3]),
    general: [{ id: 10, customer_id: 1, name: "SRV-FILE01", type: "server" }, { id: 11, customer_id: 2, name: "PC-KANZLEI", type: "pc" }],
    agents: [{ id: 5, customer_id: 1, name: "DESKTOP-NEU", linked: false, status: "active" }, { id: 6, customer_id: 1, name: "ALT", linked: false, status: "revoked" }, { id: 7, customer_id: 1, name: "VERKNÜPFT", linked: true, status: "active" }],
    rack: [{ id: 20, customer_id: 1, name: "SW-CORE", type: "switch" }],
    racks: [{ id: 32, customer_id: 1, name: "Verteiler 1" }, { id: 33, customer_id: 3, name: "im Papierkorb" }],
    rooms: [{ id: 3, customer_id: 1, name: "Serverraum" }],
  };
  const favs = [], recent = [], prefs = new Map();
  let clock = 0;
  return {
    data, favs, recent, prefs,
    async listFavorites(u) { return favs.filter((f) => f.u === u).map(({ kind, ref }) => ({ kind, ref })); },
    async favoriteState(u, kind, ref) { const mine = favs.filter((f) => f.u === u); return { count: mine.length, has: mine.some((f) => f.kind === kind && f.ref === ref) }; },
    async addFavorite(u, kind, ref) { if (!favs.some((f) => f.u === u && f.kind === kind && f.ref === ref)) favs.push({ u, kind, ref }); },
    async removeFavorite(u, kind, ref) { const i = favs.findIndex((f) => f.u === u && f.kind === kind && f.ref === ref); if (i >= 0) favs.splice(i, 1); },
    async listRecent(u) { return recent.filter((r) => r.u === u).sort((a, b) => b.at - a.at).slice(0, nav.RECENT_MAX).map(({ kind, ref }) => ({ kind, ref })); },
    async touchRecent(u, kind, ref) {
      const e = recent.find((r) => r.u === u && r.kind === kind && r.ref === ref);
      if (e) e.at = ++clock; else recent.push({ u, kind, ref, at: ++clock });
      const mine = recent.filter((r) => r.u === u).sort((a, b) => b.at - a.at);
      for (const old of mine.slice(nav.RECENT_MAX)) recent.splice(recent.indexOf(old), 1);
    },
    async getPref(u, key) { return prefs.has(`${u}|${key}`) ? prefs.get(`${u}|${key}`) : null; },
    async setPref(u, key, value) { prefs.set(`${u}|${key}`, JSON.parse(JSON.stringify(value))); },
    async findCustomers(ids) { return data.customers.filter((c) => ids.includes(c.id) && !data.trashed.has(c.id)); },
    async findGeneralDevices(ids) { return data.general.filter((d) => ids.includes(d.id)); },
    async findAgents(ids) { return data.agents.filter((a) => ids.includes(a.id) && !a.linked && !["revoked", "disabled"].includes(a.status)).map((a) => ({ id: a.id, customer_id: a.customer_id, name: a.name })); },
    async findRackDevices(ids) { return data.rack.filter((d) => ids.includes(d.id)); },
    async findRacks(ids) { return data.racks.filter((d) => ids.includes(d.id)); },
    async findRooms(ids) { return data.rooms.filter((d) => ids.includes(d.id)); },
  };
}

let server, base, store, rmmAllowed = true;
before(async () => {
  if (!express) return;
  store = memoryStore();
  const app = express();
  app.use(express.json());
  ["get", "post", "put", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) =>
      original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
  });
  nav.register(app, {
    pool: null, store,
    currentUser: (req) => req.get("x-test-user") || "unbekannt",
    hasPermission: (req, name) => name === "rmm.view" && rmmAllowed,
  });
  app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });

async function call(user, method, url, body) {
  const headers = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const labels = (r) => r.body.items.map((i) => `${i.kind}:${i.ref}=${i.label}`);

test("ohne Benutzerkopf: 401 auf jeder Route", { skip: SKIP_ROUTES }, async () => {
  for (const [m, u, b] of [["GET", "/api/me/favorites"], ["POST", "/api/me/favorites", { kind: "customer", ref: "1" }], ["DELETE", "/api/me/favorites/customer/1"],
    ["GET", "/api/me/recent"], ["POST", "/api/me/recent", { kind: "customer", ref: "1" }], ["GET", "/api/me/prefs/work-side-collapsed"], ["PUT", "/api/me/prefs/work-side-collapsed", { value: true }]]) {
    assert.equal((await call(null, m, u, b)).status, 401, `${m} ${u}`);
  }
});

test("Favoriten: setzen, doppelt setzen, lesen mit Namen und Adresse, entfernen (idempotent)", { skip: SKIP_ROUTES }, async () => {
  assert.deepEqual((await call("anna@example.com", "GET", "/api/me/favorites")).body, { items: [] });
  let r = await call("anna@example.com", "POST", "/api/me/favorites", { kind: "device", ref: "1:10" });
  assert.equal(r.status, 200);
  r = await call("anna@example.com", "POST", "/api/me/favorites", { kind: "customer", ref: "2" });
  r = await call("anna@example.com", "POST", "/api/me/favorites", { kind: "customer", ref: "2" }); // doppelt
  assert.equal(r.status, 200);
  assert.deepEqual(labels(r), ["customer:2=Kanzlei Muster", "device:1:10=SRV-FILE01"]);
  const dev = r.body.items.find((i) => i.kind === "device");
  assert.deepEqual(dev, { kind: "device", ref: "1:10", label: "SRV-FILE01", customerId: 1, customerName: "Musterbau GmbH", sub: "Musterbau GmbH", type: "server", href: "#/kunden/1/geraete/10" });
  const cust = r.body.items.find((i) => i.kind === "customer");
  assert.deepEqual(cust, { kind: "customer", ref: "2", label: "Kanzlei Muster", customerId: 2, customerName: "Kanzlei Muster", sub: "K-1002", href: "#/kunden/2" });
  // der Benutzername ist groß-/kleinschreibungsunabhängig
  assert.equal((await call("ANNA@example.com", "GET", "/api/me/favorites")).body.items.length, 2);
  r = await call("anna@example.com", "DELETE", "/api/me/favorites/device/1%3A10");
  assert.equal(r.status, 200);
  assert.deepEqual(labels(r), ["customer:2=Kanzlei Muster"]);
  assert.equal((await call("anna@example.com", "DELETE", "/api/me/favorites/device/1:10")).status, 200); // schon weg
  await call("anna@example.com", "DELETE", "/api/me/favorites/customer/2");
});

test("Favoriten: Ablehnung vor dem Speichern (400), unbekanntes Ziel (404), Papierkorb (404)", { skip: SKIP_ROUTES }, async () => {
  const before = store.favs.length;
  for (const body of [{}, { kind: "folder", ref: "1" }, { kind: "customer" }, { kind: "customer", ref: "x" }, { kind: "device", ref: "1" }, { kind: "device", ref: "1:x9" }]) {
    assert.equal((await call("anna@example.com", "POST", "/api/me/favorites", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call("anna@example.com", "DELETE", "/api/me/favorites/folder/1")).status, 400);
  assert.equal((await call("anna@example.com", "POST", "/api/me/favorites", { kind: "customer", ref: "99" })).status, 404);
  assert.equal((await call("anna@example.com", "POST", "/api/me/favorites", { kind: "customer", ref: "3" })).status, 404); // Papierkorb
  assert.equal((await call("anna@example.com", "POST", "/api/me/favorites", { kind: "device", ref: "1:11" })).status, 404); // Gerät gehört Kunde 2
  assert.equal((await call("anna@example.com", "POST", "/api/me/favorites", { kind: "device", ref: "1:999" })).status, 404);
  assert.equal(store.favs.length, before, "nichts gespeichert");
});

test("Favoriten: Agent ohne Gerät (agent-<id> und Kurzform a<id>), Schrankgerät; gesperrte und verknüpfte Agenten fehlen", { skip: SKIP_ROUTES }, async () => {
  const u = "bert@example.com";
  assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: "1:agent-5" })).status, 200);
  assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: "1:r20" })).status, 200);
  assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: "1:agent-6" })).status, 404); // gesperrt
  assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: "1:a7" })).status, 404); // hat inzwischen ein Gerät (Kurzform)
  const r = await call(u, "GET", "/api/me/favorites");
  assert.deepEqual(labels(r), ["device:1:agent-5=DESKTOP-NEU", "device:1:r20=SW-CORE"]);
  assert.equal(r.body.items[0].href, "#/kunden/1/geraete/agent-5");
  // ohne RMM-Recht: der Agent fehlt in der Antwort, das Schrankgerät bleibt, der Stern setzen geht dort nicht
  rmmAllowed = false;
  try {
    assert.deepEqual(labels(await call(u, "GET", "/api/me/favorites")), ["device:1:r20=SW-CORE"]);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: "1:agent-5" })).status, 404);
  } finally { rmmAllowed = true; }
  assert.equal((await call(u, "GET", "/api/me/favorites")).body.items.length, 2); // Zeile blieb erhalten
});

test("Favoriten: Papierkorb blendet aus, Wiederherstellung bringt zurück; höchstens 100", { skip: SKIP_ROUTES }, async () => {
  const u = "clara@example.com";
  await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: "1" });
  store.data.trashed.add(1);
  try {
    assert.deepEqual((await call(u, "GET", "/api/me/favorites")).body.items, []);
    assert.deepEqual((await call(u, "GET", "/api/me/recent")).body.items, []);
  } finally { store.data.trashed.delete(1); }
  assert.equal((await call(u, "GET", "/api/me/favorites")).body.items.length, 1);
  // Grenze: 100 Zeilen (direkt eingetragen), die 101. wird abgelehnt, ein vorhandener Stern bleibt setzbar
  for (let i = 0; i < nav.FAVORITES_MAX - 1; i++) store.favs.push({ u, kind: "device", ref: `1:${1000 + i}` });
  const r = await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: "2" });
  assert.equal(r.status, 409);
  assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: "1" })).status, 200);
});

test("Benutzertrennung: niemand sieht oder ändert Einträge anderer", { skip: SKIP_ROUTES }, async () => {
  const a = "dora@example.com", b = "emil@example.com";
  await call(a, "POST", "/api/me/favorites", { kind: "customer", ref: "1" });
  await call(a, "POST", "/api/me/recent", { kind: "customer", ref: "1" });
  await call(a, "PUT", "/api/me/prefs/work-side-collapsed", { value: true });
  assert.deepEqual((await call(b, "GET", "/api/me/favorites")).body.items, []);
  assert.deepEqual((await call(b, "GET", "/api/me/recent")).body.items, []);
  assert.equal((await call(b, "GET", "/api/me/prefs/work-side-collapsed")).body.value, null);
  // Entfernen wirkt nur auf die eigene Zeile
  await call(b, "DELETE", "/api/me/favorites/customer/1");
  assert.equal((await call(a, "GET", "/api/me/favorites")).body.items.length, 1);
  // ein Benutzerwert im Body wird ignoriert
  await call(b, "POST", "/api/me/favorites", { kind: "customer", ref: "2", user: a, user_key: a });
  assert.equal((await call(a, "GET", "/api/me/favorites")).body.items.length, 1);
  assert.equal((await call(b, "GET", "/api/me/favorites")).body.items.length, 1);
});

test("Verlauf: Besuch melden, neueste zuerst, höchstens 10, Unbekanntes ist kein Fehler", { skip: SKIP_ROUTES }, async () => {
  const u = "fritz@example.com";
  let r = await call(u, "POST", "/api/me/recent", { kind: "customer", ref: "1" });
  assert.equal(r.status, 200);
  assert.equal(r.body.recorded, true);
  await call(u, "POST", "/api/me/recent", { kind: "device", ref: "1:10" });
  r = await call(u, "POST", "/api/me/recent", { kind: "customer", ref: "2" });
  assert.deepEqual(labels(r), ["customer:2=Kanzlei Muster", "device:1:10=SRV-FILE01", "customer:1=Musterbau GmbH"]);
  r = await call(u, "POST", "/api/me/recent", { kind: "customer", ref: "1" }); // Upsert: nach vorn
  assert.deepEqual(labels(r), ["customer:1=Musterbau GmbH", "customer:2=Kanzlei Muster", "device:1:10=SRV-FILE01"]);
  // unbekannt, Papierkorb: 200 mit recorded false, nichts gespeichert
  for (const body of [{ kind: "customer", ref: "99" }, { kind: "customer", ref: "3" }, { kind: "device", ref: "1:999" }]) {
    r = await call(u, "POST", "/api/me/recent", body);
    assert.equal(r.status, 200);
    assert.equal(r.body.recorded, false);
  }
  assert.equal(r.body.items.length, 3);
  assert.equal((await call(u, "POST", "/api/me/recent", { kind: "customer", ref: "abc" })).status, 400);
  // Grenze 10: elf verschiedene Geräte nacheinander (Schrank-, Doku- und Agentengerät wechseln sich ab)
  const many = "gina@example.com";
  const refs = [["device", "1:10"], ["device", "1:r20"], ["device", "1:agent-5"], ["customer", "1"], ["customer", "2"]];
  for (let i = 0; i < 12; i++) store.recent.push({ u: many, kind: "device", ref: `9:${i + 1}`, at: 1000 + i }); // ältere, aufgelöst nicht auffindbar
  for (const [kind, ref] of refs) await call(many, "POST", "/api/me/recent", { kind, ref });
  assert.equal(store.recent.filter((x) => x.u === many).length, nav.RECENT_MAX);
});

test("Einstellungen: leer ist null, speichern, lesen, ungültig und unbekannt", { skip: SKIP_ROUTES }, async () => {
  const u = "hanna@example.com";
  assert.deepEqual((await call(u, "GET", "/api/me/prefs/work-side-collapsed")).body, { key: "work-side-collapsed", value: null });
  let r = await call(u, "PUT", "/api/me/prefs/work-side-collapsed", { value: { collapsed: true, groups: { rec: false } } });
  assert.equal(r.status, 200);
  assert.deepEqual((await call(u, "GET", "/api/me/prefs/work-side-collapsed")).body.value, { collapsed: true, groups: { rec: false } });
  r = await call(u, "PUT", "/api/me/prefs/work-side-collapsed", { value: false }); // Kurzform
  assert.deepEqual((await call(u, "GET", "/api/me/prefs/work-side-collapsed")).body.value, { collapsed: false });
  r = await call(u, "PUT", "/api/me/prefs/device-table-columns", { value: ["name", "zustand", "ip"] });
  assert.equal(r.status, 200);
  assert.deepEqual((await call(u, "GET", "/api/me/prefs/device-table-columns")).body.value, ["name", "zustand", "ip"]);
  assert.equal((await call(u, "PUT", "/api/me/prefs/device-table-columns", { value: "x" })).status, 400);
  assert.equal((await call(u, "PUT", "/api/me/prefs/device-table-columns", {})).status, 400);
  assert.equal((await call(u, "PUT", "/api/me/prefs/device-table-columns", { value: ["y".repeat(5000)] })).status, 400);
  assert.equal((await call(u, "PUT", "/api/me/prefs/theme", { value: "dark" })).status, 404);
  assert.equal((await call(u, "GET", "/api/me/prefs/theme")).status, 404);
  assert.deepEqual((await call(u, "GET", "/api/me/prefs/device-table-columns")).body.value, ["name", "zustand", "ip"], "ungültige Werte haben nichts überschrieben");
});
