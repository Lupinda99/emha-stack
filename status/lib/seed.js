// Fixed, code-defined monitors that ship with the app and aren't user-editable (locked = 1) —
// same idea as internal-checks.js's service list, just for the two Punkt-7 stack-overview extras
// that fit naturally as monitors: TLS-expiry watch for every public *.emha.app host, and a
// heartbeat for the daily backup job.
const PUBLIC_HOSTS = [
  "emha.app", "www.emha.app", "auth.emha.app", "convert.emha.app", "doku.emha.app",
  "go.emha.app", "know.emha.app", "labels.emha.app", "lookup.emha.app", "pass.emha.app",
  "profile.emha.app", "share.emha.app", "speak.emha.app", "status.emha.app",
];

const CERT_CHECK_INTERVAL_SECONDS = 6 * 60 * 60; // certs barely change; checking every 6h is plenty
const BACKUP_HEARTBEAT_INTERVAL_SECONDS = 24 * 60 * 60;
const BACKUP_HEARTBEAT_GRACE_SECONDS = 4 * 60 * 60; // backup.sh runs 03:15 — anything past ~07:15 is late

function randomToken() {
  return require("crypto").randomBytes(24).toString("hex");
}

function ensureCertMonitorsSeeded(db) {
  const now = Date.now();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
     VALUES ('tls', ?, ?, '{"tlsWarnDays":21}', ?, 1, 1, 1, ?, ?, ?)`
  );
  const insertState = db.prepare(`INSERT OR IGNORE INTO monitor_state (monitor_id) SELECT id FROM monitors WHERE kind = 'tls' AND target = ?`);
  let order = 0;
  const tx = db.transaction(() => {
    for (const host of PUBLIC_HOSTS) {
      const target = `${host}:443`;
      insert.run(`Zertifikat ${host}`, target, CERT_CHECK_INTERVAL_SECONDS, order++, now, now);
      insertState.run(target);
    }
  });
  tx();
}

function ensureBackupHeartbeatSeeded(db) {
  const already = db.prepare("SELECT id FROM monitors WHERE kind = 'heartbeat' AND locked = 1 AND name = 'Tägliches Backup'").get();
  if (already) return already;
  const now = Date.now();
  const token = randomToken();
  const config = JSON.stringify({ heartbeatToken: token, heartbeatIntervalSec: BACKUP_HEARTBEAT_INTERVAL_SECONDS, heartbeatGraceSec: BACKUP_HEARTBEAT_GRACE_SECONDS });
  const info = db
    .prepare(
      `INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES ('heartbeat', 'Tägliches Backup', NULL, ?, 300, 1, 1, 1, 0, ?, ?)`
    )
    .run(config, now, now);
  db.prepare("INSERT OR IGNORE INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
  return { id: info.lastInsertRowid };
}

module.exports = { PUBLIC_HOSTS, ensureCertMonitorsSeeded, ensureBackupHeartbeatSeeded };
