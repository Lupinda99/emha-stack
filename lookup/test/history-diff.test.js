"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { flatten, diffResults } = require("../lib/history-diff");

test("flatten: primitives at root", () => {
  assert.deepEqual(flatten(42), { "(root)": 42 });
  assert.deepEqual(flatten("x"), { "(root)": "x" });
});

test("flatten: nested object becomes dot paths", () => {
  const result = flatten({ a: 1, b: { c: 2, d: 3 } });
  assert.deepEqual(result, { a: 1, "b.c": 2, "b.d": 3 });
});

test("flatten: array of primitives is sorted and joined (order-independent)", () => {
  const r1 = flatten({ tags: ["b", "a"] });
  const r2 = flatten({ tags: ["a", "b"] });
  assert.deepEqual(r1, r2);
});

test("flatten: array of objects gets indexed paths", () => {
  const result = flatten({ ports: [{ port: 22, open: true }] });
  assert.deepEqual(result, { "ports[0].port": 22, "ports[0].open": true });
});

test("flatten: noise keys (latencyMs) are excluded", () => {
  const result = flatten({ port: 443, latencyMs: 17 });
  assert.deepEqual(result, { port: 443 });
});

test("flatten: null vs undefined vs empty collections are distinguishable", () => {
  assert.deepEqual(flatten({ a: null, b: [], c: {} }), { a: "null", b: "[]", c: "{}" });
});

test("diffResults: identical objects produce no changes", () => {
  const a = { host: "example.com", grade: "A" };
  const b = { host: "example.com", grade: "A" };
  const diff = diffResults(a, b);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.changed.length, 0);
});

test("diffResults: detects a changed value", () => {
  const diff = diffResults({ grade: "A" }, { grade: "C" });
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].path, "grade");
  assert.equal(diff.changed[0].from, "A");
  assert.equal(diff.changed[0].to, "C");
});

test("diffResults: detects added and removed keys", () => {
  const diff = diffResults({ spf: "ok" }, { spf: "ok", dmarc: "fail" });
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].path, "dmarc");
  assert.equal(diff.removed.length, 0);
});

test("diffResults: real-world SSL-check shape, only daysRemaining changed", () => {
  const before = { host: "example.com", issuer: "Let's Encrypt", daysRemaining: 60, authorized: true };
  const after = { host: "example.com", issuer: "Let's Encrypt", daysRemaining: 12, authorized: true };
  const diff = diffResults(before, after);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].path, "daysRemaining");
});
