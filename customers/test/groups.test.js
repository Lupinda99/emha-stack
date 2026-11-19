// Kundengruppen (Paket rl-sms-kundengruppen, Migration 20): Tabellen, Validierung (Name <= 60, Farbe aus
// dem festen Satz), Routen mit Recht „Stammdaten bearbeiten“, Versionszähler steigt bei JEDER Änderung
// (sonst kommt sie nie in den Sync), Sync-Payload mit groups je Kunde und Katalog, Listenfilter, Merge.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-groups-");
const { createApp } = require("../server");
const { getDb, MIGRATIONS, currentVersion } = require("../lib/db");
const GROUPS = require("../lib/groups");
const V = require("../lib/validate");

let server;
let base = "";
const call = caller(() => base);
const ADMIN = AUTH;
const INTERNAL = require("@emha/stack-core/service-auth-testkit").headers("doku", "customers", { "X-Actor": "system", "X-Origin-App": "doku" }); // Dienst-Token (vf-w3b-auth)

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const mkCustomer = async (name) => (await call("POST", "/api/customers", { headers: ADMIN, body: { name } })).data.customer;
const syncRow = async (id) => (await call("GET", "/api/internal/customers?since=0", { headers: INTERNAL })).data.customers.find((c) => c.id === id);

test("Migration 20: Tabellen da, Nummer 20 belegt, name_norm eindeutig", () => {
  const db = getDb();
  assert.ok(MIGRATIONS.some((m) => m.version === 20));
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 20").get());
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'customer_group%'").all().map((r) => r.name).sort();
  assert.deepEqual(names, ["customer_group_members", "customer_groups"]);
  const cols = db.prepare("PRAGMA table_info(customer_groups)").all().map((c) => c.name);
  for (const c of ["id", "name", "name_norm", "color", "sort", "created_at"]) assert.ok(cols.includes(c), c);
});

test("Farbsatz der Gruppen ist der Token-Satz der Tags", () => {
  assert.deepEqual(GROUPS.COLORS, V.TAG_COLORS);
});

test("Validierung: Name 1 bis 60 Zeichen, Farbe aus dem Satz, Sortierung ganzzahlig", () => {
  assert.equal(GROUPS.validateGroup({ name: "Region Süd", color: "blau" }).value.name, "Region Süd");
  assert.equal(GROUPS.validateGroup({ name: "  Doppelt   Leer  " }).value.name, "Doppelt Leer");
  assert.equal(GROUPS.validateGroup({ name: "x" }).value.color, "grau", "Vorgabe grau");
  assert.match(GROUPS.validateGroup({ name: "" }).error, /Name/);
  assert.match(GROUPS.validateGroup({}).error, /Name/);
  assert.match(GROUPS.validateGroup({ name: "a".repeat(61) }).error, /60/);
  assert.equal(GROUPS.validateGroup({ name: "a".repeat(60) }).error, undefined);
  assert.match(GROUPS.validateGroup({ name: "ok", color: "pink" }).error, /Farbe/);
  assert.match(GROUPS.validateGroup({ name: "ok", sort: 1.5 }).error, /Sortierung/);
  assert.match(GROUPS.validateGroup({ name: "bö\u0000se" }).error, /Zeichen/);
  assert.equal(GROUPS.validateGroup({ color: "rot" }, { partial: true }).value.color, "rot");
  assert.equal(GROUPS.validateGroup({ color: "rot" }, { partial: true }).value.name, undefined);
});

test("Routen: anlegen, doppelter Name ohne Groß/Klein ist 409, umbenennen, Farbe, löschen", async () => {
  const a = await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Wartungsvertrag Gold", color: "gelb" } });
  assert.equal(a.status, 201);
  assert.equal(a.data.group.color, "gelb");
  assert.ok(a.data.group.id);
  const dup = await call("POST", "/api/groups", { headers: ADMIN, body: { name: "  wartungsvertrag   GOLD " } });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /gibt es schon/);
  assert.equal((await call("POST", "/api/groups", { headers: ADMIN, body: { name: "x".repeat(61) } })).status, 400);
  assert.equal((await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Gut", color: "lila" } })).status, 400);
  const list = await call("GET", "/api/groups", { headers: USER });
  assert.equal(list.status, 200, "Lesen für alle mit App-Zugang");
  assert.deepEqual(list.data.colors, V.TAG_COLORS);
  assert.ok(list.data.groups.some((g) => g.name === "Wartungsvertrag Gold" && g.count === 0));
  const patch = await call("PATCH", `/api/groups/${a.data.group.id}`, { headers: ADMIN, body: { name: "Wartung Gold", color: "blau" } });
  assert.equal(patch.status, 200);
  assert.deepEqual([patch.data.group.name, patch.data.group.color], ["Wartung Gold", "blau"]);
  const other = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Anders" } })).data.group;
  assert.equal((await call("PATCH", `/api/groups/${other.id}`, { headers: ADMIN, body: { name: "wartung gold" } })).status, 409);
  assert.equal((await call("PATCH", `/api/groups/${other.id}`, { headers: ADMIN, body: { color: "pink" } })).status, 400);
  assert.equal((await call("PATCH", "/api/groups/gibt-es-nicht", { headers: ADMIN, body: { name: "x" } })).status, 404);
  assert.equal((await call("DELETE", `/api/groups/${other.id}`, { headers: ADMIN })).status, 200);
  assert.equal((await call("DELETE", `/api/groups/${other.id}`, { headers: ADMIN })).status, 404);
});

test("Recht: ohne „Stammdaten bearbeiten“ kein Ändern (403), Admin darf", async () => {
  // USER hat keine Rollenauskunft (settings nicht gesetzt) → alle Rechte; der Katalogweg wird in perms-Tests geprüft.
  // Hier zählt: die Regel steht in der Tabelle.
  const { ruleFor } = require("../lib/permissions");
  assert.equal(ruleFor("POST", "/api/groups"), "customers.bearbeiten");
  assert.equal(ruleFor("PATCH", "/api/groups/abc"), "customers.bearbeiten");
  assert.equal(ruleFor("DELETE", "/api/groups/abc"), "customers.bearbeiten");
  assert.equal(ruleFor("PUT", "/api/customers/abc/groups"), "customers.bearbeiten");
  assert.equal(ruleFor("GET", "/api/groups"), null);
});

test("Zuordnung: Versionszähler steigt, Sync liefert groups je Kunde und den Katalog", async () => {
  const c = await mkCustomer("Gruppen Test GmbH");
  const g1 = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Region Süd", color: "gruen" } })).data.group;
  const g2 = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Ohne Vertrag", color: "rot" } })).data.group;
  const v0 = currentVersion(getDb());
  const before = (await syncRow(c.id)).version;

  const put = await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: [g1.id, g2.id] } });
  assert.equal(put.status, 200);
  assert.deepEqual(put.data.customer.groups.map((g) => g.name).sort(), ["Ohne Vertrag", "Region Süd"]);
  assert.ok(currentVersion(getDb()) > v0, "globaler Zähler steigt");
  const row = await syncRow(c.id);
  assert.ok(row.version > before, "Version des Kunden steigt — sonst kommt die Änderung nie in den Sync");
  assert.deepEqual(Object.keys(row.groups[0]).sort(), ["color", "id", "name"], "Payload: nur {id,name,color}");
  assert.deepEqual(row.groups.map((g) => g.id).sort(), [g1.id, g2.id].sort());

  // Dieselbe Auswahl noch einmal: nichts ändert sich, keine neue Version.
  const same = await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: [g2.id, g1.id] } });
  assert.equal(same.status, 200);
  assert.equal((await syncRow(c.id)).version, row.version);

  // Pull mit since = aktueller Stand liefert den Kunden nicht noch einmal; Katalog kommt immer mit.
  const pull = (await call("GET", `/api/internal/customers?since=${row.version}`, { headers: INTERNAL })).data;
  assert.ok(!pull.customers.some((x) => x.id === c.id));
  assert.ok(Array.isArray(pull.groups));
  assert.ok(pull.groups.some((g) => g.id === g1.id && g.name === "Region Süd" && g.color === "gruen"));

  // Entfernen einer Gruppe: wieder neue Version, Kunde trägt nur noch die andere.
  const drop = await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: [g1.id] } });
  assert.equal(drop.data.customer.groups.length, 1);
  assert.ok((await syncRow(c.id)).version > row.version);
});

test("Zuordnung ablehnend: unbekannte Gruppe, falscher Typ, zu viele, endgültig gelöschter Kunde", async () => {
  const c = await mkCustomer("Ablehnung AG");
  const g = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Abl-Gruppe" } })).data.group;
  const v = (await syncRow(c.id)).version;
  assert.equal((await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: [g.id, "gibt-es-nicht"] } })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: "alle" } })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: Array.from({ length: 51 }, (_, i) => `g${i}`) } })).status, 400);
  assert.equal((await call("PUT", "/api/customers/gibt-es-nicht/groups", { headers: ADMIN, body: { groupIds: [] } })).status, 404);
  assert.equal((await syncRow(c.id)).version, v, "nichts halb gespeichert, keine neue Version");
  assert.deepEqual((await syncRow(c.id)).groups, []);
});

test("Gruppe umbenennen, umfärben oder löschen erhöht die Version aller Mitglieder", async () => {
  const a = await mkCustomer("Mitglied Eins");
  const b = await mkCustomer("Mitglied Zwei");
  const out = await mkCustomer("Nicht Mitglied");
  const g = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "Wird umbenannt" } })).data.group;
  await call("PUT", `/api/customers/${a.id}/groups`, { headers: ADMIN, body: { groupIds: [g.id] } });
  await call("PUT", `/api/customers/${b.id}/groups`, { headers: ADMIN, body: { groupIds: [g.id] } });
  const v = { a: (await syncRow(a.id)).version, b: (await syncRow(b.id)).version, out: (await syncRow(out.id)).version };
  await call("PATCH", `/api/groups/${g.id}`, { headers: ADMIN, body: { name: "Neu benannt", color: "rot" } });
  assert.ok((await syncRow(a.id)).version > v.a);
  assert.ok((await syncRow(b.id)).version > v.b);
  assert.equal((await syncRow(out.id)).version, v.out, "Unbeteiligte bleiben");
  assert.equal((await syncRow(a.id)).groups[0].name, "Neu benannt");
  const v2 = { a: (await syncRow(a.id)).version };
  assert.equal((await call("DELETE", `/api/groups/${g.id}`, { headers: ADMIN })).status, 200);
  assert.ok((await syncRow(a.id)).version > v2.a);
  assert.deepEqual((await syncRow(a.id)).groups, []);
  const cat = (await call("GET", "/api/internal/customers?since=0", { headers: INTERNAL })).data.groups;
  assert.ok(!cat.some((x) => x.id === g.id), "Katalog ohne die gelöschte Gruppe");
});

test("Kundenliste: Filter Gruppe (mehrere) und „-“ = ohne Gruppe; Zähler im Katalog", async () => {
  const x = await mkCustomer("Filter Alpha");
  const y = await mkCustomer("Filter Beta");
  const z = await mkCustomer("Filter Gamma");
  const g1 = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "F-Eins" } })).data.group;
  const g2 = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "F-Zwei" } })).data.group;
  await call("PUT", `/api/customers/${x.id}/groups`, { headers: ADMIN, body: { groupIds: [g1.id] } });
  await call("PUT", `/api/customers/${y.id}/groups`, { headers: ADMIN, body: { groupIds: [g2.id] } });
  const names = async (qs) => (await call("GET", `/api/customers?q=Filter&${qs}`, { headers: ADMIN })).data.customers.map((c) => c.name).sort();
  assert.deepEqual(await names(`group=${g1.id}`), ["Filter Alpha"]);
  assert.deepEqual(await names(`group=${g1.id},${g2.id}`), ["Filter Alpha", "Filter Beta"]);
  assert.deepEqual(await names("group=-"), ["Filter Gamma"]);
  assert.deepEqual(await names("group=gibt-es-nicht"), [], "unbekannte Gruppe: leer, kein Fehler");
  const cat = (await call("GET", "/api/groups", { headers: ADMIN })).data.groups;
  assert.equal(cat.find((g) => g.id === g1.id).count, 1);
  void z;
});

test("Zusammenführen: Gruppen der Quelle gehen als Vereinigung an das Ziel", async () => {
  const src = await mkCustomer("Merge Quelle");
  const tgt = await mkCustomer("Merge Ziel");
  const ga = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "M-A" } })).data.group;
  const gb = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "M-B" } })).data.group;
  await call("PUT", `/api/customers/${src.id}/groups`, { headers: ADMIN, body: { groupIds: [ga.id, gb.id] } });
  await call("PUT", `/api/customers/${tgt.id}/groups`, { headers: ADMIN, body: { groupIds: [gb.id] } });
  const m = await call("POST", `/api/customers/${src.id}/merge`, { headers: ADMIN, body: { targetId: tgt.id } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.deepEqual((await syncRow(tgt.id)).groups.map((g) => g.name).sort(), ["M-A", "M-B"]);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM customer_group_members WHERE customer_id = ?").get(src.id).n, 0);
});

test("Endgültig löschen entfernt die Zuordnungen", async () => {
  const c = await mkCustomer("Purge Gruppen");
  const g = (await call("POST", "/api/groups", { headers: ADMIN, body: { name: "P-Gruppe" } })).data.group;
  await call("PUT", `/api/customers/${c.id}/groups`, { headers: ADMIN, body: { groupIds: [g.id] } });
  await call("DELETE", `/api/customers/${c.id}`, { headers: ADMIN });
  const p = await call("POST", `/api/customers/${c.id}/purge`, { headers: ADMIN });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM customer_group_members WHERE customer_id = ?").get(c.id).n, 0);
});

test("Oberfläche: Gruppen als Wort/Chip in der Kundenakte, Filter in der Liste, Verwaltung als Dialog", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "groups.js"), "utf8");
  for (const word of ["Kundengruppen", "Gruppen ändern", "Gruppe hinzufügen", "Gruppen verwalten", "stackDialog"]) assert.ok(src.includes(word), `fehlt: ${word}`);
  assert.ok(!/\balert\(|\bconfirm\(\s*[`"']/.test(src), "kein natives alert/confirm");
  assert.ok(!/onclick=|style=/.test(src));
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.ok(html.includes("/groups.js"), "Skript eingebunden");
  assert.ok(html.indexOf("/groups.js") < html.indexOf("/app.js"), "vor app.js");
});
