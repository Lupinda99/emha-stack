// Monitor-Abhängigkeiten in der Attention Queue/Übersicht (Ausbau-Playbook 2026-09-24, Paket L):
// eine Folgestörung ist leiser (severity "info") statt kritisch, trägt "Folge von …" im Text und
// hängt in `groupAlerts` als "weitere" an der Karte ihres Eltern-Monitors, statt eine eigene
// Karte zu bekommen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-attention-deps-"));
process.env.INTERNAL_SECRET = "app-secret";

const { getDb } = require("../lib/db");
const { collectAlerts, groupAlerts } = require("../lib/attention");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

function insertMonitor(name, { dependsOnId = null, target = null } = {}) {
  const now = Date.now();
  return db
    .prepare(
      `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, created_at, updated_at)
       VALUES ('http', ?, ?, '{}', 300, 1, 1, 0, 0, ?, ?, ?)`
    )
    .run(name, target, dependsOnId, now, now).lastInsertRowid;
}
function setState(monitorId, state, { lastChangeAt = Date.now() } = {}) {
  db.prepare(
    `INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET state = excluded.state, last_change_at = excluded.last_change_at, last_check_at = excluded.last_check_at`
  ).run(monitorId, state, lastChangeAt, Date.now());
}

test("a down monitor with no dependency stays critical, no 'Folge' text", () => {
  const solo = insertMonitor("Solo target", { target: "https://solo.example.test" });
  setState(solo, "down");
  const alerts = collectAlerts(db, { now: Date.now() });
  const a = alerts.find((x) => x.monitorId === solo);
  assert.equal(a.severity, "critical");
  assert.equal(a.isConsequence, false);
  assert.equal(a.causedBy, null);
  assert.ok(!a.problem.includes("Folge von"));
});

test("a down monitor whose parent is down becomes an info-level consequence", () => {
  const parent = insertMonitor("Parent target", { target: "https://parent.example.test" });
  setState(parent, "down", { lastChangeAt: Date.now() - 5000 });
  const child = insertMonitor("Child target", { target: "https://child.example.test", dependsOnId: parent });
  setState(child, "down");
  const alerts = collectAlerts(db, { now: Date.now() });
  const a = alerts.find((x) => x.monitorId === child);
  assert.equal(a.severity, "info");
  assert.equal(a.isConsequence, true);
  assert.deepEqual(a.causedBy, { id: parent, name: "Parent target" });
  assert.match(a.problem, /^Folge von „Parent target“/);
});

test("dependsOn (static) is shown even when the parent is currently up", () => {
  const parent = insertMonitor("Calm parent", { target: "https://calm.example.test" });
  setState(parent, "up");
  const child = insertMonitor("Calm child", { target: "https://calmchild.example.test", dependsOnId: parent });
  setState(child, "down");
  const alerts = collectAlerts(db, { now: Date.now() });
  const a = alerts.find((x) => x.monitorId === child);
  assert.deepEqual(a.dependsOn, { id: parent, name: "Calm parent" });
  assert.equal(a.isConsequence, false); // Eltern-Monitor ist up -> keine Folge
  assert.equal(a.severity, "critical");
});

test("groupAlerts nests a consequence alert under its parent's card, even without host/time overlap", () => {
  const parent = insertMonitor("Grouping parent", { target: "https://gparent.example.test" });
  setState(parent, "down", { lastChangeAt: Date.now() - 600000 }); // 10 Minuten alt — außerhalb des 2-Min-Fensters
  const child = insertMonitor("Grouping child", { target: "https://gchild.example.test", dependsOnId: parent });
  setState(child, "down", { lastChangeAt: Date.now() }); // gerade eben — anderer Host, anderer Zeitpunkt
  const groups = groupAlerts(collectAlerts(db, { now: Date.now() }));
  const parentGroup = groups.find((g) => g.monitorId === parent);
  assert.ok(parentGroup, "parent should have its own group/card");
  assert.ok(parentGroup.others.some((o) => o.monitorId === child), "child should be nested as 'others' under the parent");
  assert.ok(!groups.some((g) => g.monitorId === child), "child should not have a separate top-level card");
});

test("recovering the parent turns the child back into its own, ungrouped critical card", () => {
  const parent = insertMonitor("Recovers parent", { target: "https://rparent.example.test" });
  const child = insertMonitor("Stays down child", { target: "https://rchild.example.test", dependsOnId: parent });
  setState(parent, "down");
  setState(child, "down");
  let groups = groupAlerts(collectAlerts(db, { now: Date.now() }));
  assert.ok(groups.find((g) => g.monitorId === parent).others.some((o) => o.monitorId === child));

  setState(parent, "up");
  groups = groupAlerts(collectAlerts(db, { now: Date.now() }));
  const childGroup = groups.find((g) => g.monitorId === child);
  assert.ok(childGroup, "child should now stand on its own");
  assert.equal(childGroup.severity, "critical");
  assert.equal(childGroup.isConsequence, false);
});
