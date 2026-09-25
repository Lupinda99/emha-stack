"use strict";
// K1 (Tiefe-Runde 2026-09-26): Kundenbezug über die zentrale Kennung statt über den gespeicherten
// Namen — Verzeichnis (Aliase/Namen), Filterklausel, Auflösung und nachträgliche Verknüpfung.
const test = require("node:test");
const assert = require("node:assert/strict");
const { directoryOf, normalizeCustomerName, EMPTY_DIRECTORY } = require("../lib/customersProxy");
const { customerScopeClause, resolveCustomerScope } = require("../lib/visibility");
const { planCustomerLinks, centralIdForName } = require("../lib/customerLink");
const { buildSummaryWhere } = require("../lib/customersInternal");

// "Alt GmbH" (a) wurde in "Neu GmbH" (b) zusammengeführt; b hieß früher anders, der Kundenstamm
// liefert aber nur den aktuellen Namen. "Doppelt" gibt es zweimal (d1, d2). t liegt im Papierkorb.
const rows = [
  { id: "a", name: "Alt GmbH", mergedInto: "b", deletedAt: "2026-09-20" },
  { id: "b", name: "Neu GmbH", status: "aktiv" },
  { id: "d1", name: "Doppelt KG" },
  { id: "d2", name: "doppelt  kg" },
  { id: "t", name: "Weg AG", deletedAt: "2026-09-01" },
];
const dir = directoryOf(rows);

test("normalizeCustomerName: Groß/klein und Mehrfach-Leerzeichen egal", () => {
  assert.equal(normalizeCustomerName("  Doppelt   KG "), "doppelt kg");
  assert.equal(normalizeCustomerName(null), "");
});

test("directoryOf: Aliase und Namen je Endkunde, Namensindex ohne Papierkorb", () => {
  assert.deepEqual([...dir.aliases.get("b")].sort(), ["a", "b"]);
  assert.deepEqual([...dir.aliasNames.get("b")].sort(), ["alt gmbh", "neu gmbh"]);
  assert.deepEqual([...dir.byName.get("alt gmbh")], ["b"], "alter Name führt zum Endkunden");
  assert.deepEqual([...dir.byName.get("doppelt kg")].sort(), ["d1", "d2"]);
  assert.equal(dir.byName.has("weg ag"), false, "Papierkorb ist kein Ziel für den Namensabgleich");
  assert.equal(dir.available, true);
  assert.equal(EMPTY_DIRECTORY.available, false);
});

test("resolveCustomerScope: Kennung → Endkunde samt Aliasen; zusammengeführte Quelle → Endkunde", () => {
  const byId = resolveCustomerScope({ centralId: "b" }, dir, normalizeCustomerName);
  assert.equal(byId.centralId, "b");
  assert.deepEqual(byId.ids.sort(), ["a", "b"]);
  const bySource = resolveCustomerScope({ centralId: "a" }, dir, normalizeCustomerName);
  assert.equal(bySource.centralId, "b");
  const unknown = resolveCustomerScope({ centralId: "zzz" }, dir, normalizeCustomerName);
  assert.deepEqual(unknown, { centralId: "zzz", ids: ["zzz"], names: [] });
});

test("resolveCustomerScope: Name eindeutig → Kennung; mehrdeutig/unbekannt → nur Name; nichts → null", () => {
  const old = resolveCustomerScope({ name: "Alt GmbH" }, dir, normalizeCustomerName);
  assert.equal(old.centralId, "b", "alter Name findet den umbenannten/zusammengeführten Kunden");
  assert.ok(old.ids.includes("a") && old.ids.includes("b"));
  const amb = resolveCustomerScope({ name: "Doppelt KG" }, dir, normalizeCustomerName);
  assert.deepEqual(amb, { centralId: null, ids: [], names: ["doppelt kg"] });
  assert.equal(resolveCustomerScope({}, dir), null);
  assert.equal(resolveCustomerScope({ centralId: ["x"], name: 5 }, dir), null, "nur Text zählt (kein 500 bei Arrays)");
  // Ohne Kundenstamm (leeres Verzeichnis) bleibt der Name der Filter — Verhalten wie bisher.
  assert.deepEqual(resolveCustomerScope({ name: "Neu GmbH" }, EMPTY_DIRECTORY, normalizeCustomerName).names, ["neu gmbh"]);
});

test("customerScopeClause: alle + eigene Kundeneinträge per Kennung, Name nur für Einträge ohne Kennung", () => {
  const c = customerScopeClause({ ids: ["a", "b"], names: ["neu gmbh"] }, 3);
  assert.match(c.sql, /visibility = 'alle'/);
  assert.match(c.sql, /customer_central_id = ANY\(\$3::text\[\]\)/);
  assert.match(c.sql, /customer_central_id IS NULL AND lower\(regexp_replace\(normalize\(btrim\(customer\), NFC\), '\\s\+', ' ', 'g'\)\) = ANY\(\$4::text\[\]\)/);
  assert.deepEqual(c.params, [["a", "b"], ["neu gmbh"]]);
  const prefixed = customerScopeClause({ ids: ["b"], names: [] }, 1, "e.");
  assert.equal(prefixed.sql, "(e.visibility = 'alle' OR (e.visibility = 'kunde' AND (e.customer_central_id = ANY($1::text[]))))");
  assert.equal(customerScopeClause({ ids: [], names: [] }, 1), null);
  assert.equal(customerScopeClause(null, 1), null);
});

test("planCustomerLinks: eindeutig verknüpfen, mehrdeutig/unbekannt melden, ohne Verzeichnis nichts tun", () => {
  const plan = planCustomerLinks(
    [
      { id: 1, customer: "Neu GmbH" },
      { id: 2, customer: "alt gmbh" },
      { id: 3, customer: "Doppelt KG" },
      { id: 4, customer: "Tippfehler GmbH" },
      { id: 5, customer: "   " },
    ],
    dir
  );
  assert.deepEqual(plan.links, [
    { id: 1, centralId: "b" },
    { id: 2, centralId: "b" },
  ]);
  assert.deepEqual(plan.issues.map((i) => [i.id, i.reason]), [
    [3, "mehrdeutig"],
    [4, "unbekannt"],
  ]);
  assert.deepEqual(plan.issues[0].candidates.map((c) => c.id).sort(), ["d1", "d2"]);
  const off = planCustomerLinks([{ id: 1, customer: "Neu GmbH" }], EMPTY_DIRECTORY);
  assert.equal(off.skipped, true);
  assert.deepEqual(off.links, []);
  assert.deepEqual(off.issues, [], "ohne Kundenstamm nie alles als „unbekannt“ melden");
});

test("Review: gleichnamiger Kunde im Papierkorb macht den Namen mehrdeutig („Weg GmbH“ gelöscht + neu)", () => {
  const d = directoryOf([
    { id: "w-alt", name: "Weg GmbH", deletedAt: "2026-09-01" },
    { id: "w-neu", name: "Weg GmbH" },
    { id: "m-src", name: "Früher AG", mergedInto: "m-alt" },
    { id: "m-alt", name: "Später AG", deletedAt: "2026-09-02" },
    { id: "f", name: "Früher AG" },
  ]);
  assert.ok(d.trashedNames.has("weg gmbh"));
  const plan = planCustomerLinks([{ id: 1, customer: "Weg GmbH" }, { id: 2, customer: "Früher AG" }], d);
  assert.deepEqual(plan.links, [], "nie mit dem neuen gleichnamigen Kunden verknüpfen");
  assert.deepEqual(plan.issues.map((i) => [i.id, i.reason]), [[1, "mehrdeutig"], [2, "mehrdeutig"]]);
  assert.ok(plan.issues[0].candidates.some((c) => /Papierkorb/.test(c.name)));
  assert.equal(centralIdForName("Weg GmbH", d), null);
  assert.deepEqual(resolveCustomerScope({ name: "Weg GmbH" }, d, normalizeCustomerName), { centralId: null, ids: [], names: ["weg gmbh"] });
});

test("centralIdForName: nur bei eindeutigem Treffer", () => {
  assert.equal(centralIdForName("Neu GmbH", dir), "b");
  assert.equal(centralIdForName("Doppelt KG", dir), null);
  assert.equal(centralIdForName("Neu GmbH", null), null);
});

test("buildSummaryWhere: Liste von Kennungen (Endkunde + zusammengeführte Quellen)", () => {
  assert.deepEqual(buildSummaryWhere(["a", "b"], undefined), { sql: "customer_central_id = ANY($1::text[])", params: [["a", "b"]] });
  const withName = buildSummaryWhere(["b"], " Neu GmbH ");
  assert.equal(withName.params[1], "Neu GmbH");
  assert.match(withName.sql, /customer_central_id IS NULL AND/);
});
