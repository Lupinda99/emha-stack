"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { run, DEMO_ENTRIES } = require("../seed-demo");

// Stub resolveTarget so the test never touches the network — it just has to behave like the real
// guard's success/failure shape (return an IP, or throw an EBLOCKEDTARGET error).
const stubResolveOk = async () => "93.184.216.34";

function tmpDataDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("seed-demo creates one entry per demo host on first run", async () => {
  const dataDir = tmpDataDir("lookup-seed-");
  const summary = await run({ dataDir, resolveTarget: stubResolveOk });
  assert.equal(summary.created.length, DEMO_ENTRIES.length);
  assert.equal(summary.skipped.length, 0);
  assert.equal(summary.blocked.length, 0);

  const list = JSON.parse(fs.readFileSync(path.join(dataDir, "watchlist.json"), "utf8"));
  assert.equal(list.length, DEMO_ENTRIES.length);
  for (const demo of DEMO_ENTRIES) {
    const entry = list.find((e) => e.host === demo.host && e.type === demo.type);
    assert.ok(entry, `entry for ${demo.host} missing`);
    assert.equal(entry.customer, demo.customer);
    assert.equal(entry.addedBy, "seed-demo");
    assert.equal(entry.ssl, null);
    assert.equal(entry.domainExpiry, null);
  }

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("seed-demo is idempotent: second run creates nothing new", async () => {
  const dataDir = tmpDataDir("lookup-seed-idem-");
  await run({ dataDir, resolveTarget: stubResolveOk });
  const second = await run({ dataDir, resolveTarget: stubResolveOk });

  assert.equal(second.created.length, 0);
  assert.equal(second.skipped.length, DEMO_ENTRIES.length);

  const list = JSON.parse(fs.readFileSync(path.join(dataDir, "watchlist.json"), "utf8"));
  assert.equal(list.length, DEMO_ENTRIES.length);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("--dry-run reports what would be created without writing the watchlist file", async () => {
  const dataDir = tmpDataDir("lookup-seed-dry-");
  const summary = await run({ dataDir, dryRun: true, resolveTarget: stubResolveOk });
  assert.equal(summary.created.length, DEMO_ENTRIES.length);
  assert.equal(fs.existsSync(path.join(dataDir, "watchlist.json")), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("a target blocked by the SSRF guard is not added", async () => {
  const dataDir = tmpDataDir("lookup-seed-blocked-");
  const blockAll = async () => {
    const err = new Error("Private, lokale und interne Adressen sind nicht erlaubt");
    err.code = "EBLOCKEDTARGET";
    throw err;
  };
  const summary = await run({ dataDir, resolveTarget: blockAll });
  assert.equal(summary.created.length, 0);
  assert.equal(summary.blocked.length, DEMO_ENTRIES.length);
  assert.equal(fs.existsSync(path.join(dataDir, "watchlist.json")), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});
