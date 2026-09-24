// Review 2026-09-24, Befund 10: die IPv6-Kürzung im Prüfprotokoll muss die Adresse ERST vollständig
// ausschreiben, bevor sie das /48-Präfix bildet -- vorher nahm ein naiver Split an ":" bei
// verkürzten Nullgruppen ("::") die falschen Gruppen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ipPrefix } = require("../lib/audit");

test("IPv4 bleibt wie bisher auf /24 gekürzt", () => {
  assert.equal(ipPrefix("203.0.113.42"), "203.0.113.0/24");
});

test("IPv6: zwei Adressen desselben /48-Netzes mit unterschiedlich vielen führenden Nullgruppen ergeben dasselbe Präfix", () => {
  // Vorher (naiver Split an ":", Nullgruppen gefiltert): "2001:db8::1" -> "2001:db8:1::/48"
  // (FALSCH -- das ist die letzte Gruppe, nicht die dritte). Nach dem Fix: beide Adressen liegen
  // wirklich im selben /48 und ergeben identische Präfixe.
  const a = ipPrefix("2001:db8::1");
  const b = ipPrefix("2001:db8::2");
  assert.equal(a, b);
  assert.equal(a, "2001:0db8:0000::/48");
});

test("IPv6: zwei Adressen aus verschiedenen /48-Netzen ergeben unterschiedliche Präfixe", () => {
  assert.notEqual(ipPrefix("2001:db8:1::1"), ipPrefix("2001:db8:2::1"));
});

test("ungültige oder fehlende Adresse ergibt null", () => {
  assert.equal(ipPrefix(""), null);
  assert.equal(ipPrefix(null), null);
  assert.equal(ipPrefix("nicht-valide"), null);
  assert.equal(ipPrefix("zzzz::gggg"), null, "kein gültiges Hex in den Gruppen");
});
