"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isValidSlug, loadRegistry, getEntry, saveRegistry } = require("../../lib/registry");

test("isValidSlug accepts lowercase alnum and hyphen", () => {
  assert.equal(isValidSlug("kunde-xy"), true);
  assert.equal(isValidSlug("kunde123"), true);
  assert.equal(isValidSlug("a1"), true);
  assert.equal(isValidSlug("a".repeat(63)), true);
});

test("isValidSlug rejects uppercase, dots, empty, traversal, too short/long, leading hyphen", () => {
  assert.equal(isValidSlug("Kunde"), false);
  assert.equal(isValidSlug("kunde.xy"), false);
  assert.equal(isValidSlug(""), false);
  assert.equal(isValidSlug("a"), false);
  assert.equal(isValidSlug("-kunde"), false);
  assert.equal(isValidSlug("../etc"), false);
  assert.equal(isValidSlug("a".repeat(64)), false);
  assert.equal(isValidSlug(undefined), false);
});

test("isValidSlug rejects __proto__; getEntry filters inherited keys like constructor", () => {
  assert.equal(isValidSlug("__proto__"), false);
  const registry = { kunde: { label: "K" } };
  assert.equal(getEntry(registry, "__proto__"), null);
  assert.equal(getEntry(registry, "constructor"), null);
  assert.equal(getEntry(registry, "hasownproperty"), null);
  assert.deepEqual(getEntry(registry, "kunde"), { label: "K" });
  assert.equal(getEntry(registry, "fehlt"), null);
});

test("loadRegistry returns empty object when file is missing or invalid", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  assert.deepEqual(loadRegistry(dir), {});
  fs.writeFileSync(path.join(dir, "registry.json"), "not json");
  assert.deepEqual(loadRegistry(dir), {});
  fs.writeFileSync(path.join(dir, "registry.json"), "[]");
  assert.deepEqual(loadRegistry(dir), {});
});

test("saveRegistry writes atomically and loadRegistry reads it back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-test-"));
  const data = { kunde1: { label: "Kunde 1", createdAt: "2026-09-17T00:00:00.000Z", passwordHash: null } };
  saveRegistry(dir, data);
  assert.deepEqual(loadRegistry(dir), data);
  const leftoverTmp = fs.readdirSync(dir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftoverTmp, []);
});
