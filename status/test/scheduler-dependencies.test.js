// Folgestörungen unterdrücken tatsächlich den Alarm (Ausbau-Playbook 2026-09-24, Paket L). Heart-
// beat-Monitore brauchen keine echte Netzwerkprüfung (heartbeatFreshness ist rein), deshalb lässt
// sich der ganze Zustandswechsel — inklusive Alarmversand — hier ohne Netz durchspielen. Der
// Kanal zeigt absichtlich auf eine geblockte Loopback-Adresse: der SSRF-Schutz lehnt sie sofort und
// synchron ab (lib/ssrf.js), also läuft auch der (fehlgeschlagene) Versandversuch ohne echtes Netz
// — genau das macht sichtbar, OB überhaupt versucht wurde zu senden (ein alert_log-Eintrag).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-sched-deps-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { evaluateMonitor } = require("../lib/scheduler");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

function insertMonitor(name, { dependsOnId = null, kind = "heartbeat", retries = 1 } = {}) {
  const now = Date.now();
  const config = kind === "heartbeat" ? JSON.stringify({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 60 }) : "{}";
  const id = db
    .prepare(
      `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, created_at, updated_at)
       VALUES (?, ?, NULL, ?, 300, ?, 1, 0, 0, ?, ?, ?)`
    )
    .run(kind, name, config, retries, dependsOnId, now - 30 * 86400000, now).lastInsertRowid;
  // Wie die echte POST-Route (server.js): ohne diese Zeile bliebe jedes spätere UPDATE in
  // evaluateMonitor ein stiller No-op, weil monitor_state.monitor_id keine passende Zeile hätte.
  db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(id);
  return id;
}
function insertChannelAndRule(monitorId) {
  const now = Date.now();
  const channelId = db
    .prepare("INSERT INTO alert_channels (name, type, config, active, created_at) VALUES ('Blocked webhook', 'webhook_generic', ?, 1, ?)")
    .run(JSON.stringify({ url: "http://127.0.0.1:1/hook" }), now).lastInsertRowid;
  db.prepare("INSERT INTO alert_rules (monitor_id, channel_id, created_at) VALUES (?, ?, ?)").run(monitorId, channelId, now);
  return channelId;
}
function alertLogFor(monitorId) {
  return db.prepare("SELECT kind, success, detail FROM alert_log WHERE monitor_id = ? ORDER BY id ASC").all(monitorId);
}
function setState(monitorId, state) {
  db.prepare(
    `INSERT INTO monitor_state (monitor_id, state) VALUES (?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET state = excluded.state`
  ).run(monitorId, state);
}

test("a monitor without a dependency dispatches (attempts) a normal down alert", async () => {
  const solo = insertMonitor("Solo heartbeat");
  insertChannelAndRule(solo);
  await evaluateMonitor(db, { id: solo }, Date.now(), []);
  const log = alertLogFor(solo);
  assert.equal(log.length, 1);
  assert.equal(log[0].kind, "down");
});

test("a monitor whose parent is down gets NO channel alert, only a suppressed log entry", async () => {
  const parent = insertMonitor("Firewall (parent)", { kind: "internal" });
  setState(parent, "down");
  const child = insertMonitor("Server behind firewall", { dependsOnId: parent });
  insertChannelAndRule(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  const log = alertLogFor(child);
  assert.equal(log.length, 1);
  assert.equal(log[0].kind, "suppressed");
  assert.equal(log[0].success, 1);
  assert.match(log[0].detail, /Folge von.*Firewall \(parent\)/);
  // Der Ausfall selbst ist trotzdem ein echter Vorfall — zählt in Verfügbarkeit/Attention Queue.
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(child).state, "down");
  const incident = db.prepare("SELECT consequence_of_id FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL").get(child);
  assert.equal(incident.consequence_of_id, parent);
});

test("a monitor with a dependency whose parent is UP dispatches normally (no blanket suppression)", async () => {
  const parent = insertMonitor("Firewall healthy", { kind: "internal" });
  setState(parent, "up");
  const child = insertMonitor("Independent outage", { dependsOnId: parent });
  insertChannelAndRule(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  const log = alertLogFor(child);
  assert.equal(log.length, 1);
  assert.equal(log[0].kind, "down"); // kein "suppressed" — der Ausfall ist der Kind-Monitors eigener
});

test("the same outage re-evaluated after the parent recovers is no longer treated as a consequence", () => {
  const parent = insertMonitor("Firewall recovering", { kind: "internal" });
  setState(parent, "down");
  const child = insertMonitor("Depends on firewall", { dependsOnId: parent });
  assert.ok(require("../lib/dependencies").consequenceOf(db, { id: child, depends_on_id: parent }));
  setState(parent, "up");
  // Nichts wird gespeichert („war mal Folge") — jede Auswertung fragt den aktuellen Zustand frisch
  // ab, wie docs/module/status.md es verlangt: „Erholt sich der Eltern-Monitor, laufen Kinder
  // normal weiter."
  assert.equal(require("../lib/dependencies").consequenceOf(db, { id: child, depends_on_id: parent }), null);
});

test("recovery of a suppressed incident stays silent too (no orphan 'up' alert)", async () => {
  const parent = insertMonitor("Firewall for recovery test", { kind: "internal" });
  setState(parent, "down");
  const child = insertMonitor("Recovering child", { dependsOnId: parent, retries: 1 });
  insertChannelAndRule(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []); // down, suppressed
  assert.equal(alertLogFor(child)[0].kind, "suppressed");

  // Kind bekommt jetzt (unabhängig vom Eltern-Monitor) wieder ein frisches Signal -> "up".
  require("../lib/heartbeat").touchHeartbeat(db, child, "manuell im Test", Date.now());
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  const log = alertLogFor(child);
  // Kein zweiter Eintrag (insbesondere kein "up") — die Erholung einer nie gemeldeten Störung
  // bleibt ebenso still.
  assert.equal(log.length, 1);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(child).state, "up");
});
