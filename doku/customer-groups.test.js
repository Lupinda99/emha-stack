// Kundengruppen in doku (Migration 074): Spiegel aus dem Kundenstamm (apply), Filter in der Geräteliste (SQL),
// Katalog-Route, Hilfen und Wörter der Oberfläche (Kundenliste, RMM › Kunden, Geräte).
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const sync = require("./lib/customer-groups-sync");
const UI = require("./public/customer-groups-ui");
const routes = require("./customer-groups-routes");
const deviceRoutes = require("./device-file-routes");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");

// Minimaler Speicher, der genau die SQL-Formen von lib/customer-groups-sync.js versteht.
function fakeDb(customers) {
  const st = { groups: new Map(), members: new Set(), log: [] };
  const byCentral = new Map(customers.map((c) => [c.central, c.id]));
  return {
    st,
    async query(sql, p = []) {
      const s = sql.replace(/\s+/g, " ").trim();
      st.log.push(s.slice(0, 40));
      if (/^SELECT id FROM customers WHERE central_id/.test(s)) return { rows: byCentral.has(p[0]) ? [{ id: byCentral.get(p[0]) }] : [] };
      if (/^INSERT INTO customer_groups \(/.test(s)) { st.groups.set(p[0], { id: p[0], name: p[1], color: p[2], sort: p[3] }); return { rows: [] }; }
      if (/^DELETE FROM customer_group_members WHERE customer_id/.test(s)) { for (const k of [...st.members]) if (k.startsWith(`${p[0]}|`)) st.members.delete(k); return { rows: [] }; }
      if (/^INSERT INTO customer_group_members/.test(s)) { if (st.groups.has(p[1])) st.members.add(`${p[0]}|${p[1]}`); return { rows: [] }; }
      if (/^DELETE FROM customer_groups WHERE NOT/.test(s)) {
        for (const id of [...st.groups.keys()]) if (!p[0].includes(id)) { st.groups.delete(id); for (const k of [...st.members]) if (k.endsWith(`|${id}`)) st.members.delete(k); }
        return { rows: [] };
      }
      throw new Error(`unerwartete SQL: ${s}`);
    },
    of(id) { return [...st.members].filter((k) => k.startsWith(`${id}|`)).map((k) => k.split("|")[1]).sort(); },
  };
}
const G = (id, name, color = "grau") => ({ id, name, color });

test("Spiegel: Katalog und Zugehörigkeit werden übernommen, Zeiger rückt vor", async () => {
  const db = fakeDb([{ id: 1, central: "c1" }, { id: 2, central: "c2" }]);
  const payload = {
    groups: [G("g1", "Wartungsvertrag Gold", "gelb"), G("g2", "Region Süd", "blau"), G("g3", "Ohne Vertrag")],
    customers: [
      { id: "c1", version: 5, groups: [G("g1", "Wartungsvertrag Gold", "gelb"), G("g2", "Region Süd", "blau")] },
      { id: "c2", version: 7, groups: [G("g3", "Ohne Vertrag")] },
    ],
  };
  const r = await sync.apply(db, payload, { cursor: 0 });
  assert.equal(r.cursor, 7);
  assert.equal(r.customers, 2);
  assert.deepEqual(db.of(1), ["g1", "g2"]);
  assert.deepEqual(db.of(2), ["g3"]);
  assert.equal(db.st.groups.get("g1").color, "gelb");
});

test("Spiegel: Zugehörigkeit wird ERSETZT (Entfernen wirkt), Umbenennen und Farbe kommen an", async () => {
  const db = fakeDb([{ id: 1, central: "c1" }]);
  await sync.apply(db, { groups: [G("g1", "A"), G("g2", "B")], customers: [{ id: "c1", version: 2, groups: [G("g1", "A"), G("g2", "B")] }] });
  await sync.apply(db, { groups: [G("g1", "A neu", "rot"), G("g2", "B")], customers: [{ id: "c1", version: 3, groups: [G("g1", "A neu", "rot")] }] }, { cursor: 2 });
  assert.deepEqual(db.of(1), ["g1"]);
  assert.deepEqual([db.st.groups.get("g1").name, db.st.groups.get("g1").color], ["A neu", "rot"]);
});

test("Spiegel: gelöschte Gruppe verschwindet mit dem Katalog, auch bei Mitgliedern", async () => {
  const db = fakeDb([{ id: 1, central: "c1" }]);
  await sync.apply(db, { groups: [G("g1", "A"), G("g2", "B")], customers: [{ id: "c1", version: 2, groups: [G("g1", "A"), G("g2", "B")] }] });
  await sync.apply(db, { groups: [G("g1", "A")], customers: [{ id: "c1", version: 3, groups: [G("g1", "A")] }] }, { cursor: 2 });
  assert.deepEqual([...db.st.groups.keys()], ["g1"]);
  assert.deepEqual(db.of(1), ["g1"]);
});

test("Spiegel: unbekannter Kunde hält den Zeiger zurück (kommt beim nächsten Lauf wieder), Weggefallene verlieren Gruppen", async () => {
  const db = fakeDb([{ id: 1, central: "c1" }, { id: 3, central: "c3" }]);
  await sync.apply(db, { groups: [G("g1", "A")], customers: [{ id: "c3", version: 2, groups: [G("g1", "A")] }] });
  const r = await sync.apply(db, {
    groups: [G("g1", "A")],
    customers: [
      { id: "c1", version: 5, groups: [G("g1", "A")] },
      { id: "c2", version: 6, groups: [G("g1", "A")] }, // doku kennt ihn noch nicht
      { id: "c3", version: 7, purgedAt: 1, groups: [] }, // endgültig gelöscht
    ],
  }, { cursor: 2 });
  assert.equal(r.held, true);
  assert.equal(r.cursor, 5, "Zeiger bleibt vor dem unbekannten Kunden (Version 6)");
  assert.deepEqual(db.of(3), [], "Grabstein verliert die Zuordnung");
  assert.deepEqual(db.of(1), ["g1"]);
});

// Review rl-w1, Befund 8: ein Kunde, den doku nie anlegen wird, darf den Zeiger nicht für immer halten.
test("Spiegel: Kunde im Papierkorb des Kundenstamms oder seit über einer Stunde unbekannt hält den Zeiger nicht", async () => {
  const now = Date.UTC(2026, 9, 5, 10, 0, 0);
  const db = fakeDb([{ id: 1, central: "c1" }]);
  const run = (extra) => sync.apply(db, { groups: [G("g1", "A")], customers: [{ id: "c1", version: 5, groups: [G("g1", "A")] }, extra] }, { cursor: 2, now });
  let r = await run({ id: "c9", version: 4, deletedAt: now - 1000, updatedAt: now - 1000, groups: [] });
  assert.equal(r.held, false, "Papierkorb: legt der Kunden-Abgleich nie an");
  assert.equal(r.cursor, 5);
  r = await run({ id: "c9", version: 4, updatedAt: now - sync.HOLD_MAX_MS - 1, groups: [G("g1", "A")] });
  assert.equal(r.held, false, "seit über einer Stunde nicht angelegt → kommt nicht von selbst");
  assert.equal(r.cursor, 5);
  r = await run({ id: "c9", version: 4, updatedAt: now - 60 * 1000, groups: [G("g1", "A")] });
  assert.equal(r.held, true, "frisch angelegt: der Kunden-Abgleich folgt gleich");
  assert.equal(r.cursor, 3);
  r = await run({ id: "c9", version: 4, groups: [G("g1", "A")] });
  assert.equal(r.held, true, "ohne Zeitangabe wie bisher halten");
  assert.deepEqual(db.of(1), ["g1"]);
});

test("Spiegel: Müll im Payload bricht nichts (Farbe, Name, Kennung, Typen)", async () => {
  const db = fakeDb([{ id: 1, central: "c1" }]);
  const r = await sync.apply(db, {
    groups: [G("g1", "  Lang   Name ", "lila"), { id: "", name: "x" }, { id: "g2", name: "" }, null, { id: 5, name: "x" }],
    customers: [{ id: "c1", version: 2, groups: "nope" }, null, { version: 3 }],
  });
  assert.equal(r.cursor, 2);
  assert.equal(db.st.groups.get("g1").name, "Lang Name");
  assert.equal(db.st.groups.get("g1").color, "grau", "Farbe außerhalb des Satzes wird grau");
  assert.equal(db.st.groups.size, 1);
  assert.deepEqual(db.of(1), []);
  // Antwort ohne groups (alter Kundenstamm): nichts wird gelöscht.
  const old = await sync.apply(db, { customers: [] });
  assert.equal(old.customers, 0);
  assert.equal(db.st.groups.size, 1);
});

test("Abgleich: ein Aufruf holt ab dem Zeiger, schreibt in einer Transaktion, Fehler bleiben im Log", async () => {
  const ops = [];
  const client = { query: async (s) => { ops.push(String(s).trim().split(/\s+/)[0]); return { rows: [] }; }, release() { ops.push("release"); } };
  const pool = {
    query: async (s) => (/customer_groups_sync/.test(s) ? { rows: [{ version: 4 }] } : { rows: [] }),
    connect: async () => client,
  };
  let url = "";
  const g = sync.createGroupsSync({
    pool, baseUrl: "http://customers:3000/", secret: "x", log: { warn() {} },
    fetchImpl: async (u) => { url = u; return { ok: true, status: 200, json: async () => ({ customers: [], groups: [] }) }; },
  });
  const r = await g.pull();
  assert.equal(r.ok, true);
  assert.equal(url, "http://customers:3000/api/internal/customers?since=4");
  assert.deepEqual([ops[0], ops.at(-2), ops.at(-1)], ["BEGIN", "COMMIT", "release"]);
  const warns = [];
  const bad = sync.createGroupsSync({ pool, baseUrl: "http://x", secret: "x", log: { warn: (m) => warns.push(m) }, fetchImpl: async () => ({ ok: false, status: 503 }) });
  assert.equal((await bad.pull()).ok, false);
  assert.match(warns[0], /fehlgeschlagen: HTTP 503/);
});

test("Geräteliste: Filter group wird SQL über customer_group_members, Parameter als Liste, Platzhalter stimmen", () => {
  const { where, params } = deviceRoutes.allDevicesFilter({ group: "g1, g2,;;DROP TABLE x" });
  const sql = where.join(" AND ");
  assert.match(sql, /customer_group_members/);
  assert.match(sql, /e\.customer_id IN \(SELECT m\.customer_id/);
  assert.deepEqual(params, [["g1", "g2"]], "Unzulässige Kennungen fallen heraus");
  assert.equal(Math.max(...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))), params.length);
  assert.deepEqual(deviceRoutes.allDevicesFilter({ group: "" }).where, []);
  assert.deepEqual(deviceRoutes.allDevicesFilter({ group: ";;;" }).where, []);
  // zusammen mit Kunde und Suche: Platzhalter laufen weiter
  const both = deviceRoutes.allDevicesFilter({ customer: 4, group: "g1", q: "srv" });
  assert.equal(Math.max(...[...both.where.join(" ").matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))), both.params.length);
  assert.equal(deviceRoutes.parseGroupIds(Array.from({ length: 30 }, (_, i) => `g${i}`).join(",")).length, 20);
});

test("Katalog-Route: Gruppen mit Zähler, Zuordnung je Kunde, ohne Papierkorb", async () => {
  const handlers = {};
  const pool = {
    query: async (sql) => {
      if (/FROM customer_groups g/.test(sql)) return { rows: [{ id: "g1", name: "Süd", color: "blau", count: 2 }, { id: "g2", name: "Alt", color: "kaputt", count: 0 }] };
      if (/FROM customer_group_members m JOIN customers c/.test(sql)) return { rows: [{ customer_id: 1, group_id: "g1" }, { customer_id: 1, group_id: "g2" }, { customer_id: 2, group_id: "g1" }] };
      throw new Error(sql);
    },
  };
  routes.register({ get: (p, fn) => { handlers[p] = fn; } }, { pool });
  const res = { headers: {}, set(k, v) { this.headers[k] = v; }, json(b) { this.body = b; } };
  // req.scope setzt im Betrieb der Kundenkreis-Riegel (server.js); hier „System" = alle Kunden.
  await handlers["/api/customer-groups"]({ scope: require("@emha/stack-core/stack-scope").SYSTEM }, res);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body.groups.map((g) => [g.id, g.color, g.count]), [["g1", "blau", 2], ["g2", "grau", 0]]);
  assert.deepEqual(res.body.members, { 1: ["g1", "g2"], 2: ["g1"] });
  assert.match(read("customer-groups-routes.js"), /deleted_at IS NULL/);
});

test("Hilfen: Auswahl wirkt als mindestens eine, ohne Auswahl passt jeder, Unbekanntes fällt weg", () => {
  const members = { 1: ["a"], 2: ["b"], 3: ["a", "b"] };
  assert.equal(UI.matches(1, [], members), true);
  assert.equal(UI.matches(9, [], members), true);
  assert.equal(UI.matches(1, ["a"], members), true);
  assert.equal(UI.matches(2, ["a"], members), false);
  assert.equal(UI.matches(2, ["a", "b"], members), true);
  assert.equal(UI.matches(9, ["a"], members), false, "Kunde ohne Gruppe fällt bei aktivem Filter heraus");
  assert.deepEqual(UI.filterRows([{ id: 1 }, { id: 2 }, { id: 3 }], ["a"], members).map((r) => r.id), [1, 3]);
  assert.deepEqual(UI.parseIds("a, b,<x>,"), ["a", "b"]);
  assert.equal(UI.serializeIds(["a", "b"]), "a,b");
  assert.deepEqual(UI.knownOnly(["a", "weg"], [{ id: "a" }]), ["a"]);
});

test("Chips: Zustand als Zeichen und Wort, nicht nur Farbe; leer ohne Gruppen; HTML wird maskiert", () => {
  const groups = [{ id: "a", name: "Gold <b>", color: "gelb", count: 3 }, { id: "b", name: "Süd", color: "blau", count: 1 }];
  const html = UI.chipsHtml({ groups, selected: ["a"], label: "Kundengruppe" });
  assert.match(html, /aria-pressed="true"[^>]*>✓ Gold &lt;b&gt;/);
  assert.match(html, /aria-pressed="false"[^>]*>Süd/);
  assert.match(html, /role="group" aria-label="Kundengruppe"/);
  assert.match(html, /3 Kunden/);
  assert.match(html, /1 Kunde"/);
  assert.equal(UI.chipsHtml({ groups: [], selected: [] }), "");
});

test("Oberfläche: Filter in Kundenliste, RMM › Kunden und Geräteliste; Skript vor app.js", () => {
  const html = read("public", "index.html");
  assert.ok(html.indexOf("/customer-groups-ui.js") > 0 && html.indexOf("/customer-groups-ui.js") < html.indexOf("/app.js"));
  const app = require("./test/app-source").appSource();
  assert.match(app, /id="kunden-groups"/);
  assert.match(app, /label: "Kundengruppe"/);
  assert.match(app, /filterRows\(rows, kundenGroupSel/);
  const dash = read("public", "rmm-dashboard-ui.js");
  assert.match(dash, /id="rmm-cust-groups"/);
  assert.match(dash, /gruppe/);
  assert.match(dash, /Kundengruppe/);
  const dev = read("public", "device-table-ui.js");
  assert.match(dev, /id="dt-groups"/);
  assert.match(dev, /Kundengruppe/);
  const files = read("public", "device-file-ui.js");
  assert.match(files, /q\.get\("gruppe"\)/);
  assert.match(files, /"group"\]\) if \(f\[k\]\)/);
  // Dass customer-groups-routes.js ins Image kommt, prüft scripts/test/dockerfiles.test.js (COPY . .).
  assert.match(read("rmm", "engines.js"), /require\("\.\.\/customer-groups-routes"\)\.register/);
  assert.match(read("server.js"), /groupsSync\.pull\(\)/);
});

test("RMM › Kunden: Gruppenfilter mit echten Kennungen (UUID-Gruppen, numerische Kunden) blendet Zeilen aus; mehrere Gruppen = Vereinigung", () => {
  const G = { gold: "824b66a0-10de-496e-8fc2-0a2dbd2d36ee", sued: "60f8a881-ae76-4ff2-a920-2a934f431d33", ohne: "19168fc9-5b69-45aa-9c26-27e21c810016" };
  const members = { 33: [G.gold, G.sued], 34: [G.sued], 35: [G.ohne] };
  const rows = [{ id: 35 }, { id: 33 }, { id: 34 }];
  const ids = (sel) => UI.filterRows(rows, UI.parseIds(sel), members).map((r) => r.id);
  assert.deepEqual(ids(G.gold), [33]);
  assert.deepEqual(ids(G.sued), [33, 34]);
  assert.deepEqual(ids(G.ohne), [35]);
  assert.deepEqual(ids(`${G.sued},${G.ohne}`), [35, 33, 34], "mehrere Chips = mindestens eine Gruppe (alle drei Kunden)");
  // Die Zeile trägt die Kunden-Kennung, gegen die der Browser filtert (data-customer-id, String-Abgleich in matches).
  assert.match(read("public", "rmm-dashboard-ui.js"), /data-customer-id="\$\{c\.id\}"/);
  assert.equal(UI.matches("33", [G.gold], members), true);
});
