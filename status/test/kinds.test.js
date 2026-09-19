const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MONITOR_KINDS, KIND_INTERVALS, intervalBoundsFor, formatSeconds, intervalErrorFor } = require("../lib/kinds");

test("every selectable kind has interval bounds", () => {
  for (const kind of MONITOR_KINDS) {
    const bounds = KIND_INTERVALS[kind];
    assert.ok(bounds, `${kind} hat keine Grenzen`);
    assert.ok(bounds.min > 0, `${kind}: min muss positiv sein`);
    assert.ok(bounds.max >= bounds.min, `${kind}: max muss >= min sein`);
    assert.ok(bounds.default >= bounds.min && bounds.default <= bounds.max, `${kind}: Standard liegt außerhalb der Grenzen`);
  }
});

test("kind list covers the eleven API-creatable kinds and excludes internal", () => {
  assert.equal(MONITOR_KINDS.length, 11);
  for (const kind of ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp", "heartbeat"]) {
    assert.ok(MONITOR_KINDS.includes(kind), `${kind} fehlt`);
  }
  assert.ok(!MONITOR_KINDS.includes("internal"), "internal wird nie über die API angelegt");
});

test("bounds match the agreed values per kind", () => {
  assert.deepEqual(intervalBoundsFor("blacklist"), { min: 900, max: 86400, default: 21600 });
  assert.deepEqual(intervalBoundsFor("domain"), { min: 3600, max: 86400, default: 86400 });
  assert.deepEqual(intervalBoundsFor("emailsec"), { min: 900, max: 86400, default: 21600 });
  assert.deepEqual(intervalBoundsFor("dnsdrift"), { min: 300, max: 86400, default: 3600 });
  assert.deepEqual(intervalBoundsFor("smtp"), { min: 60, max: 3600, default: 300 });
  // Die fünf Bestandsarten behalten ihre alten Grenzen (60/3600/300).
  for (const kind of ["http", "tcp", "ping", "dns", "tls"]) {
    assert.deepEqual(intervalBoundsFor(kind), { min: 60, max: 3600, default: 300 }, kind);
  }
});

test("unknown kind falls back to the http bounds instead of throwing", () => {
  assert.deepEqual(intervalBoundsFor("gibtsnicht"), KIND_INTERVALS.http);
});

test("durations are formatted in the unit a human thinks in", () => {
  assert.equal(formatSeconds(60), "1 Minute");
  assert.equal(formatSeconds(900), "15 Minuten");
  assert.equal(formatSeconds(3600), "1 Stunde");
  assert.equal(formatSeconds(21600), "6 Stunden");
  assert.equal(formatSeconds(86400), "24 Stunden");
});

test("interval error text names the bounds of the kind", () => {
  assert.equal(intervalErrorFor("domain"), "Intervall muss zwischen 1 Stunde und 24 Stunden liegen");
  assert.equal(intervalErrorFor("dnsdrift"), "Intervall muss zwischen 5 Minuten und 24 Stunden liegen");
  assert.equal(intervalErrorFor("http"), "Intervall muss zwischen 1 Minute und 1 Stunde liegen");
});
