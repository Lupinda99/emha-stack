// Review 2026-09-24, Befund 4 und 10: eine IPv6-Adresse muss ERST auf 8 Gruppen ausgeschrieben
// werden, bevor man ihre ersten N Bit als Präfix nimmt -- ein naiver Split an ":" nimmt bei
// verkürzten Nullgruppen ("::") die falschen Gruppen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { expandIPv6, ipv6Prefix, bucketIp } = require("../lib/net");

test("expandIPv6: schreibt verkürzte Nullgruppen korrekt aus", () => {
  assert.deepEqual(expandIPv6("2001:db8::1"), ["2001", "0db8", "0000", "0000", "0000", "0000", "0000", "0001"]);
  assert.deepEqual(expandIPv6("::1"), ["0000", "0000", "0000", "0000", "0000", "0000", "0000", "0001"]);
  assert.deepEqual(expandIPv6("fe80::abcd:1"), ["fe80", "0000", "0000", "0000", "0000", "0000", "abcd", "0001"]);
  assert.equal(expandIPv6("1.2.3.4"), null, "IPv4 ist keine IPv6-Adresse");
  assert.equal(expandIPv6("nicht-valide"), null);
});

test("ipv6Prefix(/48): zwei Adressen mit derselben mittleren Nullgruppe ergeben dasselbe Präfix", () => {
  // Vor dem Fix ergab "2001:db8::1" fälschlich "2001:db8:1::/48" (die LETZTE statt einer MITTLEREN
  // Nullgruppe landete im Präfix) -- zwei Adressen aus demselben /48-Netz mit unterschiedlich vielen
  // führenden Nullgruppen wurden so fälschlich verschiedenen Netzen zugeordnet.
  const a = ipv6Prefix("2001:db8::1", 48);
  const b = ipv6Prefix("2001:db8::2", 48);
  assert.equal(a, b);
  assert.equal(a, "2001:0db8:0000::/48");
});

test("ipv6Prefix(/64): zwei Adressen im selben /64 ergeben dasselbe Präfix, ein anderes /64 nicht", () => {
  const a = ipv6Prefix("2001:db8:1:2::1", 64);
  const b = ipv6Prefix("2001:db8:1:2::ffff", 64);
  const c = ipv6Prefix("2001:db8:1:3::1", 64);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("bucketIp: IPv4 bleibt unverändert, IPv6 wird auf /64 zusammengefasst", () => {
  assert.equal(bucketIp("203.0.113.7"), "203.0.113.7");
  const first = bucketIp("2001:db8:1:2::1");
  const second = bucketIp("2001:db8:1:2::ffff");
  assert.equal(first, second, "zwei Adressen desselben /64 dürfen nicht als zwei verschiedene Bremsen-Schlüssel zählen");
  assert.notEqual(first, bucketIp("2001:db8:1:3::1"));
});
