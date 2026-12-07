// Drives the whole check loop: works out which monitors are due, runs them (bounded concurrency,
// no N+1 — one batch of parallel checks per tick, not one query per monitor per tick), advances
// each monitor's state machine, opens/closes incidents, fires alerts, and periodically compacts
// history. A single setInterval tick; every step below is cheap enough that a stack of this size
// (dozens, not thousands, of monitors) never needs a worker pool.
const { runCheck } = require("./checkers");
const { runInternalCheck } = require("./internal-checks");
const { heartbeatFreshness } = require("./heartbeat");
const { advance } = require("./state");
const { isInMaintenance, loadActiveWindows } = require("./maintenance");
const { compact } = require("./availability");
const { sendToChannel } = require("./alerts");
const { visibleCustomerSql, isCustomerVisible } = require("./customer-visibility");
// Hintergrundläufe ohne Benutzer: ausdrücklich SYSTEM (Kundenkreis „alle", Spec 4.1).
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { emitStackEvent } = require("./events");
const { notifyTransition } = require("./mail-notify");
const { consequenceOf, ancestorInMaintenance } = require("./dependencies");
const ticketAlerts = require("./ticket-alerts");

const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://status.${process.env.DOMAIN || "localhost"}`;
const BRAND_NAME = process.env.BRAND_NAME || process.env.DOMAIN || "";

// Ein Ereignis je Zustandswechsel, nie je Prüflauf — `transition` aus lib/state.js ist genau
// dieser Wechsel. Ein Heartbeat-Monitor meldet den Ausfall als `backup.heartbeat.missed`, weil
// die Console daraus ihre Backup-Kachel baut (Vertrag 2.3).
function emitTransitionEvent(db, monitor, transition, detail, now) {
  const customer = monitor.customer_id == null ? null : db.prepare("SELECT central_id FROM customers WHERE id = ?").get(monitor.customer_id);
  const type = transition === "up" ? "monitor.recovered" : monitor.kind === "heartbeat" ? "backup.heartbeat.missed" : "monitor.failed";
  emitStackEvent(db, {
    type,
    ts: now,
    customerId: customer ? customer.central_id || null : null,
    subject: { type: monitor.kind === "heartbeat" ? "backup" : "monitor", id: String(monitor.id), label: monitor.name, url: monitorUrl(monitor.id) },
    // Gekappt, nicht durchgereicht: `validateEvent()` verwirft ein Ereignis, dessen `data` über
    // 4 KB liegt, komplett und still (docs/plans/2026-09-22-review1-sicherheit.md, A14). Ein
    // Checker-Detail kann lang werden (Whois-Antwort, DNS-Diff) — dann wäre ausgerechnet der
    // interessante Ausfall der, der kein Ereignis erzeugt.
    data: { kind: monitor.kind, detail: shortDetail(detail) },
  });
}

// 300 Zeichen, dieselbe Grenze wie im Fan-out. Ohne Wert bleibt es null, nicht "".
function shortDetail(detail) {
  if (detail == null) return null;
  const text = String(detail).trim();
  if (!text) return null;
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

function monitorUrl(monitorId) {
  return `${PUBLIC_BASE_URL}/#/monitors?monitor=${monitorId}`;
}

// Eine gültige Quittierung (ohne Ablauf oder mit Ablauf in der Zukunft) — dieselbe Regel wie die
// Attention Queue (lib/attention.js).
function isAcked(db, monitorId, now) {
  const row = db.prepare("SELECT until FROM alert_acks WHERE monitor_id = ?").get(monitorId);
  return !!row && (row.until == null || row.until > now);
}

// Re-Audit R3 S-R1: eigenes Fenster, Kundenfenster ODER ein Vorfahre („hängt ab von“) in Wartung.
function inMaintenanceWithParents(db, windows, monitor, now) {
  if (isInMaintenance(windows, monitor.id, monitor.customer_id, now)) return true;
  return !!ancestorInMaintenance(db, monitor, (id, customerId) => isInMaintenance(windows, id, customerId, now));
}

const TICK_MS = 20000;
const MAX_CONCURRENT = 8;

// IDs der Monitore, deren Auswertung gerade läuft. Nötig, seit es eine schreibende Admin-Aktion
// auf `monitors.config` mit sofortigem Re-Check gibt („Neue Basis übernehmen"): ohne diese Sperre
// konnte ein Tick, der den Monitor mit der ALTEN Basis im Speicher hat und dessen DNS-Abfragen
// mehrere Sekunden dauern, nach dem Rebaseline fertig werden, den Zustand auf „gestört" setzen,
// einen Vorfall anlegen und einen GESTÖRT-Alarm schicken — unmittelbar nachdem der Admin die
// Änderung abgenickt hat. Zusätzlich hätten sich beide Läufe im Fenster
// loadState → advance → UPDATE überschnitten und Zählerstände verloren.
const inFlight = new Set();

// Prüfen und Reservieren in EINEM synchronen Schritt. Getrennt („has(...)" hier, „add(...)" dort)
// liegt zwischen beiden ein Yield-Punkt, an dem eine wartende Continuation den Slot belegen kann —
// genau die Lücke, die die erste Fassung noch offen ließ.
function acquire(monitorId) {
  if (inFlight.has(monitorId)) return false;
  inFlight.add(monitorId);
  return true;
}
function release(monitorId) {
  inFlight.delete(monitorId);
}

// Deterministic per-monitor jitter (0–10% of its interval, capped at 5s) so monitors sharing an
// interval don't all fire in the same tick forever.
function jitterMs(monitorId, intervalMs) {
  const h = (monitorId * 2654435761) % 100000;
  return Math.round((h / 100000) * Math.min(intervalMs * 0.1, 5000));
}

async function runWithConcurrency(items, limit, fn) {
  const results = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function parseMeta(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null; // eine kaputte meta-Zeile darf keinen Tick abbrechen
  }
}

// Alarm bei „up, aber Warnung" (Zertifikat läuft bald ab, DNSBL antwortet nicht, SPF nur ~all …).
// Rein und ohne db, damit die Regel ohne Datenbank testbar bleibt.
//
// Es feuert ausschließlich der Übergang false→true MIT vorhandenem Vorzustand: beim allerersten
// Check eines Monitors ist prevMeta null, und Dauerwarnungen (p=none, ~all) würden dann beim
// Anlegen oder beim Seeden eine Alarmflut auslösen. Der Rückweg (true→false) meldet nichts — eine
// verschwundene Warnung ist keine Nachricht wert, solange der Monitor durchgehend up war.
function shouldAlertWarn(prevMeta, result, inMaintenance) {
  if (inMaintenance) return false;
  if (!result || !result.up) return false;
  if (!result.meta || result.meta.warn !== true) return false;
  if (prevMeta == null) return false;
  return prevMeta.warn !== true;
}

function loadState(db, monitorId) {
  const row = db.prepare("SELECT state, consecutive_fail as consecutiveFail, consecutive_ok as consecutiveOk, flap_transitions as flapTransitions FROM monitor_state WHERE monitor_id = ?").get(monitorId);
  if (!row) return { state: "unknown", consecutiveFail: 0, consecutiveOk: 0, flapTransitions: [] };
  return { state: row.state, consecutiveFail: row.consecutiveFail, consecutiveOk: row.consecutiveOk, flapTransitions: JSON.parse(row.flapTransitions || "[]") };
}

// Statt eines Alarms über Kanäle/Mail ein Eintrag im Änderungslog — sichtbar im Reiter „Alarme",
// aber ohne dass irgendjemand geweckt wird. `channel_id` bleibt NULL (kein Kanal war beteiligt).
function logSuppressed(db, monitor, consequence, now) {
  db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, 'suppressed', ?, 1, ?)").run(
    monitor.id, now, `Folge von „${consequence.name}“ — kein eigener Alarm`
  );
}

async function dispatchAlerts(db, monitor, kind, detail, now) {
  const rules = db.prepare("SELECT * FROM alert_rules WHERE monitor_id = ? OR monitor_id IS NULL").all(monitor.id);
  if (rules.length === 0) return;
  const c = monitor.customer_id ? db.prepare("SELECT name, central_id FROM customers WHERE id = ?").get(monitor.customer_id) : null;
  // Deep-Link und IDs in jede Nachricht (Alarm-Hygiene, Audit A6): aus Teams/Slack/Mail direkt in
  // den Monitor springen, der generische Webhook bekommt dieselben Angaben maschinenlesbar.
  const event = {
    kind, monitorName: monitor.name, customerName: c ? c.name : null, detail, ts: now,
    monitorId: monitor.id, customerCentralId: c ? c.central_id || null : null, url: monitorUrl(monitor.id),
  };
  const logInsert = db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, ?, ?, ?, ?, ?)");
  for (const rule of rules) {
    const channel = db.prepare("SELECT * FROM alert_channels WHERE id = ? AND active = 1").get(rule.channel_id);
    if (!channel) continue;
    try {
      await sendToChannel(channel, event);
      logInsert.run(monitor.id, channel.id, kind, now, 1, null);
    } catch (err) {
      logInsert.run(monitor.id, channel.id, kind, now, 0, String(err.message || err));
    }
  }
}

// Escalation/repeat reminders for incidents that are still open. Runs once per tick over all
// currently-down/flapping monitors that have an escalate_after_minutes or repeat_minutes rule.
async function runEscalations(db, now, maintenanceWindows = loadActiveWindows(db)) {
  // Ein Kunde im Papierkorb bekommt keine Eskalationen mehr — offene Vorgänge bleiben stehen
  // (nichts wird gelöscht), aber es wird nichts Neues für sie gemeldet.
  const downMonitors = db
    .prepare(`SELECT m.* FROM monitors m JOIN monitor_state s ON s.monitor_id = m.id WHERE s.state IN ('down','flapping') AND m.active = 1 AND ${visibleCustomerSql("m.customer_id", SYSTEM)}`)
    .all();
  for (const monitor of downMonitors) {
    // Eine Folgestörung eskaliert nicht gesondert — sie hat ja nie einen eigenen Alarm bekommen,
    // den man erinnern müsste. Ist der Eltern-Monitor inzwischen wieder da, zählt dieser Monitor ab
    // dem nächsten Tick wieder normal mit (kein Zustand hier gespeichert, jede Prüfung ist frisch).
    if (consequenceOf(db, monitor)) continue;
    // Quittiert heißt: jemand kümmert sich — keine Wiederholung, keine Eskalation, bis die
    // Quittierung abläuft oder der Monitor sich erholt (dann wird sie ohnehin gelöscht). Im
    // Wartungsfenster ist die Störung erwartet und wird ebenfalls nicht weiter gemeldet.
    if (isAcked(db, monitor.id, now)) continue;
    if (inMaintenanceWithParents(db, maintenanceWindows, monitor, now)) continue;
    const rules = db.prepare("SELECT * FROM alert_rules WHERE (monitor_id = ? OR monitor_id IS NULL) AND (escalate_after_minutes IS NOT NULL OR repeat_minutes IS NOT NULL)").all(monitor.id);
    if (rules.length === 0) continue;
    const incident = db.prepare("SELECT * FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL ORDER BY started_at DESC LIMIT 1").get(monitor.id);
    if (!incident) continue;
    for (const rule of rules) {
      // Nur Störungs-Alarme zählen als „zuletzt gemeldet". Ein Warn-Alarm (Monitor ist erreichbar,
      // meldet aber eine bald ablaufende Frist) würde die fällige Eskalation eines offenen
      // Vorfalls sonst um die volle Eskalationsfrist verschieben.
      const lastAlert = db
        .prepare("SELECT ts FROM alert_log WHERE monitor_id = ? AND channel_id = ? AND kind IN ('down','escalation') ORDER BY ts DESC LIMIT 1")
        .get(monitor.id, rule.channel_id);
      const sinceIncidentMin = (now - incident.started_at) / 60000;
      const sinceLastAlertMin = lastAlert ? (now - lastAlert.ts) / 60000 : Infinity;
      const dueEscalation = rule.escalate_after_minutes != null && sinceIncidentMin >= rule.escalate_after_minutes && sinceLastAlertMin >= rule.escalate_after_minutes;
      const dueRepeat = rule.repeat_minutes != null && sinceLastAlertMin >= rule.repeat_minutes;
      if (dueEscalation || dueRepeat) {
        const state = db.prepare("SELECT last_detail FROM monitor_state WHERE monitor_id = ?").get(monitor.id);
        await dispatchAlerts(db, monitor, "escalation", state ? state.last_detail : "", now);
        break; // one escalation dispatch per monitor per tick is enough even with several matching rules
      }
    }
  }
}

// `options.locked` sagt: der Aufrufer hält den Slot schon (die Rebaseline-Route, die zwischen
// ihrem acquire und diesem Aufruf die Konfiguration schreibt). Ohne dieses Kennzeichen müsste sie
// den Slot vor dem Aufruf freigeben — und genau dann könnte ein Tick dazwischenrutschen.
async function evaluateMonitor(db, monitor, now, maintenanceWindows, options = {}) {
  if (options.locked) return evaluateMonitorInner(db, monitor, now, maintenanceWindows);
  if (!acquire(monitor.id)) return; // läuft bereits — kein zweiter Durchgang
  try {
    return await evaluateMonitorInner(db, monitor, now, maintenanceWindows);
  } finally {
    release(monitor.id);
  }
}

async function evaluateMonitorInner(db, fromCaller, now, maintenanceWindows) {
  // Die Zeile frisch lesen, nicht die aus dem Tick-Start verwenden: zwischen `SELECT * FROM
  // monitors` am Anfang eines Ticks und dem Moment, in dem ein Arbeiter diesen Monitor abarbeitet,
  // liegen bis zu mehrere Sekunden — in denen eine Admin-Aktion Ziel, Konfiguration (dnsdrift-
  // Basis!) oder den Aktiv-Zustand geändert haben kann. Mit dem veralteten Objekt hätte der Tick
  // gegen die alte Basis geprüft und die gerade abgenickte Änderung als Störung gemeldet.
  const monitor = db.prepare("SELECT * FROM monitors WHERE id = ?").get(fromCaller.id);
  if (!monitor || !monitor.active) return; // zwischenzeitlich gelöscht oder pausiert
  if (!isCustomerVisible(db, monitor.customer_id)) return; // Kunde ist inzwischen im Papierkorb

  let result;
  if (monitor.kind === "internal") {
    result = await runInternalCheck(monitor.target);
  } else if (monitor.kind === "heartbeat") {
    const hb = db.prepare("SELECT last_beat_at, last_beat_ok, last_beat_detail FROM heartbeat_state WHERE monitor_id = ?").get(monitor.id);
    const config = JSON.parse(monitor.config || "{}");
    result = heartbeatFreshness(config, hb ? hb.last_beat_at : null, now, hb ? { ok: hb.last_beat_ok, detail: hb.last_beat_detail } : null, monitor.created_at || null);
  } else {
    const config = JSON.parse(monitor.config || "{}");
    result = await runCheck(monitor.kind, monitor.target, config);
  }

  const inMaintenance = inMaintenanceWithParents(db, maintenanceWindows, monitor, now);
  // Vor jedem UPDATE lesen: danach steht in last_meta schon das neue Ergebnis, und der
  // Warn-Übergang wäre nicht mehr erkennbar.
  const prevMetaRow = db.prepare("SELECT last_meta FROM monitor_state WHERE monitor_id = ?").get(monitor.id);
  const prevMeta = parseMeta(prevMetaRow ? prevMetaRow.last_meta : null);

  db.prepare("INSERT INTO checks_raw (monitor_id, ts, up, latency_ms, detail, meta, counted) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    monitor.id, now, result.up ? 1 : 0, result.latencyMs, result.detail || null, result.meta ? JSON.stringify(result.meta) : null, inMaintenance ? 0 : 1
  );

  if (inMaintenance) {
    // `last_meta` wird hier bewusst NICHT mitgeschrieben. Der Warn-Alarm erkennt den Übergang
    // false→true am Vergleich mit last_meta; würde das Wartungsfenster die neue meta hinterlegen,
    // wäre nach dem Fenster prevMeta.warn bereits true, der Übergang hätte also stattgefunden,
    // ohne dass je jemand benachrichtigt wurde — und er fände nie wieder statt, solange die
    // Warnung anhält (Beispiel: Fenster Sa 02:00–06:00, Zertifikatswarnung entsteht um 03:00).
    // Der aktuelle Text steht in last_detail, die vollständige meta jedes Laufs in checks_raw.
    db.prepare("UPDATE monitor_state SET last_check_at = ?, last_up = ?, last_latency_ms = ?, last_detail = ? WHERE monitor_id = ?").run(
      now, result.up ? 1 : 0, result.latencyMs, result.detail || null, monitor.id
    );
    // Eine gute Prüfung im Wartungsfenster zählt zwar nicht für die Verfügbarkeit, ist aber
    // sehr wohl der Beleg „zuletzt lief es" — genau das zeigt die Alarmkarte an.
    if (result.up) db.prepare("UPDATE monitor_state SET last_ok_at = ? WHERE monitor_id = ?").run(now, monitor.id);
    return;
  }

  const prevState = loadState(db, monitor.id);
  const retries = monitor.retries_before_down || 1;
  const { next, transition } = advance(prevState, result.up, retries, now);

  // Zustandswechsel und Ereignis gehören in DIESELBE Transaktion: stürzt der Prozess dazwischen
  // ab, steht der Monitor sonst auf „gestört", ohne dass je ein `monitor.failed` die Outbox
  // erreicht hat — der Zustand wäre geschrieben, das Ereignis für immer verloren
  // (docs/plans/2026-09-22-review1-fachlogik.md, Befund 7; so verlangt es auch der Kopf von
  // client/stack-events.js). `emit()` schreibt für SQLite synchron, passt also hinein.
  // Der Alarmversand bleibt bewusst draußen — er spricht mit dem Netz und darf keine
  // Schreibsperre halten.
  // Hängt dieser Monitor an einem Eltern-Monitor, der gerade selbst gestört ist, ist eine neue
  // Störung hier eine FOLGE davon: kein eigener Alarm über Kanäle oder die persönliche Mail — der
  // Ausfall wird trotzdem ganz normal als Vorfall geführt (Verfügbarkeit, Attention Queue), nur
  // still. `consequence` wird auch für die Wiederherstellung gebraucht: ob DIESE Störung beim
  // Öffnen als Folge markiert war, entscheidet — nicht der (möglicherweise inzwischen andere)
  // Zustand des Eltern-Monitors im Moment der Erholung.
  const consequence = transition === "down" ? consequenceOf(db, monitor) : null;
  const openIncidentBefore =
    transition === "up" ? db.prepare("SELECT started_at, consequence_of_id, consequence_released_at FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL ORDER BY started_at DESC LIMIT 1").get(monitor.id) : null;
  // Eine nachträglich gelöste Folge-Markierung (releaseConsequences) hat Alarm und Ticket schon
  // nachgeholt — dann gehört auch die Erholung gemeldet.
  const wasConsequence = !!(openIncidentBefore && openIncidentBefore.consequence_of_id != null && openIncidentBefore.consequence_released_at == null);

  const writeTransition = db.transaction(() => {
    db.prepare(
      `UPDATE monitor_state SET state = ?, consecutive_fail = ?, consecutive_ok = ?, last_change_at = ?, last_check_at = ?, last_up = ?, last_latency_ms = ?, last_detail = ?, last_meta = ?, flap_transitions = ? WHERE monitor_id = ?`
    ).run(next.state, next.consecutiveFail, next.consecutiveOk, next.lastChangeAt || null, now, result.up ? 1 : 0, result.latencyMs, result.detail || null, result.meta ? JSON.stringify(result.meta) : null, JSON.stringify(next.flapTransitions), monitor.id);

    // „Letzte erfolgreiche Prüfung" der Alarmkarte: eigener Zeitstempel statt einer Rückrechnung
    // über checks_raw, die nach dreißig Tagen Aufbewahrung nichts mehr fände.
    if (result.up) db.prepare("UPDATE monitor_state SET last_ok_at = ? WHERE monitor_id = ?").run(now, monitor.id);

    if (transition === "down") {
      db.prepare("INSERT INTO incidents (monitor_id, started_at, cause, consequence_of_id) VALUES (?, ?, ?, ?)").run(monitor.id, now, result.detail || null, consequence ? consequence.id : null);
      emitTransitionEvent(db, monitor, "down", result.detail, now);
    } else if (transition === "up") {
      db.prepare("UPDATE incidents SET resolved_at = ? WHERE monitor_id = ? AND resolved_at IS NULL").run(now, monitor.id);
      // Eine Quittierung gilt für genau diesen Ausfall — ist der Monitor wieder da, ist sie
      // verbraucht. Sonst bliebe der nächste Ausfall desselben Monitors stumm auf „info".
      db.prepare("DELETE FROM alert_acks WHERE monitor_id = ?").run(monitor.id);
      db.prepare("UPDATE monitors SET escalated_at = NULL, escalated_to = NULL WHERE id = ?").run(monitor.id);
      emitTransitionEvent(db, monitor, "up", result.detail, now);
    }
  });
  // Beginn des Vorfalls, der gleich geschlossen wird — für „Dauer der Störung" in der Mail.
  const openIncident = transition === "up" ? openIncidentBefore : null;
  writeTransition();

  // Folgestörungen bekommen weder die persönliche Mail noch einen Kanal-Alarm — weder beim
  // Auftreten noch bei der Erholung (die käme sonst ohne vorausgegangene Meldung aus heiterem
  // Himmel). Stattdessen ein stiller Hinweis im Änderungslog, damit die Unterdrückung nachvollzogen
  // werden kann.
  const suppressed = transition === "down" ? consequence : transition === "up" && wasConsequence ? openIncidentBefore : null;

  if (transition && !suppressed) {
    // Persönliche Mail an tool-status über settings (lib/mail-notify.js), läuft im Hintergrund.
    const customer = monitor.customer_id ? db.prepare("SELECT name, central_id FROM customers WHERE id = ?").get(monitor.customer_id) : null;
    notifyTransition({
      monitor, transition, detail: result.detail, customerName: customer ? customer.name : null, customerCentralId: customer ? customer.central_id : null, now,
      since: openIncident ? openIncident.started_at : null, baseUrl: PUBLIC_BASE_URL, brandName: BRAND_NAME,
    });
  }

  if (transition === "down") {
    if (consequence) logSuppressed(db, monitor, consequence, now);
    else await dispatchAlerts(db, monitor, "down", result.detail, now);
  } else if (transition === "up" && !wasConsequence) {
    await dispatchAlerts(db, monitor, "up", result.detail, now);
  }

  // Störung → Ticket (Paket alarm-ticket), nach der Ticket-Regel des Monitors (Dreistufe, P7 — die
  // Entscheidung fällt in lib/ticket-alerts.js wantsTicket). Dieselben Regeln wie
  // für Kanal-Alarme: ein Wechsel, keine Folgestörung (weder beim Auftreten noch bei der Erholung),
  // im Wartungsfenster ohnehin nie (dort endet diese Funktion oben vor jedem Wechsel).
  if ((transition === "down" && !consequence) || (transition === "up" && !wasConsequence)) {
    await ticketAlerts.reportMonitor(db, monitor, transition === "down" ? "firing" : "resolved", { detail: result.detail, now, url: monitorUrl(monitor.id) });
  }

  if (shouldAlertWarn(prevMeta, result, inMaintenance)) {
    await dispatchAlerts(db, monitor, "warn", result.detail, now);
  }
}

// Re-Audit R3 S-R1: Folge-Markierung lösen. Die Folge-Eigenschaft wird beim ÖFFNEN einer Störung
// festgeschrieben; erholt sich der Eltern-Monitor, während dieser Monitor gestört bleibt, gäbe es
// keinen weiteren Zustandswechsel — der echte Zweitfehler bliebe ohne Alarm und Ticket. Deshalb im
// Takt: offene Folge-Vorfälle, deren Kette nicht mehr gestört (und nicht in Wartung) ist und die
// seit der Erholung des Eltern-Monitors mindestens `retries_before_down` weitere Fehlprüfungen
// hatten (sonst alarmierte jeder Kind-Monitor, dessen nächste Prüfung noch aussteht), werden gelöst
// (`consequence_released_at`) und bekommen Mail, Kanal-Alarm und — falls eingeschaltet — das Ticket.
async function releaseConsequences(db, now, maintenanceWindows = loadActiveWindows(db)) {
  const rows = db
    .prepare(
      `SELECT i.id AS incident_id, i.started_at AS incident_started_at, i.consequence_of_id, m.*
         FROM incidents i
         JOIN monitors m ON m.id = i.monitor_id
         JOIN monitor_state s ON s.monitor_id = m.id
        WHERE i.resolved_at IS NULL AND i.consequence_of_id IS NOT NULL AND i.consequence_released_at IS NULL
          AND s.state IN ('down','flapping') AND m.active = 1 AND ${visibleCustomerSql("m.customer_id", SYSTEM)}`
    )
    .all();
  const released = [];
  for (const row of rows) {
    if (inFlight.has(row.id)) continue;
    if (consequenceOf(db, row)) continue; // Kette weiterhin gestört — bleibt Folge
    if (inMaintenanceWithParents(db, maintenanceWindows, row, now)) continue;
    const parent = db
      .prepare("SELECT m.name, s.last_change_at FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id WHERE m.id = ?")
      .get(row.consequence_of_id);
    const since = Math.max(row.incident_started_at, (parent && parent.last_change_at) || 0);
    // Nur Prüfungen AUSSERHALB einer Wartung zählen (`counted = 1`, siehe evaluateMonitorInner). Lag
    // der Eltern-Monitor in Wartung, ist sein Zustand eingefroren und `last_change_at` kann alt sein —
    // dann zählten sonst die Fehlprüfungen des Kinds aus dem Fenster mit, und die Folge-Markierung
    // fiele direkt nach Fensterende, bevor das Kind überhaupt neu geprüft wurde (Tiefe-Audit S3).
    const failsSince = db.prepare("SELECT COUNT(*) AS n FROM checks_raw WHERE monitor_id = ? AND ts > ? AND up = 0 AND counted = 1").get(row.id, since).n;
    if (failsSince < Math.max(1, row.retries_before_down || 1)) continue;
    const upd = db.prepare("UPDATE incidents SET consequence_released_at = ? WHERE id = ? AND consequence_released_at IS NULL").run(now, row.incident_id);
    if (!upd.changes) continue;
    const monitor = { ...row, id: row.id };
    const state = db.prepare("SELECT last_detail FROM monitor_state WHERE monitor_id = ?").get(row.id);
    const lastDetail = state && state.last_detail ? ` — ${state.last_detail}` : "";
    const detail = `Weiterhin gestört, obwohl „${parent ? parent.name : "der Eltern-Monitor"}“ wieder erreichbar ist${lastDetail}`;
    db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, 'consequence_released', ?, 1, ?)").run(row.id, now, detail);
    const customer = row.customer_id ? db.prepare("SELECT name, central_id FROM customers WHERE id = ?").get(row.customer_id) : null;
    notifyTransition({ monitor, transition: "down", detail, customerName: customer ? customer.name : null, customerCentralId: customer ? customer.central_id : null, now, since: null, baseUrl: PUBLIC_BASE_URL, brandName: BRAND_NAME });
    await dispatchAlerts(db, monitor, "down", detail, now);
    await ticketAlerts.reportMonitor(db, monitor, "firing", { detail, now, url: monitorUrl(monitor.id) });
    released.push(row.id);
  }
  return released;
}

async function tick(db) {
  const now = Date.now();
  // Ein Monitor eines Kunden im Papierkorb wird gar nicht erst als fällig betrachtet — kein Check,
  // kein Vorfall, kein Alarm, solange der Kunde inaktiv ist.
  const monitors = db.prepare(`SELECT * FROM monitors WHERE active = 1 AND ${visibleCustomerSql("customer_id", SYSTEM)}`).all();
  const maintenanceWindows = loadActiveWindows(db);
  const due = monitors.filter((m) => {
    if (inFlight.has(m.id)) return false; // läuft noch aus einem früheren Tick oder aus einer Route
    if (m.kind === "heartbeat") return true; // freshness check is free, always re-evaluate
    const state = db.prepare("SELECT last_check_at FROM monitor_state WHERE monitor_id = ?").get(m.id);
    const lastCheckAt = state ? state.last_check_at : null;
    if (!lastCheckAt) return true;
    const intervalMs = Math.max(m.interval_seconds, 10) * 1000;
    return now - lastCheckAt >= intervalMs + jitterMs(m.id, intervalMs);
  });

  // `due` wird einmal am Anfang gefiltert, die acht Arbeiter greifen sich ihre Monitore aber
  // nacheinander ab — bis ein Arbeiter an Monitor 7 kommt, kann die Rebaseline-Route ihn längst
  // übernommen haben. Deshalb reserviert erst evaluateMonitor selbst (synchron, prüfen und
  // belegen in einem Schritt) und überspringt, wenn der Slot belegt ist.
  await runWithConcurrency(due, MAX_CONCURRENT, (m) =>
    evaluateMonitor(db, m, now, maintenanceWindows).catch((err) => console.error("check failed", m.id, err))
  );
  await releaseConsequences(db, now, maintenanceWindows).catch((err) => console.error("consequence sweep failed", err));
  await runEscalations(db, now, maintenanceWindows).catch((err) => console.error("escalation sweep failed", err));
  // Störung → Ticket: liegengebliebene Meldungen erneut zustellen (lib/ticket-alerts.js).
  await ticketAlerts.retryPending(db, now).catch((err) => console.error("ticket outbox failed", err));

  // compact() merkt sich selbst, bis zu welcher Stunde verdichtet ist (Wasserstand), und ist
  // deshalb in jedem Tick unschädlich; der Stundentakt spart nur die Aufräum-DELETEs.
  const lastCompact = db.prepare("SELECT value FROM meta WHERE key = 'last_compact_at'").get();
  if (!lastCompact || now - Number(lastCompact.value) >= 60 * 60 * 1000) {
    compact(db, now);
    db.prepare("INSERT INTO meta (key, value) VALUES ('last_compact_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(now));
  }
}

function start(db) {
  tick(db).catch((err) => console.error("initial tick failed", err));
  return setInterval(() => tick(db).catch((err) => console.error("tick failed", err)), TICK_MS);
}

module.exports = { start, tick, evaluateMonitor, runEscalations, releaseConsequences, inMaintenanceWithParents, monitorUrl, jitterMs, shouldAlertWarn, inFlight, acquire, release };
