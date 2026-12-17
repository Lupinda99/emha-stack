// Umbau Arbeitsansichten (2026-09-30): Vertrag mit der Seitenleiste (sidebarViewItems), eigene
// Ansichten über `view=u<id>` — reine Funktionen aus
// public/saved-views.js, im vm-Kontext geladen (Browser-Datei ohne Exporte).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
const ctx = vm.createContext({ URLSearchParams, stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) }); // Zeichen: shared/icons.js liegt in der App-CI nicht im Container, daher eine Attrappe
vm.runInContext(`${src}\nthis.api = { hashListFilter, sidebarViewItemsFrom };`, ctx);
const { hashListFilter, sidebarViewItemsFrom } = ctx.api;
const plain = (v) => JSON.parse(JSON.stringify(v));

const BUILTIN = [
  { key: "waiting", name: "Wartet auf Kunde > 3 Tage", filter: { status: "wartet_kunde", staleDays: "3" } },
  { key: "sla", name: "SLA in Gefahr", filter: { sla: "gefahr" } },
];
const OWN = [{ id: 7, name: "Meine kritischen" }, { id: 12, name: "Werkstatt offen" }];

test("sidebarViewItems: eingebaute und eigene Ansichten als Links in die Liste", () => {
  const items = plain(sidebarViewItemsFrom(BUILTIN, OWN, "#/tickets?umfang=mir"));
  assert.deepEqual(items.map((i) => i.key), ["waiting", "sla", "u7", "u12"]);
  assert.deepEqual(items.map((i) => i.href), ["#/tickets?view=waiting", "#/tickets?view=sla", "#/tickets?view=u7", "#/tickets?view=u12"]);
  assert.deepEqual(items.map((i) => i.label), ["Wartet auf Kunde > 3 Tage", "SLA in Gefahr", "Meine kritischen", "Werkstatt offen"]);
  assert.ok(items.every((i) => i.current === false), "ohne view= ist keine Ansicht aktiv");
});

test("sidebarViewItems: aktiv ist die Ansicht aus der Adresse — auf Liste, Board und Planung", () => {
  const cur = (hash) => plain(sidebarViewItemsFrom(BUILTIN, OWN, hash)).filter((i) => i.current).map((i) => i.key);
  assert.deepEqual(cur("#/tickets?view=sla"), ["sla"]);
  assert.deepEqual(cur("#/board?view=u12&umfang=alle"), ["u12"]);
  assert.deepEqual(cur("#/planung?view=waiting&wartungen=1"), ["waiting"]);
  assert.deepEqual(cur("#/tickets/35"), [], "in der Akte ist keine Ansicht aktuell");
  assert.deepEqual(cur("#/tickets?view=gibtsnicht"), []);
  assert.deepEqual(cur("#/admin?view=sla"), [], "andere Seiten markieren nichts");
  assert.deepEqual(cur(""), []);
});

test("sidebarViewItems: ohne geladene eigene Ansichten nur die eingebauten", () => {
  assert.equal(sidebarViewItemsFrom(BUILTIN, [], "#/tickets").length, 2);
  assert.equal(sidebarViewItemsFrom([], undefined, "#/tickets").length, 0);
});

test("view=u<id> merkt die eigene Ansicht zum späteren Auflösen vor", () => {
  assert.deepEqual(plain(hashListFilter("view=u7", BUILTIN)), { ownView: "7" });
  assert.deepEqual(plain(hashListFilter("view=u7&sla=gerissen", BUILTIN)), { ownView: "7", sla: "verletzt" });
  assert.deepEqual(plain(hashListFilter("view=sla", BUILTIN)), { sla: "gefahr" }, "eingebaute Ansicht wie bisher");
  assert.equal(hashListFilter("view=u", BUILTIN), null);
  assert.equal(hashListFilter("view=ux7", BUILTIN), null);
  assert.equal(hashListFilter("view=u12345678901", BUILTIN), null, "keine beliebig langen Kennungen");
});
