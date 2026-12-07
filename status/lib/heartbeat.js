// Heartbeat monitors are the inverse of every other kind: instead of status reaching out, a
// backup job / cron / agent pings us, and we notice when the ping stops arriving. The scheduler
// re-evaluates freshness on every tick (cheap — no network call) using the same state machine as
// active checks, so heartbeats get identical incident/alert handling for free.
//
// Ein Signal kommt auf zwei Wegen an und läuft immer durch recordBeat(): der öffentliche
// Empfänger `/h/<token>` (server.js) und die Kommandozeile `bin/heartbeat.js` im Image, mit der
// scripts/backup.sh auf dem Host ohne Token im Skript meldet (docs/betrieb/backup.md).

const MAX_DETAIL = 200;

// ok = false: das meldende System sagt selbst, dass der Lauf gescheitert ist (backup.sh im
// Fehlerzweig, `/h/<token>?fail=1`). Der Monitor gilt dann sofort als gestört, ohne die Frist
// abzuwarten; das nächste Erfolgssignal setzt ihn zurück.
function touchHeartbeat(db, monitorId, detail, now = Date.now(), ok = true) {
  db.prepare(
    `INSERT INTO heartbeat_state (monitor_id, last_beat_at, last_beat_detail, last_beat_ok) VALUES (?, ?, ?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET last_beat_at = excluded.last_beat_at, last_beat_detail = excluded.last_beat_detail, last_beat_ok = excluded.last_beat_ok`
  ).run(monitorId, now, detail || null, ok ? 1 : 0);
}

// Monitor über Token (öffentlicher Empfänger) oder Name (Kommandozeile im Container) finden. Beim
// Namen gewinnt der gesperrte, vom Code angelegte Monitor („Tägliches Backup"), danach die kleinste id.
function findHeartbeatMonitor(db, { token, name } = {}) {
  if (token) {
    return db.prepare("SELECT id, name FROM monitors WHERE kind = 'heartbeat' AND json_extract(config, '$.heartbeatToken') = ?").get(String(token)) || null;
  }
  if (name) {
    return db.prepare("SELECT id, name FROM monitors WHERE kind = 'heartbeat' AND name = ? ORDER BY locked DESC, id ASC LIMIT 1").get(String(name)) || null;
  }
  return null;
}

// Gemeinsamer Codepfad für `/h/<token>` und `bin/heartbeat.js`. Liefert { ok: true, monitorId, name }
// oder { ok: false, error: "unknown" }; schreibt nur, wenn der Monitor existiert.
function recordBeat(db, { token, name, message, fail = false, now = Date.now() } = {}) {
  const monitor = findHeartbeatMonitor(db, { token, name });
  if (!monitor) return { ok: false, error: "unknown" };
  const detail = message ? String(message).slice(0, MAX_DETAIL) : null;
  touchHeartbeat(db, monitor.id, detail, now, !fail);
  return { ok: true, monitorId: monitor.id, name: monitor.name, failed: !!fail };
}

function minutesAgo(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `vor ${min} min`;
  return `vor ${Math.round(min / 60)} h`;
}

// Präfix, an dem lib/attention.js eine gemeldete Störung von einem ausbleibenden Signal unterscheidet.
const FAILED_BEAT_PREFIX = "Fehlschlag gemeldet";

// config: { heartbeatIntervalSec, heartbeatGraceSec }; lastBeat: { ok, detail } des letzten Signals
// (optional — ohne Angabe zählt es als Erfolg, wie bei allen Signalen vor Migration 17).
// createdAt (optional): ein neuer Heartbeat gilt erst als gestört, wenn seit dem Anlegen Intervall plus
// Kulanz ohne Signal verstrichen sind — nicht schon bei der ersten Prüfung (Durchklick 2026-12-08).
function heartbeatFreshness(config, lastBeatAt, now = Date.now(), lastBeat = null, createdAt = null) {
  if (!lastBeatAt) {
    const firstDeadline = createdAt ? createdAt + (config.heartbeatIntervalSec || 3600) * 1000 + (config.heartbeatGraceSec || 300) * 1000 : 0;
    if (now <= firstDeadline) return { up: true, latencyMs: null, detail: "wartet auf das erste Signal", meta: null };
    return { up: false, latencyMs: null, detail: "noch kein Signal empfangen", meta: null };
  }
  if (lastBeat && lastBeat.ok === 0) {
    const msg = lastBeat.detail ? `: ${lastBeat.detail}` : "";
    return { up: false, latencyMs: null, detail: `${FAILED_BEAT_PREFIX} ${minutesAgo(now - lastBeatAt)}${msg}`, meta: { lastBeatAt, failed: true } };
  }
  const deadline = lastBeatAt + (config.heartbeatIntervalSec || 3600) * 1000 + (config.heartbeatGraceSec || 300) * 1000;
  const up = now <= deadline;
  return {
    up,
    latencyMs: null,
    detail: up ? `letztes Signal ${minutesAgo(now - lastBeatAt)}` : `überfällig — letztes Signal ${minutesAgo(now - lastBeatAt)}`,
    meta: { lastBeatAt },
  };
}

module.exports = { touchHeartbeat, findHeartbeatMonitor, recordBeat, heartbeatFreshness, minutesAgo, FAILED_BEAT_PREFIX };
