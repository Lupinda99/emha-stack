"use strict";
// Suche im Änderungsverlauf (lib/audit-search.js): „enthält“ und, in Anführungszeichen, genau dieser Begriff. Mit TEST_DB=1 auch gegen
// Postgres, weil Lookbehind und [[:alnum:]] dort anders gelten als in JavaScript.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { auditTextSearch } = require("./audit-search");
const { enabled, freshDb } = require("../test-db");

test("ohne Anführungszeichen: enthält, Platzhalter entschärft", () => {
  const s = auditTextSearch("50%_x", 3);
  assert.equal(s.param, "%50\\%\\_x%");
  assert.equal(s.sql, "(entity_name ILIKE $3 OR detail ILIKE $3 OR actor ILIKE $3 OR customer_name ILIKE $3)");
});

test("in Anführungszeichen: ganzer Begriff, Sonderzeichen wörtlich, fehlendes Schlusszeichen erlaubt", () => {
  const s = auditTextSearch('"Rack (alt) 1.0"', 1);
  assert.match(s.sql, /^\(entity_name ~\* \$1 OR /);
  assert.ok(s.param.includes("Rack \\(alt\\) 1\\.0"));
  assert.equal(auditTextSearch('"Verteiler 1', 1).param, auditTextSearch('"Verteiler 1"', 1).param);
  assert.ok(auditTextSearch('"19" Schrank"', 1).param.includes('19" Schrank'));
  assert.equal(auditTextSearch('"', 1).param, '%"%', "ein einzelnes Zeichen ist keine leere Suche");
});

test("gegen Postgres: Verteiler 1 trifft nicht Verteiler 10", { skip: !enabled }, async () => {
  const db = await freshDb();
  try {
    const hits = async (text) => {
      const s = auditTextSearch(text, 1);
      const { rows } = await db.pool.query(`SELECT id FROM (VALUES
        (1, 'B Port 7 ↔ S Port 21', 'Schrank Verteiler 1', 'Anna', 'Kunde'),
        (2, 'B Port 8 ↔ S Port 22', 'Schränke Verteiler 1 und Verteiler 2', 'Anna', 'Kunde'),
        (3, 'B Port 9 ↔ S Port 23', 'Schrank Verteiler 10', 'Anna', 'Kunde'),
        (4, 'Rack (alt)', '', 'Anna', 'Kunde')) AS t(id, entity_name, detail, actor, customer_name) WHERE ${s.sql} ORDER BY id`, [s.param]);
      return rows.map((r) => r.id);
    };
    assert.deepEqual(await hits('"verteiler 1"'), [1, 2]);
    assert.deepEqual(await hits("Verteiler 1"), [1, 2, 3]);
    assert.deepEqual(await hits('"Rack (alt)"'), [4]);
  } finally {
    await db.drop();
  }
});
