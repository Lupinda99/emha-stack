// Heartbeat monitors are the inverse of every other kind: instead of status reaching out, a
// backup job / cron / agent pings us, and we notice when the ping stops arriving. The scheduler
// re-evaluates freshness on every tick (cheap — no network call) using the same state machine as
// active checks, so heartbeats get identical incident/alert handling for free.
function touchHeartbeat(db, monitorId, detail, now = Date.now()) {
  db.prepare(
    `INSERT INTO heartbeat_state (monitor_id, last_beat_at, last_beat_detail) VALUES (?, ?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET last_beat_at = excluded.last_beat_at, last_beat_detail = excluded.last_beat_detail`
  ).run(monitorId, now, detail || null);
}

function minutesAgo(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `vor ${min} min`;
  return `vor ${Math.round(min / 60)} h`;
}

// config: { heartbeatIntervalSec, heartbeatGraceSec }
function heartbeatFreshness(config, lastBeatAt, now = Date.now()) {
  if (!lastBeatAt) return { up: false, latencyMs: null, detail: "noch kein Signal empfangen", meta: null };
  const deadline = lastBeatAt + (config.heartbeatIntervalSec || 3600) * 1000 + (config.heartbeatGraceSec || 300) * 1000;
  const up = now <= deadline;
  return {
    up,
    latencyMs: null,
    detail: up ? `letztes Signal ${minutesAgo(now - lastBeatAt)}` : `überfällig — letztes Signal ${minutesAgo(now - lastBeatAt)}`,
    meta: { lastBeatAt },
  };
}

module.exports = { touchHeartbeat, heartbeatFreshness, minutesAgo };
