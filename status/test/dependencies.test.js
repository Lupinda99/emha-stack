// Monitor-Abhängigkeiten (Ausbau-Playbook 2026-09-24, Paket L, lib/dependencies.js): Validierung
// vor dem Speichern (Selbstbezug, Ringschluss, Tiefe) und die Ableitung "ist das eine Folge?"
// entlang der Kette "hängt ab von".
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-dependencies-"));
process.env.INTERNAL_SECRET = "app-secret";

const { getDb } = require("../lib/db");
const { validateDependsOn, consequenceOf, consequenceOfMap, loadDependencyMap, MAX_DEPTH } = require("../lib/dependencies");

const db = getDb();
// Die fest eingerichteten Monitore würden jeden Erwartungswert verrauschen.
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

function insertMonitor(name, { active = 1, dependsOnId = null } = {}) {
  const now = Date.now();
  return db
    .prepare(
      `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, created_at, updated_at)
       VALUES ('http', ?, 'https://example.test', '{}', 300, 1, ?, 0, 0, ?, ?, ?)`
    )
    .run(name, active, dependsOnId, now, now).lastInsertRowid;
}
function setState(monitorId, state) {
  db.prepare(
    `INSERT INTO monitor_state (monitor_id, state) VALUES (?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET state = excluded.state`
  ).run(monitorId, state);
}

test("validateDependsOn: empty/null means no dependency", () => {
  assert.deepEqual(validateDependsOn(db, 1, null), { value: null });
  assert.deepEqual(validateDependsOn(db, 1, ""), { value: null });
  assert.deepEqual(validateDependsOn(db, 1, undefined), { value: null });
});

test("validateDependsOn: rejects self-reference", () => {
  const a = insertMonitor("A1");
  const r = validateDependsOn(db, a, a);
  assert.ok(r.error);
});

test("validateDependsOn: rejects a non-existent or inactive parent", () => {
  assert.ok(validateDependsOn(db, null, 999999).error);
  const paused = insertMonitor("Paused", { active: 0 });
  assert.ok(validateDependsOn(db, null, paused).error);
});

test("validateDependsOn: accepts a plain valid reference", () => {
  const parent = insertMonitor("Firewall");
  const child = insertMonitor("Server hinter Firewall");
  const r = validateDependsOn(db, child, parent);
  assert.deepEqual(r, { value: parent });
});

test("validateDependsOn: rejects a direct cycle (A depends on B, B tries to depend on A)", () => {
  const a = insertMonitor("CycleA");
  const b = insertMonitor("CycleB", { dependsOnId: a });
  const r = validateDependsOn(db, a, b);
  assert.ok(r.error);
  assert.match(r.error, /Ringschluss/);
});

test("validateDependsOn: rejects a multi-hop cycle (A -> B -> C, C tries to depend on A)", () => {
  const a = insertMonitor("ChainA");
  const b = insertMonitor("ChainB", { dependsOnId: a });
  const c = insertMonitor("ChainC", { dependsOnId: b });
  const r = validateDependsOn(db, a, c);
  assert.ok(r.error);
});

test("validateDependsOn: rejects a chain longer than MAX_DEPTH", () => {
  let prev = null;
  for (let i = 0; i < MAX_DEPTH + 2; i++) prev = insertMonitor(`Deep${i}`, { dependsOnId: prev });
  const newMonitor = insertMonitor("DeepNew");
  const r = validateDependsOn(db, newMonitor, prev);
  assert.ok(r.error);
});

test("consequenceOf: null when the monitor has no dependency", () => {
  const solo = insertMonitor("Solo");
  setState(solo, "down");
  assert.equal(consequenceOf(db, { id: solo, depends_on_id: null }), null);
});

test("consequenceOf: null when the parent is up", () => {
  const parent = insertMonitor("ParentUp");
  const child = insertMonitor("ChildUp", { dependsOnId: parent });
  setState(parent, "up");
  setState(child, "down");
  assert.equal(consequenceOf(db, { id: child, depends_on_id: parent }), null);
});

test("consequenceOf: returns the parent when it is down", () => {
  const parent = insertMonitor("ParentDown");
  const child = insertMonitor("ChildDown", { dependsOnId: parent });
  setState(parent, "down");
  setState(child, "down");
  const r = consequenceOf(db, { id: child, depends_on_id: parent });
  assert.deepEqual(r, { id: parent, name: "ParentDown" });
});

test("consequenceOf: a flapping parent also counts", () => {
  const parent = insertMonitor("ParentFlap");
  const child = insertMonitor("ChildFlap", { dependsOnId: parent });
  setState(parent, "flapping");
  setState(child, "down");
  assert.deepEqual(consequenceOf(db, { id: child, depends_on_id: parent }), { id: parent, name: "ParentFlap" });
});

test("consequenceOf: walks multiple hops to find the nearest down ancestor", () => {
  const grandparent = insertMonitor("Grandparent");
  const parent = insertMonitor("MiddleParent", { dependsOnId: grandparent });
  const child = insertMonitor("GrandChild", { dependsOnId: parent });
  setState(grandparent, "down");
  setState(parent, "up"); // hasn't itself tripped into "down" yet (still within retries)
  setState(child, "down");
  const r = consequenceOf(db, { id: child, depends_on_id: parent });
  assert.deepEqual(r, { id: grandparent, name: "Grandparent" });
});

test("consequenceOfMap: same behaviour as consequenceOf, batch form", () => {
  const parent = insertMonitor("MapParent");
  const child = insertMonitor("MapChild", { dependsOnId: parent });
  setState(parent, "down");
  setState(child, "down");
  const map = loadDependencyMap(db);
  assert.deepEqual(consequenceOfMap(map, child), { id: parent, name: "MapParent" });
});

test("consequenceOfMap: a recovered parent no longer produces a consequence", () => {
  const parent = insertMonitor("RecoveredParent");
  const child = insertMonitor("RecoveredChild", { dependsOnId: parent });
  setState(parent, "up");
  setState(child, "down");
  const map = loadDependencyMap(db);
  assert.equal(consequenceOfMap(map, child), null);
});
