// Backup-Heartbeat ohne Geheimnis im Skript (Paket rp-stack, 2026-10-05): scripts/backup.sh pingt den
// gesperrten Monitor „Tägliches Backup“ über `bin/heartbeat.js` im status-Container statt über
// `/h/<token>`. Beide Wege laufen durch recordBeat() (lib/heartbeat.js); „gescheitert“ meldet den
// Monitor sofort als gestört, ein späteres Erfolgssignal setzt ihn zurück.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-hb-cli-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { recordBeat, findHeartbeatMonitor, heartbeatFreshness, FAILED_BEAT_PREFIX } = require("../lib/heartbeat");
const { evaluateMonitor } = require("../lib/scheduler");
const { parseArgs, run, USAGE } = require("../bin/heartbeat");

const db = getDb();
const BACKUP = "Tägliches Backup";
const state = (id) => db.prepare("SELECT * FROM heartbeat_state WHERE monitor_id = ?").get(id);

test("der gesperrte Monitor „Tägliches Backup“ wird per Name gefunden", () => {
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  assert.ok(m, "ensureBackupHeartbeatSeeded legt ihn an");
  assert.equal(m.name, BACKUP);
  assert.equal(findHeartbeatMonitor(db, { name: "gibt es nicht" }), null);
  // Ein Monitor anderer Art mit gleichem Namen zählt nicht.
  db.prepare(
    `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
     VALUES ('http', 'Nur HTTP', 'https://example.test', '{}', 300, 1, 1, 0, 0, 1, 1)`
  ).run();
  assert.equal(findHeartbeatMonitor(db, { name: "Nur HTTP" }), null);
});

test("auch „Image-Prüfung“ ist als gesperrter Wochen-Heartbeat angelegt (scripts/image-scan.sh)", () => {
  const m = findHeartbeatMonitor(db, { name: "Image-Prüfung" });
  assert.ok(m, "ensureImageScanHeartbeatSeeded legt ihn an");
  const row = db.prepare("SELECT locked, config FROM monitors WHERE id = ?").get(m.id);
  assert.equal(row.locked, 1);
  const config = JSON.parse(row.config);
  assert.equal(config.heartbeatIntervalSec, 7 * 24 * 60 * 60);
  assert.equal(config.heartbeatGraceSec, 24 * 60 * 60);
  assert.equal(run(["--monitor", "Image-Prüfung", "--message", "ok"], { db, log: () => {} }), 0);
});

test("bei gleichem Namen gewinnt der gesperrte Monitor", () => {
  const now = Date.now();
  const ins = db.prepare(
    `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
     VALUES ('heartbeat', ?, NULL, '{"heartbeatToken":"x"}', 300, 1, 1, 0, 0, ?, ?)`
  );
  ins.run(BACKUP, now, now); // vom Nutzer angelegter Namensvetter, höhere id
  const locked = db.prepare("SELECT id FROM monitors WHERE kind = 'heartbeat' AND locked = 1 AND name = ?").get(BACKUP);
  assert.equal(findHeartbeatMonitor(db, { name: BACKUP }).id, locked.id);
});

test("recordBeat per Token schreibt Signal und Meldung (gekürzt auf 200 Zeichen)", () => {
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const token = JSON.parse(db.prepare("SELECT config FROM monitors WHERE id = ?").get(m.id).config).heartbeatToken;
  const r = recordBeat(db, { token, message: "x".repeat(500), now: 1000 });
  assert.deepEqual({ ok: r.ok, monitorId: r.monitorId }, { ok: true, monitorId: m.id });
  const row = state(m.id);
  assert.equal(row.last_beat_at, 1000);
  assert.equal(row.last_beat_detail.length, 200);
  assert.equal(row.last_beat_ok, 1);
});

test("recordBeat mit unbekanntem Token oder Namen schreibt nichts", () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM heartbeat_state").get().n;
  assert.deepEqual(recordBeat(db, { token: "nope" }), { ok: false, error: "unknown" });
  assert.deepEqual(recordBeat(db, { name: "nope" }), { ok: false, error: "unknown" });
  assert.deepEqual(recordBeat(db, {}), { ok: false, error: "unknown" });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM heartbeat_state").get().n, before);
});

test("parseArgs: --monitor, --fail, --message, --help, Fehler", () => {
  assert.deepEqual(parseArgs(["--monitor", BACKUP]), { monitor: BACKUP, fail: false, message: null });
  assert.deepEqual(parseArgs(["--monitor", BACKUP, "--fail", "--message", "Dump kaputt"]), { monitor: BACKUP, fail: true, message: "Dump kaputt" });
  assert.deepEqual(parseArgs(["--monitor=" + BACKUP, "--message=ok"]), { monitor: BACKUP, fail: false, message: "ok" });
  assert.equal(parseArgs(["--help"]).help, true);
  assert.match(parseArgs([]).error, /--monitor/);
  assert.match(parseArgs(["--monitor"]).error, /--monitor/);
  assert.match(parseArgs(["--monitor", "a", "--bogus"]).error, /--bogus/);
  assert.match(parseArgs(["--monitor", "a", "--message"]).error, /--message/);
});

test("run: Erfolg setzt das Signal, Exit 0", () => {
  const out = [];
  const code = run(["--monitor", BACKUP, "--message", "backup.sh ok"], { db, log: (l) => out.push(l), now: 5000 });
  assert.equal(code, 0);
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const row = state(m.id);
  assert.equal(row.last_beat_at, 5000);
  assert.equal(row.last_beat_ok, 1);
  assert.equal(row.last_beat_detail, "backup.sh ok");
  assert.match(out.join("\n"), /OK/);
});

test("run: --fail meldet Fehlschlag, Exit 0, Monitor wird sofort gestört; Erfolgssignal setzt zurück", async () => {
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const now = Date.now();
  assert.equal(run(["--monitor", BACKUP, "--fail", "--message", "Dump gescheitert"], { db, log: () => {}, now }), 0);
  assert.equal(state(m.id).last_beat_ok, 0);

  await evaluateMonitor(db, { id: m.id }, now, []);
  const s = db.prepare("SELECT state, last_detail FROM monitor_state WHERE monitor_id = ?").get(m.id);
  assert.equal(s.state, "down", "frisches Fehlschlag-Signal gilt nicht als gesund");
  assert.ok(s.last_detail.startsWith(FAILED_BEAT_PREFIX));
  assert.match(s.last_detail, /Dump gescheitert/);

  assert.equal(run(["--monitor", BACKUP, "--message", "wieder ok"], { db, log: () => {}, now: now + 1000 }), 0);
  assert.equal(state(m.id).last_beat_ok, 1);
  await evaluateMonitor(db, { id: m.id }, now + 2000, []);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(m.id).state, "up");
});

test("run: unbekannter Monitor und falsche Argumente liefern Exit-Codes ungleich 0", () => {
  const out = [];
  assert.equal(run(["--monitor", "gibt es nicht"], { db, log: (l) => out.push(l) }), 1);
  assert.match(out.join("\n"), /nicht gefunden/);
  assert.equal(run([], { db, log: () => {} }), 2);
  assert.equal(run(["--help"], { db, log: (l) => out.push(l) }), 0);
  assert.match(out.join("\n"), new RegExp(USAGE.split("\n")[0].slice(0, 20)));
});

test("heartbeatFreshness: ohne lastBeat-Argument unverändert; ok = 0 ist sofort down, mit Meldung", () => {
  const cfg = { heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 };
  assert.equal(heartbeatFreshness(cfg, 1000, 2000).up, true);
  assert.equal(heartbeatFreshness(cfg, 1000, 2000, { ok: 1, detail: null }).up, true);
  const r = heartbeatFreshness(cfg, 1000, 2000, { ok: 0, detail: "kaputt" });
  assert.equal(r.up, false);
  assert.match(r.detail, /^Fehlschlag gemeldet .*: kaputt$/);
});

// Läuft in der CI im gebauten Image (ohne Dockerfile): dort beweist die Datei, dass bin/ mitkommt.
// Die Dockerfile-Zeile selbst prüft scripts/test/backup-heartbeat.test.js.
test("das Image enthält bin/heartbeat.js", () => {
  assert.ok(fs.existsSync(path.join(__dirname, "..", "bin", "heartbeat.js")));
});

test("Prozessaufruf: node bin/heartbeat.js schreibt in die Datenbank unter STATUS_DATA_DIR", () => {
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "heartbeat.js"), "--monitor", BACKUP, "--message", "Prozess"], {
    encoding: "utf8",
    env: { ...process.env, STATUS_DATA_DIR: process.env.STATUS_DATA_DIR },
  });
  assert.equal(r.status, 0, r.stderr);
  const row = db.prepare("SELECT last_beat_detail, last_beat_ok FROM heartbeat_state WHERE monitor_id = ?").get(m.id);
  assert.equal(row.last_beat_detail, "Prozess");
  assert.equal(row.last_beat_ok, 1);
  const bad = spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "heartbeat.js"), "--monitor", "gibt es nicht"], { encoding: "utf8", env: process.env });
  assert.equal(bad.status, 1);
});

test("/h/<token>: Erfolg, ?fail=1 und unbekanntes Token laufen durch denselben Codepfad", async () => {
  const { createApp } = require("../server");
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const token = JSON.parse(db.prepare("SELECT config FROM monitors WHERE id = ?").get(m.id).config).heartbeatToken;
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { "X-Internal-Auth": "app-secret" }; // Internal-Auth-Middleware steht vor jeder Route
    const get = (p) => fetch(`${base}${p}`, { headers });
    const ok = await get(`/h/${token}?msg=${encodeURIComponent("per HTTP")}`);
    assert.equal(ok.status, 200);
    assert.deepEqual({ d: state(m.id).last_beat_detail, o: state(m.id).last_beat_ok }, { d: "per HTTP", o: 1 });
    const fail = await get(`/h/${token}?fail=1&msg=kaputt`);
    assert.equal(fail.status, 200);
    assert.deepEqual({ d: state(m.id).last_beat_detail, o: state(m.id).last_beat_ok }, { d: "kaputt", o: 0 });
    const back = await get(`/h/${token}`);
    assert.equal(back.status, 200);
    assert.equal(state(m.id).last_beat_ok, 1);
    const unknown = await get(`/h/${"0".repeat(48)}?fail=1`);
    assert.equal(unknown.status, 404);
  } finally {
    server.close();
  }
});

test("Attention-Liste: gemeldeter Fehlschlag steht im Klartext, ausbleibendes Signal bleibt „Kein Signal“", () => {
  const { collectAlerts } = require("../lib/attention");
  const m = findHeartbeatMonitor(db, { name: BACKUP });
  const setDown = (detail) =>
    db.prepare("UPDATE monitor_state SET state = 'down', last_detail = ?, last_change_at = ?, last_check_at = ? WHERE monitor_id = ?").run(detail, Date.now(), Date.now(), m.id);
  setDown(`${FAILED_BEAT_PREFIX} vor 3 min: Dump gescheitert`);
  let a = collectAlerts(db, { now: Date.now() }).find((x) => x.monitorId === m.id);
  assert.equal(a.problem, `${FAILED_BEAT_PREFIX} vor 3 min: Dump gescheitert`);
  setDown("überfällig — letztes Signal vor 30 h");
  a = collectAlerts(db, { now: Date.now() }).find((x) => x.monitorId === m.id);
  assert.equal(a.problem, "Kein Signal — überfällig — letztes Signal vor 30 h");
});
