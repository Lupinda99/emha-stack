"use strict";
// Geräte-Suche (Paket rl-suche-bericht): MAC-Normalisierung, Suchbegriff, SQL-Bausteine.
// Das echte SQL gegen eine Datenbank prüft device-search-db.test.js (nur mit TEST_DB=1).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const S = require("./lib/device-search");

test("normalizeMacQuery: aa:bb, AA-BB, aabb und aabb.ccdd sind dasselbe", () => {
  assert.equal(S.normalizeMacQuery("aa:bb"), "aabb");
  assert.equal(S.normalizeMacQuery("AA-BB"), "aabb");
  assert.equal(S.normalizeMacQuery("aabb"), "aabb");
  assert.equal(S.normalizeMacQuery("aabb.ccdd"), "aabbccdd");
  assert.equal(S.normalizeMacQuery("  00:1A:2b:3C:4d:5E "), "001a2b3c4d5e");
  assert.equal(S.normalizeMacQuery("AA BB CC"), "aabbcc");
});

test("normalizeMacQuery: zu kurz oder kein Hex ist keine MAC-Suche", () => {
  assert.equal(S.normalizeMacQuery("aa"), null, "unter vier Hexzeichen");
  assert.equal(S.normalizeMacQuery("aa:b"), null);
  assert.equal(S.normalizeMacQuery("server"), null);
  assert.equal(S.normalizeMacQuery("srv01"), null, "enthält Zeichen außerhalb von Hex");
  assert.equal(S.normalizeMacQuery("aa:bb:xx"), null);
  assert.equal(S.normalizeMacQuery(""), null);
  assert.equal(S.normalizeMacQuery(null), null);
  assert.equal(S.normalizeMacQuery("aa:bb:cc:dd:ee:ff:00:11:22"), null, "mehr als eine MAC");
});

test("escapeLike: % _ und Backslash sind Text", () => {
  assert.equal(S.escapeLike("100%_a\\b"), "100\\%\\_a\\\\b");
  assert.equal(S.escapeLike("abc"), "abc");
});

test("parseSearch: Muster, MAC-Muster, Benutzer erst ab drei Zeichen und nur mit RMM-Recht", () => {
  const p = S.parseSearch("  aa-bb ", { rmm: true });
  assert.equal(p.text, "aa-bb");
  assert.equal(p.like, "%aa-bb%");
  assert.equal(p.macLike, "%aabb%");
  assert.equal(p.userLike, "%aa-bb%");
  // Zwei Zeichen: kein Benutzer-Teilstring.
  const short = S.parseSearch("mo", { rmm: true });
  assert.equal(short.userLike, null);
  assert.equal(short.macLike, null);
  // Ohne RMM-Recht nie.
  assert.equal(S.parseSearch("mueller", { rmm: false }).userLike, null);
  assert.equal(S.parseSearch("mueller").userLike, null);
  // Wildcards werden entschärft, auch im Benutzermuster.
  assert.equal(S.parseSearch("a%_b", { rmm: true }).userLike, "%a\\%\\_b%");
  assert.equal(S.parseSearch("a".repeat(300), { rmm: true }).text.length, 100);
});

test("parseSearch: leerer Begriff → null", () => {
  assert.equal(S.parseSearch("   ", { rmm: true }), null);
  assert.equal(S.parseSearch(undefined, { rmm: true }), null);
});

function build(q, opts = {}, extra = {}) {
  const params = [101];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const search = S.parseSearch(q, { rmm: opts.rmm });
  const m = S.buildMatch(search, { add, idExpr: "gd.id", serialExpr: "gd.serial", direct: (like) => `gd.name ILIKE ${like}`, ...extra });
  return { m, params };
}

test("buildMatch: jede Trefferart steht in WHERE und im Hinweis", () => {
  const { m, params } = build("aa:bb", { rmm: true });
  assert.match(m.where, /gd\.name ILIKE \$2/);
  assert.match(m.where, /gd\.serial ILIKE \$2/);
  assert.match(m.where, /regexp_replace\(lower\(gm\.mac_adresse\), '\[\^0-9a-f,\]', '', 'g'\) LIKE \$3/);
  assert.match(m.where, /tag_assignments/);
  assert.match(m.where, /rmm_agents/);
  assert.match(m.where, /rmm_device_metrics/);
  for (const w of ["Seriennummer", "MAC", "Hostname", "Benutzer", "Tag"]) assert.ok(m.reason.includes(`'${w}'`), w);
  // Reihenfolge der Parameter: Muster, MAC-Muster; das Benutzermuster ist dasselbe Muster wie das erste.
  assert.deepEqual(params, [101, "%aa:bb%", "%aabb%"]);
  // Direkte Treffer bekommen keinen Hinweis.
  assert.match(m.reason, /^CASE WHEN \(gd\.name ILIKE \$2\) THEN NULL/);
});

test("buildMatch: ohne MAC-Muster keine MAC-Klausel, ohne RMM-Recht kein Benutzer und kein Hostname", () => {
  const { m, params } = build("müller", { rmm: false });
  assert.ok(!/gm\.mac_adresse/.test(m.where));
  assert.ok(!/rmm_device_metrics/.test(m.where));
  assert.ok(!/rmm_agents/.test(m.where));
  assert.match(m.where, /tag_assignments/);
  assert.deepEqual(params, [101, "%müller%"]);
  assert.ok(!m.reason.includes("'Benutzer'"));
  assert.ok(!m.reason.includes("'MAC'"));
});

test("buildMatch: nur Zusatztreffer (Palette) lässt die direkten Felder weg", () => {
  const { m } = build("kasse", { rmm: true }, { direct: null });
  assert.ok(!/gd\.name ILIKE/.test(m.where));
  assert.equal(m.where, m.extWhere);
  assert.match(m.reason, /^CASE WHEN /);
  assert.ok(!/THEN NULL/.test(m.reason), "ohne direkte Felder gibt es keinen Hinweis-freien Zweig");
});

test("buildMatch: Seriennummer lässt sich abschalten (Palette ohne Recht)", () => {
  const { m } = build("abc123", { rmm: false }, { serialExpr: null });
  assert.ok(!/serial/.test(m.where));
  assert.ok(!m.reason.includes("'Seriennummer'"));
});

test("reasonText: Hinweis fürs Gerät, leer bei direktem Treffer", () => {
  assert.equal(S.reasonText("MAC"), "Treffer: MAC");
  assert.equal(S.reasonText(""), "");
  assert.equal(S.reasonText(null), "");
  assert.equal(S.reasonText("Etwas anderes"), "", "nur bekannte Gründe");
});
