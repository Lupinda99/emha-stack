// Favoriten, „Zuletzt besucht“ und Einstellungen der Seitenleiste je Benutzer (lib/user-nav.js, Migration 46):
// reine Funktionen ohne npm-Module, dazu die Routen gegen die echte App (nur mit node_modules, sonst übersprungen).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const nav = require("../lib/user-nav");

// Umgebung VOR dem Laden des Servers (er liest sie beim Start).
process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-usernav-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

// --- reine Funktionen ---------------------------------------------------------------------------
test("parseRef: nur Tickets mit positiver ID, der Rest wird abgelehnt", () => {
  assert.deepEqual(nav.parseRef("ticket", "35"), { ok: true, kind: "ticket", ref: "35", ticketId: 35 });
  assert.deepEqual(nav.parseRef("ticket", 35), { ok: true, kind: "ticket", ref: "35", ticketId: 35 });
  assert.equal(nav.parseRef("ticket", " 7 ").ref, "7");
  for (const [kind, ref] of [
    ["ticket", ""], ["ticket", "0"], ["ticket", "-1"], ["ticket", "1.5"], ["ticket", "abc"], ["ticket", "1234567890"], ["ticket", "35:1"], ["ticket", "T-1035"],
    ["customer", "3"], ["device", "3:4"], [undefined, "1"], ["ticket", undefined], ["ticket", null], ["ticket", {}], ["ticket", ["3"]], ["ticket", "1; DROP TABLE tickets"],
  ]) {
    const r = nav.parseRef(kind, ref);
    assert.equal(r.ok, false, `${kind} ${JSON.stringify(ref)}`);
    assert.ok(r.error);
  }
});

test("validatePref: feste Liste, höchstens 4 KB, Form je Schlüssel", () => {
  assert.equal(nav.validatePref("gibt-es-nicht", true).ok, false);
  assert.equal(nav.validatePref("work-side-collapsed", undefined).ok, false);
  assert.deepEqual(nav.validatePref("work-side-collapsed", true), { ok: true, value: { collapsed: true } });
  assert.deepEqual(nav.validatePref("work-side-collapsed", { collapsed: false, groups: { views: true, fav: true, rec: false } }),
    { ok: true, value: { collapsed: false, groups: { views: true, fav: true, rec: false } } });
  for (const bad of ["ja", { collapsed: "ja" }, { groups: { fav: 1 } }, { groups: { xyz: true } }, { fremd: 1 }, null, 5]) assert.equal(nav.validatePref("work-side-collapsed", bad).ok, false, JSON.stringify(bad));
  assert.equal(nav.validatePref("ticket-table-columns", ["nr", "titel", "kunde"]).ok, true);
  assert.equal(nav.validatePref("ticket-table-columns", { columns: ["nr"], compact: true }).ok, true);
  for (const bad of ["nr", 5, null, true, new Array(101).fill("a")]) assert.equal(nav.validatePref("ticket-table-columns", bad).ok, false, JSON.stringify(bad));
  const fits = ["x".repeat(4096 - 4)];
  assert.equal(Buffer.byteLength(JSON.stringify(fits)), 4096);
  assert.equal(nav.validatePref("ticket-table-columns", fits).ok, true, "genau 4 KB gehen");
  assert.equal(nav.validatePref("ticket-table-columns", ["x".repeat(4096 - 3)]).ok, false, "ein Byte mehr nicht");
  assert.equal(nav.validatePref("ticket-table-columns", ["ä".repeat(2100)]).ok, false, "Umlaute zählen als Bytes");
  const circular = []; circular.push(circular);
  assert.equal(nav.validatePref("ticket-table-columns", circular).ok, false, "kein speicherbares JSON");
});

test("userKeyOf: Anmeldename, leer und „unbekannt“ sind kein Benutzer", () => {
  const as = (username) => () => ({ username });
  assert.equal(nav.userKeyOf(as("a.schmidt"), {}), "a.schmidt");
  assert.equal(nav.userKeyOf(as("  b.keller "), {}), "b.keller");
  assert.equal(nav.userKeyOf(as(""), {}), "");
  assert.equal(nav.userKeyOf(as("unbekannt"), {}), "");
  assert.equal(nav.userKeyOf(() => null, {}), "");
  assert.equal(nav.userKeyOf(as("x".repeat(300)), {}).length, 200);
});

// Speicher im RAM, der wie createStore antwortet.
function memoryStore(tickets) {
  return { findTickets: (ids) => tickets.filter((t) => ids.includes(t.id)) };
}
const T = (id, extra = {}) => ({ id, number: 1000 + id, title: `Ticket ${id}`, customer_id: 1, customer_name: "Musterbau GmbH", assignee: "a", created_by: "a", ...extra });

test("resolveItems: Anzeige, Reihenfolge, Unbekanntes und Unsichtbares fehlen, Dubletten und Fremdes werden ignoriert", () => {
  const store = memoryStore([T(1), T(2), T(3)]);
  const ctx = { visible: (t) => t.id !== 2, label: (n) => `T-${n}` };
  const out = nav.resolveItems(store, [{ kind: "ticket", ref: "3" }, { kind: "ticket", ref: "2" }, { kind: "ticket", ref: "99" }, { kind: "customer", ref: "1" }, { kind: "ticket", ref: "abc" }, { kind: "ticket", ref: "1" }], ctx);
  assert.deepEqual(out.map((i) => i.ref), ["3", "1"]);
  assert.deepEqual(out[0], {
    kind: "ticket", ref: "3", label: "T-1003 · Ticket 3", number: "T-1003", title: "Ticket 3", customerId: 1, customerName: "Musterbau GmbH", sub: "Musterbau GmbH", href: "#/tickets/3",
  });
});

test("sortFavorites: nach Ticketnummer, stabil", () => {
  const items = [{ number: "T-1010", ref: "10" }, { number: "T-1002", ref: "2" }, { number: "T-1100", ref: "100" }];
  assert.deepEqual(nav.sortFavorites(items).map((i) => i.ref), ["2", "10", "100"]);
});

// --- Routen gegen die echte App -----------------------------------------------------------------
let createApp = null;
try { ({ createApp } = require("../server")); } catch { /* ohne node_modules (nacktes node-Image) */ }
const SKIP = createApp ? false : "node_modules fehlen (nacktes node-Image) — läuft im stack-tickets-Schritt";
if (!createApp) test("Routen: übersprungen", { skip: SKIP }, () => {});

if (createApp) {
  // Nachgebautes settings: Rechte je Nutzer (wie permissions.test.js).
  const ROLES = {
    "c.azubi": ["tickets.offene-pool-sehen", "tickets.anlegen", "tickets.kommentieren"],
    "l.lesend": ["tickets.alle-sehen"],
  };
  const settings = http.createServer((req, res) => {
    const user = new URL(req.url, "http://x").searchParams.get("user");
    const permissions = ROLES[user];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
  });
  const who = (username, groups = "tool-tickets") => ({ "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Groups": groups });
  const ANNA = who("a.schmidt", "admins");
  const BEN = who("b.keller");
  const AZUBI = who("c.azubi");
  const LESEND = who("l.lesend");
  let server;
  let base;
  let db;
  let customerId;
  let t1;
  let t2;
  let poolTicket;

  async function call(method, url, { body, headers = ANNA } = {}) {
    const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { text }; }
    return { status: res.status, data };
  }

  before(async () => {
    settings.listen(0);
    await new Promise((r) => settings.once("listening", r));
    require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
    process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    db = require("../lib/db").getDb();
    customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
    t1 = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker streikt", assignee: "a.schmidt" } })).data.id;
    t2 = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN-Zugang", assignee: "b.keller" } })).data.id;
    poolTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Offen im Pool" } })).data.id;
  });
  after(() => {
    server.close();
    settings.close();
  });

  test("Migration 46: Tabellen und Schemaversion sind da", () => {
    assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 46").get());
    for (const t of ["user_favorites", "user_recent", "user_prefs"]) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
  });

  test("jede Anweisung der Datenschicht filtert auf den eigenen user_key", () => {
    const store = nav.createStore(db, { activeCustomerSql: (c) => `EXISTS (SELECT 1 FROM customers vc_ WHERE vc_.id = ${c})` });
    const own = Object.entries(store.sql);
    assert.equal(own.length, 9);
    for (const [name, stmt] of own) assert.match(stmt.source, /user_key\b/, `${name} filtert nicht auf user_key`);
    for (const name of ["listFavorites", "favoriteState", "removeFavorite", "listRecent", "trimRecent", "getPref"]) assert.match(store.sql[name].source, /user_key = \?/, name);
  });

  test("ohne Anmeldename: 401 auf jeder Route", async () => {
    const anon = { "X-Internal-Auth": "test" };
    assert.equal((await call("GET", "/api/me/favorites", { headers: anon })).status, 401);
    assert.equal((await call("POST", "/api/me/favorites", { headers: anon, body: { kind: "ticket", ref: String(t1) } })).status, 401);
    assert.equal((await call("GET", "/api/me/recent", { headers: anon })).status, 401);
    assert.equal((await call("PUT", "/api/me/prefs/work-side-collapsed", { headers: anon, body: { value: true } })).status, 401);
  });

  test("Favoriten: setzen (idempotent), lesen mit Anzeige, entfernen — und jeder sieht nur seine eigenen", async () => {
    assert.deepEqual((await call("GET", "/api/me/favorites")).data.items, []);
    const set = await call("POST", "/api/me/favorites", { body: { kind: "ticket", ref: String(t1) } });
    assert.equal(set.status, 200);
    assert.equal(set.data.items.length, 1);
    const item = set.data.items[0];
    assert.equal(item.kind, "ticket");
    assert.equal(item.ref, String(t1));
    assert.match(item.label, /^T-\d+ · Drucker streikt$/);
    assert.equal(item.sub, "Musterbau GmbH");
    assert.equal(item.href, `#/tickets/${t1}`);
    // zweimal setzen ändert nichts
    assert.equal((await call("POST", "/api/me/favorites", { body: { kind: "ticket", ref: t1 } })).data.items.length, 1);
    // Ben sieht Annas Stern nicht und hat seinen eigenen
    assert.deepEqual((await call("GET", "/api/me/favorites", { headers: BEN })).data.items, []);
    assert.equal((await call("POST", "/api/me/favorites", { headers: BEN, body: { kind: "ticket", ref: String(t2) } })).data.items.length, 1);
    assert.deepEqual((await call("GET", "/api/me/favorites")).data.items.map((i) => i.ref), [String(t1)]);
    assert.deepEqual((await call("GET", "/api/me/favorites", { headers: BEN })).data.items.map((i) => i.ref), [String(t2)]);
    // Ben entfernt „seinen“ Stern auf Annas Ticket: nichts passiert (Anna behält ihn), 200 wie bei jedem Entfernen ohne Eintrag
    assert.equal((await call("DELETE", `/api/me/favorites/ticket/${t1}`, { headers: BEN })).status, 200);
    assert.equal((await call("GET", "/api/me/favorites")).data.items.length, 1);
    // entfernen
    const gone = await call("DELETE", `/api/me/favorites/ticket/${t1}`);
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.data.items, []);
    assert.equal((await call("DELETE", `/api/me/favorites/ticket/${t1}`)).status, 200, "ohne Eintrag trotzdem 200");
    await call("DELETE", `/api/me/favorites/ticket/${t2}`, { headers: BEN });
  });

  test("Favoriten: Validierung lehnt ab (400), unbekanntes Ticket ist 404, Höchstzahl 100 (409)", async () => {
    for (const body of [{}, { kind: "ticket" }, { kind: "customer", ref: "1" }, { kind: "ticket", ref: "abc" }, { kind: "ticket", ref: "0" }, { kind: "ticket", ref: "1; DROP TABLE tickets" }, { kind: "ticket", ref: { a: 1 } }]) {
      assert.equal((await call("POST", "/api/me/favorites", { body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await call("DELETE", "/api/me/favorites/customer/1")).status, 400);
    assert.equal((await call("DELETE", "/api/me/favorites/ticket/abc")).status, 400);
    assert.equal((await call("POST", "/api/me/favorites", { body: { kind: "ticket", ref: "987654" } })).status, 404);
    // 100 SICHTBARE Favoriten (echte Tickets) füllen das Limit
    const now = Date.now();
    const many = [];
    for (let i = 0; i < 100; i++) many.push((await call("POST", "/api/tickets", { body: { customerId, title: `Viel ${i}` } })).data.id);
    const ins = db.prepare("INSERT INTO user_favorites (user_key, kind, ref, created_at) VALUES ('viel.stern', 'ticket', ?, ?)");
    db.transaction(() => { for (const id of many) ins.run(String(id), now); })();
    const full = await call("POST", "/api/me/favorites", { headers: who("viel.stern"), body: { kind: "ticket", ref: String(t1) } });
    assert.equal(full.status, 409);
    assert.match(full.data.error, /100/);
    // ein schon gesetzter Stern ist auch bei vollem Limit kein Fehler
    assert.equal((await call("POST", "/api/me/favorites", { headers: who("viel.stern"), body: { kind: "ticket", ref: String(many[0]) } })).status, 200);
    db.prepare("DELETE FROM user_favorites WHERE user_key = 'viel.stern'").run();
  });

  test("Limit zählt nur Sichtbares: 100 unsichtbare Zeilen (Papierkorb, gelöscht) blockieren keinen neuen Stern; wuchernde Zeilen werden aufgeräumt", async () => {
    const now = Date.now();
    const ins = db.prepare("INSERT INTO user_favorites (user_key, kind, ref, created_at) VALUES ('alt.stern', 'ticket', ?, ?)");
    db.transaction(() => { for (let i = 1; i <= 100; i++) ins.run(String(100000 + i), now); })();
    const ok = await call("POST", "/api/me/favorites", { headers: who("alt.stern"), body: { kind: "ticket", ref: String(t1) } });
    assert.equal(ok.status, 200, "Unsichtbares belegt keinen Platz");
    assert.deepEqual(ok.data.items.map((i) => i.ref), [String(t1)]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_favorites WHERE user_key = 'alt.stern'").get().n, 101, "die Zeilen bleiben (Wiederherstellung)");
    // ab 300 gespeicherten Zeilen räumt der nächste Stern die unsichtbaren auf, die sichtbaren bleiben
    db.transaction(() => { for (let i = 101; i <= 320; i++) ins.run(String(100000 + i), now); })();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_favorites WHERE user_key = 'alt.stern'").get().n, 321);
    assert.equal((await call("POST", "/api/me/favorites", { headers: who("alt.stern"), body: { kind: "ticket", ref: String(t2) } })).status, 200);
    assert.deepEqual(db.prepare("SELECT ref FROM user_favorites WHERE user_key = 'alt.stern' ORDER BY ref").all().map((r) => r.ref).sort(), [String(t1), String(t2)].sort());
    db.prepare("DELETE FROM user_favorites WHERE user_key = 'alt.stern'").run();
  });

  test("Sichtbarkeit wie die Akte: Fremdes Ticket ohne „Alle Tickets sehen“ lässt sich nicht mit Stern versehen, verschwindet aus Favoriten und Verlauf", async () => {
    // Azubi sieht eigene und nicht zugewiesene Tickets, t1 gehört Anna
    assert.equal((await call("GET", `/api/tickets/${t1}`, { headers: AZUBI })).status, 404);
    assert.equal((await call("POST", "/api/me/favorites", { headers: AZUBI, body: { kind: "ticket", ref: String(t1) } })).status, 404);
    assert.equal((await call("POST", "/api/me/favorites", { headers: AZUBI, body: { kind: "ticket", ref: String(poolTicket) } })).status, 200);
    const rec = await call("POST", "/api/me/recent", { headers: AZUBI, body: { kind: "ticket", ref: String(t1) } });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.recorded, false, "unsichtbar: kein Fehler, aber nicht gemerkt");
    assert.deepEqual(rec.data.items, []);
    // Ein Eintrag in der Datenbank (z. B. von früher, als das Ticket noch sichtbar war) wird nicht ausgeliefert
    db.prepare("INSERT INTO user_favorites (user_key, kind, ref, created_at) VALUES ('c.azubi', 'ticket', ?, ?)").run(String(t1), Date.now());
    assert.deepEqual((await call("GET", "/api/me/favorites", { headers: AZUBI })).data.items.map((i) => i.ref), [String(poolTicket)]);
    // Wird das Pool-Ticket jemand anderem zugewiesen, verschwindet es für den Azubi — ohne Fehler, die Zeile bleibt
    await call("PATCH", `/api/tickets/${poolTicket}`, { body: { assignee: "a.schmidt" } });
    assert.deepEqual((await call("GET", "/api/me/favorites", { headers: AZUBI })).data.items, []);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_favorites WHERE user_key = 'c.azubi'").get().n, 2);
    // …und taucht mit dem Recht wieder auf
    await call("PATCH", `/api/tickets/${poolTicket}`, { body: { assignee: "" } });
    db.prepare("DELETE FROM user_favorites WHERE user_key = 'c.azubi'").run();
  });

  test("Lesende (ohne „Tickets bearbeiten“) dürfen Stern, Verlauf und Einstellungen setzen — sonst nichts", async () => {
    assert.equal((await call("PATCH", `/api/tickets/${t1}`, { headers: LESEND, body: { priority: "hoch" } })).status, 403, "sie dürfen nichts ändern");
    assert.equal((await call("POST", "/api/me/favorites", { headers: LESEND, body: { kind: "ticket", ref: String(t1) } })).status, 200);
    assert.equal((await call("POST", "/api/me/recent", { headers: LESEND, body: { kind: "ticket", ref: String(t1) } })).data.recorded, true);
    assert.equal((await call("PUT", "/api/me/prefs/work-side-collapsed", { headers: LESEND, body: { value: true } })).status, 200);
    assert.equal((await call("DELETE", `/api/me/favorites/ticket/${t1}`, { headers: LESEND })).status, 200);
  });

  test("Kunde im Papierkorb oder gelöschtes Ticket: fehlt in Favoriten und Verlauf, kommt mit der Wiederherstellung zurück", async () => {
    const c2 = (await call("POST", "/api/customers", { body: { name: "Papierkorb AG" } })).data.id;
    const t3 = (await call("POST", "/api/tickets", { body: { customerId: c2, title: "Altes Ticket" } })).data.id;
    await call("POST", "/api/me/favorites", { body: { kind: "ticket", ref: String(t3) } });
    await call("POST", "/api/me/recent", { body: { kind: "ticket", ref: String(t3) } });
    assert.ok((await call("GET", "/api/me/favorites")).data.items.some((i) => i.ref === String(t3)));
    db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(c2);
    assert.ok(!(await call("GET", "/api/me/favorites")).data.items.some((i) => i.ref === String(t3)), "Papierkorb: weg");
    assert.ok(!(await call("GET", "/api/me/recent")).data.items.some((i) => i.ref === String(t3)));
    assert.equal((await call("POST", "/api/me/favorites", { body: { kind: "ticket", ref: String(t3) } })).status, 404);
    db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(c2);
    assert.ok((await call("GET", "/api/me/favorites")).data.items.some((i) => i.ref === String(t3)), "wiederhergestellt: wieder da");
    // gelöschtes Ticket (Zeile weg)
    db.pragma("foreign_keys = OFF");
    db.prepare("DELETE FROM tickets WHERE id = ?").run(t3);
    db.pragma("foreign_keys = ON");
    assert.ok(!(await call("GET", "/api/me/favorites")).data.items.some((i) => i.ref === String(t3)));
    db.prepare("DELETE FROM user_favorites WHERE ref = ?").run(String(t3));
    db.prepare("DELETE FROM user_recent WHERE ref = ?").run(String(t3));
  });

  test("Zuletzt besucht: Upsert, neueste zuerst, höchstens 10, je Benutzer getrennt", async () => {
    const H = who("v.besucher");
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push((await call("POST", "/api/tickets", { body: { customerId, title: `Besuch ${i}` } })).data.id);
    for (const id of ids) {
      const r = await call("POST", "/api/me/recent", { headers: H, body: { kind: "ticket", ref: String(id) } });
      assert.equal(r.status, 200);
      assert.equal(r.data.recorded, true);
      await new Promise((ok) => setTimeout(ok, 3));
    }
    let items = (await call("GET", "/api/me/recent", { headers: H })).data.items;
    assert.equal(items.length, 10, "höchstens 10");
    assert.equal(items[0].ref, String(ids[11]), "neueste zuerst");
    assert.ok(!items.some((i) => i.ref === String(ids[0]) || i.ref === String(ids[1])), "die ältesten fliegen raus");
    // ein erneuter Besuch rückt nach vorn, ohne Dublette
    await call("POST", "/api/me/recent", { headers: H, body: { kind: "ticket", ref: String(ids[5]) } });
    items = (await call("GET", "/api/me/recent", { headers: H })).data.items;
    assert.equal(items[0].ref, String(ids[5]));
    assert.equal(items.filter((i) => i.ref === String(ids[5])).length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_recent WHERE user_key = 'v.besucher'").get().n, 12, "gespeichert wird mehr als angezeigt (bis 50)");
    // andere Personen sehen das nicht
    assert.deepEqual((await call("GET", "/api/me/recent", { headers: who("w.anderer") })).data.items, []);
    assert.equal((await call("POST", "/api/me/recent", { headers: H, body: { kind: "ticket", ref: "abc" } })).status, 400);
    assert.equal((await call("POST", "/api/me/recent", { headers: H, body: { kind: "customer", ref: "1" } })).status, 400);
    const unknown = await call("POST", "/api/me/recent", { headers: H, body: { kind: "ticket", ref: "987654" } });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.data.recorded, false);
  });

  test("Zuletzt besucht: erst nach Sichtbarkeit filtern, dann begrenzen — unsichtbare Besuche verdrängen keine sichtbaren", async () => {
    const H = who("u.besucher");
    const c2 = (await call("POST", "/api/customers", { body: { name: "Später Papierkorb GmbH" } })).data.id;
    const visible = [];
    const hidden = [];
    for (let i = 0; i < 5; i++) visible.push((await call("POST", "/api/tickets", { body: { customerId, title: `Sichtbar ${i}` } })).data.id);
    for (let i = 0; i < 12; i++) hidden.push((await call("POST", "/api/tickets", { body: { customerId: c2, title: `Bald weg ${i}` } })).data.id);
    for (const id of [...visible, ...hidden]) {
      await call("POST", "/api/me/recent", { headers: H, body: { kind: "ticket", ref: String(id) } });
      await new Promise((ok) => setTimeout(ok, 3));
    }
    assert.equal((await call("GET", "/api/me/recent", { headers: H })).data.items.length, 10);
    db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(c2);
    const after = (await call("GET", "/api/me/recent", { headers: H })).data.items;
    assert.deepEqual(after.map((i) => i.ref), [...visible].reverse().map(String), "die fünf sichtbaren Besuche stehen noch da, neueste zuerst");
    db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(c2);
    assert.equal((await call("GET", "/api/me/recent", { headers: H })).data.items.length, 10, "mit der Wiederherstellung sind die Besuche wieder da (neueste 10 sichtbar)");
  });

  test("Einstellungen: lesen (null), schreiben, je Benutzer getrennt; feste Liste, Größe und Form werden abgelehnt", async () => {
    assert.deepEqual((await call("GET", "/api/me/prefs/work-side-collapsed", { headers: BEN })).data, { key: "work-side-collapsed", value: null });
    const put = await call("PUT", "/api/me/prefs/work-side-collapsed", { headers: BEN, body: { value: { collapsed: true, groups: { views: false, fav: true, rec: true } } } });
    assert.equal(put.status, 200);
    assert.deepEqual((await call("GET", "/api/me/prefs/work-side-collapsed", { headers: BEN })).data.value, { collapsed: true, groups: { views: false, fav: true, rec: true } });
    assert.equal((await call("GET", "/api/me/prefs/work-side-collapsed")).data.value, null, "Anna hat nichts");
    // nur ein Datensatz je Benutzer und Schlüssel (Upsert)
    await call("PUT", "/api/me/prefs/work-side-collapsed", { headers: BEN, body: { value: true } });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_prefs WHERE user_key = 'b.keller' AND key = 'work-side-collapsed'").get().n, 1);
    assert.deepEqual((await call("GET", "/api/me/prefs/work-side-collapsed", { headers: BEN })).data.value, { collapsed: true });
    assert.equal((await call("PUT", "/api/me/prefs/ticket-table-columns", { body: { value: ["nr", "titel"] } })).status, 200);
    assert.deepEqual((await call("GET", "/api/me/prefs/ticket-table-columns")).data.value, ["nr", "titel"]);
    // Ablehnung
    assert.equal((await call("GET", "/api/me/prefs/gibt-es-nicht")).status, 404);
    assert.equal((await call("PUT", "/api/me/prefs/gibt-es-nicht", { body: { value: 1 } })).status, 404);
    assert.equal((await call("PUT", "/api/me/prefs/ticket-table-columns", { body: {} })).status, 400, "Wert fehlt");
    assert.equal((await call("PUT", "/api/me/prefs/ticket-table-columns", { body: { value: ["x".repeat(5000)] } })).status, 400, "größer als 4 KB");
    assert.equal((await call("PUT", "/api/me/prefs/work-side-collapsed", { body: { value: "ja" } })).status, 400);
    assert.deepEqual((await call("GET", "/api/me/prefs/ticket-table-columns")).data.value, ["nr", "titel"], "abgelehnte Werte ändern nichts");
  });

  test("/api/dashboard: allActiveCount = Liste mit Status „Aktiv“, Kundenfilter wie die Liste, ?counts=1 ohne Listen", async () => {
    const full = (await call("GET", "/api/dashboard")).data;
    const list = (await call("GET", "/api/tickets?open=1")).data;
    assert.equal(full.allActiveCount, list.total, "dieselbe Menge wie die Liste mit Status Aktiv");
    assert.equal(full.allActiveCount, full.openTotal);
    assert.ok(Array.isArray(full.slaViolated) && Array.isArray(full.mine), "ohne counts=1 wie bisher mit Listen");
    const light = (await call("GET", "/api/dashboard?counts=1")).data;
    for (const k of ["slaViolated", "slaAttention", "mine", "newUnassigned", "overdue"]) assert.equal(k in light, false, `${k} fehlt bei counts=1`);
    for (const k of ["allActiveCount", "mineCount", "groupsCount", "unassignedCount", "slaViolatedCount", "todayPlannedCount", "todayMinutes", "today"]) assert.ok(k in light, `${k} da`);
    assert.equal(light.allActiveCount, full.allActiveCount);
    // Kundenfilter: dieselbe Zahl wie die Liste mit customerId
    const c2 = (await call("POST", "/api/customers", { body: { name: "Filter GmbH" } })).data.id;
    await call("POST", "/api/tickets", { body: { customerId: c2, title: "Nur hier" } });
    const scoped = (await call("GET", `/api/dashboard?counts=1&customerId=${c2}`)).data;
    assert.equal(scoped.allActiveCount, (await call("GET", `/api/tickets?open=1&customerId=${c2}`)).data.total);
    assert.equal(scoped.allActiveCount, 1);
    // Zahl = Liste für „Mir zugewiesen“ und „Nicht zugewiesen“
    const after = (await call("GET", "/api/dashboard")).data;
    const mine = (await call("GET", "/api/tickets?open=1&assignee=a.schmidt")).data.total;
    assert.equal(after.mineCount, mine);
    assert.equal(after.unassignedCount, (await call("GET", "/api/tickets?open=1&unassigned=1")).data.total);
    // Sichtbarkeit: der Azubi zählt nur, was er sieht
    const az = (await call("GET", "/api/dashboard?counts=1", { headers: AZUBI })).data;
    assert.equal(az.allActiveCount, (await call("GET", "/api/tickets?open=1", { headers: AZUBI })).data.total);
  });
}
