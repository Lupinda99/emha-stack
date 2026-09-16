"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeRecordSet, recordSetKey, annotateConsensus } = require("../lib/dns-propagation");

test("normalizeRecordSet: sorts and lowercases", () => {
  assert.deepEqual(normalizeRecordSet(["B.example.com", "a.example.com"]), ["a.example.com", "b.example.com"]);
});

test("recordSetKey: order-independent, case-independent", () => {
  assert.equal(recordSetKey(["1.2.3.4", "5.6.7.8"]), recordSetKey(["5.6.7.8", "1.2.3.4"]));
});

test("annotateConsensus: unanimous results all match", () => {
  const entries = [
    { label: "Google", records: ["1.2.3.4"] },
    { label: "Cloudflare", records: ["1.2.3.4"] },
    { label: "Quad9", records: ["1.2.3.4"] },
  ];
  const result = annotateConsensus(entries);
  assert.ok(result.every((r) => r.matchesConsensus === true));
});

test("annotateConsensus: flags the divergent resolver", () => {
  const entries = [
    { label: "Google", records: ["1.2.3.4"] },
    { label: "Cloudflare", records: ["1.2.3.4"] },
    { label: "Stale", records: ["9.9.9.9"] },
  ];
  const result = annotateConsensus(entries);
  assert.equal(result.find((r) => r.label === "Google").matchesConsensus, true);
  assert.equal(result.find((r) => r.label === "Stale").matchesConsensus, false);
});

test("annotateConsensus: errored entries are neither consensus nor divergent (null)", () => {
  const entries = [
    { label: "Google", records: ["1.2.3.4"] },
    { label: "Broken", records: [], error: "Zeitüberschreitung" },
  ];
  const result = annotateConsensus(entries);
  assert.equal(result.find((r) => r.label === "Broken").matchesConsensus, null);
});

test("annotateConsensus: tie is broken by first-seen order", () => {
  const entries = [
    { label: "First", records: ["a"] },
    { label: "Second", records: ["b"] },
  ];
  const result = annotateConsensus(entries);
  assert.equal(result.find((r) => r.label === "First").matchesConsensus, true);
  assert.equal(result.find((r) => r.label === "Second").matchesConsensus, false);
});
