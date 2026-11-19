"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const path = require("path");
const H = require("./helper");

const dir = H.setup("settings-seed-");
const run = (...a) => execFileSync(process.execPath, [path.join(__dirname, "..", "seed-demo.js"), ...a], { env: { ...process.env, SETTINGS_DATA_DIR: dir }, encoding: "utf8" });

test("seed-demo: --help, --dry-run schreibt nichts, zweiter Lauf ist idempotent, keine Geheimnisse", () => {
  assert.match(run("--help"), /--dry-run/);
  assert.match(run("--dry-run"), /\[dry-run\]/);
  assert.match(run("--dry-run"), /\[dry-run\]/, "dry-run hat nichts geschrieben");
  assert.match(run(), /angelegt/);
  assert.match(run(), /nichts zu tun/);
  const { getDb } = require("../lib/db");
  const keys = getDb().prepare("SELECT key FROM kv").all().map((r) => r.key);
  assert.deepEqual(keys, ["company"]);
});

test("seed-demo --protokoll --dry-run: nennt die Apps, schreibt nichts ins zentrale Protokoll", () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, "..", "seed-demo.js"), "--protokoll", "--dry-run"], {
    env: { ...process.env, SETTINGS_DATA_DIR: dir, SERVICE_OFF: "portal" }, // wie früher: Portal ohne eigenes Geheimnis
    encoding: "utf8",
  });
  assert.match(out, /\[dry-run\] Zentrales Protokoll: würde aus 8 von 9 Apps abholen/);
  const { getDb } = require("../lib/db");
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 0);
});
