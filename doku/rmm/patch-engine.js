// Patchmanagement, Datenbankseite (Masterplan Kap. 90–94).
//
//   ingestScan()     Suchergebnis eines Agenten → rmm_device_patches
//   ingestInstall()  Installationsergebnis → Zustände je Update
//   tick()           alle fünf Minuten: fällige Suchen anstoßen, Gesundheits-Tor prüfen, im
//                    Wartungsfenster installieren — im Fenster der Richtlinie oder, wenn eines läuft bzw.
//                    innerhalb der Ring-Frist beginnt, in einem Wartungsfenster mit „Patches bevorzugt"
//                    (rmm_maintenance.prefer_patching, patches.chooseInstallWindow)
//   evaluateGates()  Gesundheits-Tor (P1-3): auffällige Updates je Kunde (ab 2 Kunden überall) anhalten
//   ringStatus()     Beobachtungszeit je Kunde und Ring für die Anzeige am Gerät
//
// Die Pakete kommen weiter von Microsoft (Kap. 91). EMHA entscheidet, WAS und WANN — und was mit
// dem Neustart passiert (Kap. 94), das setzt der Agent nach der Richtlinie um.
const patches = require("./patches");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandState = require("./command-state");
const schedule = require("./job-schedule");
const commandQueue = require("./command-queue");
const commandGuard = require("../lib/command-guard");
const intakeGuard = require("../lib/intake-guard");
const maintenance = require("../lib/maintenance");

const LOCK_PATCH = 7744;
const SCAN_EVERY_HOURS = 24;
const MAX_ATTEMPTS = 3;
const TZ = "Europe/Berlin";

async function ingestScan(db, agent, data) {
  const scan = patches.normalizeScan(data);
  const seen = scan.updates.map((u) => u.update_id);
  for (const u of scan.updates) {
    await db.query(
      `INSERT INTO rmm_device_patches (agent_id, update_id, revision, title, kb, severity, categories, update_type, size_mb, reboot_behavior, released_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (agent_id, update_id) DO UPDATE SET
         revision = EXCLUDED.revision, title = EXCLUDED.title, kb = EXCLUDED.kb, severity = EXCLUDED.severity,
         categories = EXCLUDED.categories, update_type = EXCLUDED.update_type, size_mb = EXCLUDED.size_mb,
         reboot_behavior = EXCLUDED.reboot_behavior, released_at = EXCLUDED.released_at, last_seen_at = now(),
         -- Wieder aufgetaucht (Installation zurückgerollt, anderes Update ersetzt): wieder offen.
         status = CASE WHEN rmm_device_patches.status IN ('installed', 'reboot_required') THEN 'detected' ELSE rmm_device_patches.status END`,
      [agent.id, u.update_id, u.revision, u.title, u.kb, u.severity, u.categories, u.update_type, u.size_mb, u.reboot_behavior, u.released_at]);
  }
  // Nicht mehr gemeldet = installiert (oder durch ein neueres ersetzt). "installing" gehört dazu:
  // eine Installation, deren Ergebnis verloren ging, ist spätestens beim nächsten Scan geklärt.
  await db.query(
    `UPDATE rmm_device_patches SET status = 'installed', installed_at = COALESCE(installed_at, now())
      WHERE agent_id = $1 AND status IN ('detected', 'failed', 'installing') AND NOT (update_id = ANY($2::text[]))`,
    [agent.id, seen]);
  await db.query(
    `UPDATE rmm_agents SET last_patch_scan_at = now(), patch_pending_reboot = $2 WHERE id = $1`,
    [agent.id, scan.pendingReboot]);
  return scan.updates.length;
}

async function ingestInstall(db, agent, command, data) {
  const res = patches.normalizeInstall(data);
  const asked = Array.isArray(command.params && command.params.updateIds) ? command.params.updateIds.map((x) => String(x).toLowerCase()) : [];
  const reported = new Set();
  for (const i of res.items) {
    reported.add(i.update_id);
    await db.query(
      `UPDATE rmm_device_patches SET status = $3, installed_at = CASE WHEN $3 IN ('installed', 'reboot_required') THEN now() ELSE installed_at END,
              last_result = $4, last_attempt_at = now()
        WHERE agent_id = $1 AND update_id = $2`,
      [agent.id, i.update_id, i.ok ? (res.rebootRequired ? "reboot_required" : "installed") : "failed",
       i.ok ? `ok (${i.resultCode})` : `Fehler ${i.resultCode}${i.hresult ? ` / 0x${(i.hresult >>> 0).toString(16).toUpperCase()}` : ""}`]);
  }
  // Angefragt, aber nicht im Ergebnis (Befehl scheiterte ganz, Update war schon weg): zurück auf
  // "detected" — der nächste Scan klärt es. Ein Fehlschlag zählt als Versuch.
  // Ereignis-Rückgrat: patch.failed je Installationslauf mit gescheiterten Updates (Verweis + KB).
  const failedIds = res.items.filter((i) => !i.ok).map((i) => i.update_id);
  if (failedIds.length) {
    const kb = await db.query(`SELECT update_id, kb FROM rmm_device_patches WHERE agent_id = $1 AND update_id = ANY($2::text[])`, [agent.id, failedIds])
      .then((r) => r.rows).catch(() => []);
    await require("../lib/doku-events").patchFailed(db, agent, failedIds.map((id) => ({ update_id: id, kb: (kb.find((k) => k.update_id === id) || {}).kb })));
  }
  const missing = asked.filter((id) => !reported.has(id));
  if (missing.length) {
    await db.query(
      `UPDATE rmm_device_patches SET status = CASE WHEN $3 THEN 'detected' ELSE 'failed' END, last_result = $4, last_attempt_at = now()
        WHERE agent_id = $1 AND update_id = ANY($2::text[]) AND status = 'installing'`,
      [agent.id, missing, command.status === "success", command.status === "success" ? "nicht mehr ausstehend" : String(command.output || "fehlgeschlagen").slice(0, 300)]);
  }
  await db.query(`UPDATE rmm_agents SET patch_pending_reboot = patch_pending_reboot OR $2 WHERE id = $1`, [agent.id, res.rebootRequired]);
  // Agent 2.6: "Benutzer benachrichtigen" und "nach Frist erzwingen" fragen den Benutzer (Neustart
  // jetzt/später) statt einer bloßen Meldung — reboot-requests.js übernimmt ab hier.
  const policy = command.params && command.params.reboot;
  if (res.rebootRequired && (policy === "notify" || policy === "force_after_deadline")) {
    await require("./reboot-requests").create(db, agent, {
      reason: "Windows-Updates wurden installiert", requestedBy: "Windows Update",
      deadlineHours: policy === "force_after_deadline" ? Number(command.params.deadlineHours) || 72 : null, deferMinutes: 120,
    }).catch((err) => console.error("Neustart-Anfrage:", err.message));
  }
}

// --- Hängende Installationen freigeben (Re-Audit R1, N7) ----------------------------------------
//
// Beim Einreihen steht ein Update auf 'installing'. Kommt kein Ergebnis — der Befehl lief ab, weil
// das Gerät im Fenster aus war (expireStaleCommands, Poll-Aufräumen), oder jemand hat ihn storniert
// (Abbrechen, Token-Widerruf, außer Betrieb, Kunde abbauen) —, setzte ihn bisher niemand zurück:
// der Tick nimmt nur 'detected'/'failed', der Scan lässt 'installing' stehen. Das Update wäre auf
// diesem Gerät nie wieder automatisch gekommen.
//
// Statt jeden Stornier- und Ablaufpfad einzeln anzufassen, räumt der Patch-Takt zentral auf: jedes
// 'installing' ohne offenen PATCH_INSTALL seines Geräts bekommt den Zustand, den das Ende seines
// letzten Befehls nahelegt:
//   nie zugestellt (abgelaufen/storniert) → 'detected', Versuch zählt nicht, nächstes Fenster
//   zugestellt, dann abgelaufen/abgebrochen → 'failed' (Versuch zählt, höchstens MAX_ATTEMPTS;
//                                             kein Befund fürs Gesundheits-Tor)
//   beendet mit Ergebnis, das nicht ankam   → 'detected' (der nächste Scan klärt es)
// Ein gerade beendeter Befehl (Ergebnis wird noch verbucht, agent-api.js → ingestInstall) bleibt
// SETTLE_MINUTES unangetastet.
const SETTLE_MINUTES = 2;
const STUCK_REASON = {
  missed: "Wartungsfenster verpasst (Gerät nicht erreichbar) — neuer Versuch im nächsten Fenster",
  cancelled: "Installation vor der Zustellung abgebrochen — neuer Versuch im nächsten Fenster",
  lost: "Installation ohne Ergebnis abgebrochen (Zeit überschritten oder Agent beendet)",
  noResult: "Installation ohne Ergebnis beendet — der nächste Scan klärt den Stand",
  orphan: "Installation ohne zugehörigen Befehl — neuer Versuch im nächsten Fenster",
};

async function releaseStuckInstalls(db) {
  const { rows } = await db.query(
    `WITH stuck AS (
       SELECT p.agent_id, p.update_id, c.status AS cmd_status, c.delivered_at IS NOT NULL AS delivered
         FROM rmm_device_patches p
         LEFT JOIN LATERAL (
           SELECT status, delivered_at, finished_at FROM rmm_commands c
            WHERE c.agent_id = p.agent_id AND c.type = 'PATCH_INSTALL' AND c.params->'updateIds' ? p.update_id
            ORDER BY c.created_at DESC LIMIT 1) c ON true
        WHERE p.status = 'installing'
          AND NOT EXISTS (SELECT 1 FROM rmm_commands o WHERE o.agent_id = p.agent_id AND o.type = 'PATCH_INSTALL'
                             AND o.status IN ('queued', 'delivered', 'running'))
          AND (c.finished_at IS NULL OR c.finished_at < now() - ($1 || ' minutes')::interval)
     ), decided AS (
       SELECT agent_id, update_id,
              CASE WHEN cmd_status IS NULL THEN 'orphan'
                   WHEN cmd_status IN ('expired', 'cancelled') AND NOT delivered THEN CASE WHEN cmd_status = 'expired' THEN 'missed' ELSE 'cancelled' END
                   WHEN cmd_status IN ('expired', 'cancelled') THEN 'lost'
                   ELSE 'noResult' END AS why
         FROM stuck
     )
     UPDATE rmm_device_patches p
        SET status = CASE WHEN d.why = 'lost' THEN 'failed' ELSE 'detected' END,
            attempts = CASE WHEN d.why IN ('missed', 'cancelled', 'orphan') THEN GREATEST(p.attempts - 1, 0) ELSE p.attempts END,
            -- last_attempt_at bleibt: ohne Ergebnis weiß niemand, ob das Update schuld ist — das
            -- Gesundheits-Tor (failed + last_attempt_at im Fenster) soll daraus keinen Befund machen.
            last_result = CASE d.why WHEN 'missed' THEN $2 WHEN 'cancelled' THEN $3 WHEN 'lost' THEN $4 WHEN 'noResult' THEN $5 ELSE $6 END
       FROM decided d
      WHERE p.agent_id = d.agent_id AND p.update_id = d.update_id AND p.status = 'installing'
      RETURNING p.agent_id, p.update_id, d.why`,
    [String(SETTLE_MINUTES), STUCK_REASON.missed, STUCK_REASON.cancelled, STUCK_REASON.lost, STUCK_REASON.noResult, STUCK_REASON.orphan]);
  return rows;
}

// Wartungsfenster in der Zeitzone des Betreibers (Kap. 90). Liefert {start, end} des Fensters, in
// dem `now` liegt, oder null.
function currentWindow(values, now = new Date()) {
  const hours = Math.max(1, values.patchHours || 4);
  // Fensterbeginn heute und gestern prüfen (ein Fenster 22 Uhr + 4 h reicht in den nächsten Tag).
  const today = schedule.partsIn(now, TZ);
  for (let back = 0; back <= 1; back++) {
    const noon = new Date(Date.UTC(today.year, today.month - 1, today.day - back, 12));
    const start = schedule.zonedToUtc(noon.getUTCFullYear(), noon.getUTCMonth() + 1, noon.getUTCDate(), values.patchHour, 0, TZ);
    const end = new Date(start.getTime() + hours * 3600000);
    const day = schedule.partsIn(start, TZ).weekday;
    const dayOk = values.patchDay === "daily" || values.patchDay === day;
    if (dayOk && now >= start && now < end) return { start, end };
  }
  return null;
}

// Offene Befehle eines Typs je Agent (damit nicht zweimal gesucht oder installiert wird).
async function openCommandAgents(db, type) {
  const { rows } = await db.query(
    `SELECT DISTINCT agent_id FROM rmm_commands WHERE type = $1 AND status IN ('queued', 'delivered', 'running')`, [type]);
  return new Set(rows.map((r) => r.agent_id));
}

// --- Gesundheits-Tor (Tiefen-Audit A8, P1-3) ----------------------------------------------------
//
// Je Kunde und Update, das dort in den letzten GATE.windowHours installiert wurde oder scheiterte
// und irgendwo noch aussteht: auffällige Geräte zählen (patches.gateStats — offline nur bei
// Server-Rollen oder Geräten, die sich seit der Installation nie gemeldet haben). Über der Grenze
// ein Halt für DIESEN Kunden (rmm_patch_holds, source 'gate') und ein interner kritischer Alarm
// (kind 'patch-gate'); sind es GATE.globalCustomers Kunden oder mehr, zusätzlich ein Halt für alle.
// Wurde ein Tor-Halt von Hand aufgehoben, zählen nur Installationen danach — sonst hielte das Tor
// sofort wieder an.
//
// Fehlalarm-Schutz (Re-Audit R1, N5/N6):
// - Eingang (lib/intake-guard.js, Zustand aus rmm-monitor): solange der Prozess die Lage noch nicht
//   bewertet hat, bei gestörtem Agent-Eingang und in der Schonfrist danach urteilt das Tor gar
//   nicht — kein Halt, kein Alarm. „Offline" zählt je Gerät erst ab dem Zeitpunkt, ab dem wir
//   wieder zuhören; ein stiller Standort macht das Offline-Signal „unbekannt" — außer er verstummte
//   binnen 4 h nach der Installation (Patch-Verdacht → auffällig).
// - Wartung: im Fenster öffnet sich kein gewöhnlicher Alarm (rmm-monitor.js). Für ein Gerät, dessen
//   Beobachtungszeit ein Wartungsfenster berührt, entfällt nur das Alarm-Kriterium; gescheitert und
//   offline zählen weiter, gesund bleibt es im Nenner (patches.gateStats).
// intakeState null = kein Schutz (Tests, Aufrufer ohne Check-Lauf).
const GATE_ALERT_KIND = "patch-gate";

async function evaluateGates(db, { logAudit = null, now = new Date(), opts = patches.GATE, intakeState = null } = {}) {
  if (intakeState) {
    const hold = intakeGuard.judgeHold(intakeState, { now });
    if (hold) return { held: 0, skipped: hold };
  }
  const rows = (await db.query(
    `SELECT p.update_id, p.agent_id, p.status, p.kb, p.title,
            CASE WHEN p.status = 'failed' THEN p.last_attempt_at ELSE p.installed_at END AS at,
            GREATEST(a.last_seen_at, a.last_heartbeat_at) AS last_contact, a.customer_id, a.general_device_id, a.hostname,
            a.role, a.detected_role, a.os, a.device_type, gd.location_id
       FROM rmm_device_patches p
       JOIN rmm_agents a ON a.id = p.agent_id AND a.status = 'active'
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE ((p.status IN ('installed', 'reboot_required') AND p.installed_at > $1::timestamptz - ($2 || ' hours')::interval)
          OR (p.status = 'failed' AND p.last_attempt_at > $1::timestamptz - ($2 || ' hours')::interval))
        AND EXISTS (SELECT 1 FROM rmm_device_patches o WHERE o.update_id = p.update_id AND o.status IN ('detected', 'failed'))`,
    [now, String(opts.windowHours)])).rows;
  if (!rows.length) return { held: 0 };
  const deviceIds = [...new Set(rows.map((r) => r.general_device_id).filter(Boolean))];
  const alertTimes = new Map();
  if (deviceIds.length) {
    for (const a of (await db.query(
      `SELECT general_device_id, opened_at FROM rmm_alerts
        WHERE general_device_id = ANY($1::int[]) AND severity IN ('error', 'critical')
          AND opened_at > $2::timestamptz - ($3 || ' hours')::interval AND kind NOT IN ('patch-gate', 'incident', 'site')`,
      [deviceIds, now, String(opts.windowHours)])).rows) {
      if (!alertTimes.has(a.general_device_id)) alertTimes.set(a.general_device_id, []);
      alertTimes.get(a.general_device_id).push(a.opened_at);
    }
  }
  const windows = deviceIds.length
    ? await maintenance.windowsForDevices(db, deviceIds, { from: new Date(now.getTime() - opts.windowHours * 3600000), to: now })
    : new Map();
  // Nahtstellen R3, B6: für Geräte im Wartungsfenster tritt der Check-Zustand an die Stelle des
  // (stummen) Alarms — Checks der Schwere Fehler/kritisch über ihrer Schwelle, ohne lebenden Alarm
  // (der stammte von vor dem Fenster und zählt ohnehin über alert_times bzw. gar nicht).
  const checkSignal = new Map();
  const maintIds = deviceIds.filter((id) => (windows.get(id) || []).length);
  if (maintIds.length) {
    for (const s of (await db.query(
      `SELECT cs.general_device_id,
              count(*) FILTER (WHERE ck.severity IN ('error', 'critical') AND cs.consecutive_failures >= ck.failure_threshold
                AND NOT EXISTS (SELECT 1 FROM rmm_alerts al WHERE al.check_id = cs.check_id AND al.general_device_id = cs.general_device_id
                                  AND al.status IN ('open', 'acknowledged', 'suppressed')))::int AS failing,
              max(cs.last_evaluated_at) AS last_evaluated_at
         FROM rmm_check_state cs JOIN rmm_checks ck ON ck.id = cs.check_id AND ck.enabled
        WHERE cs.general_device_id = ANY($1::int[])
        GROUP BY cs.general_device_id`, [maintIds])).rows) {
      checkSignal.set(s.general_device_id, { failing: s.failing, lastEvaluatedAt: s.last_evaluated_at });
    }
  }
  const byKey = new Map();
  for (const r of rows) {
    const key = `${r.customer_id}|${r.update_id}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ ...r, always_on: commandGuard.isServerAgent(r), alert_times: alertTimes.get(r.general_device_id) || [],
      maintenance: windows.get(r.general_device_id) || [], check_signal: checkSignal.get(r.general_device_id) || null,
      offline_guard: intakeState ? intakeGuard.guardFor(intakeState, { customer_id: r.customer_id, location_id: r.location_id }, { now }) : null });
  }
  const updateIds = [...new Set(rows.map((r) => r.update_id))];
  const allHolds = (await db.query(
    `SELECT update_id, customer_id, source, lifted_at FROM rmm_patch_holds WHERE update_id = ANY($1::text[]) ORDER BY held_at DESC`, [updateIds])).rows;
  const live = (u, c) => allHolds.some((h) => !h.lifted_at && h.update_id === u && (c === undefined ? h.customer_id === null : h.customer_id === c));
  const tripped = new Map(); // update → [{ customerId, stats, list }]
  for (const [key, list] of byKey) {
    const [customerId, updateId] = [Number(key.split("|")[0]), key.split("|")[1]];
    if (live(updateId) || live(updateId, customerId)) continue;
    const lifted = allHolds.find((h) => h.source === "gate" && h.lifted_at && h.update_id === updateId && (h.customer_id === null || h.customer_id === customerId));
    const stats = patches.gateStats(list, now, { opts, since: lifted ? lifted.lifted_at : null });
    if (!patches.gateTripped(stats, opts)) continue;
    if (!tripped.has(updateId)) tripped.set(updateId, []);
    tripped.get(updateId).push({ customerId, stats, list });
  }
  let held = 0;
  for (const [updateId, hits] of tripped) {
    const label = hits[0].list[0].kb ? `KB${String(hits[0].list[0].kb).replace(/^KB/i, "")}` : hits[0].list[0].title;
    // Kunden, bei denen das Tor dieses Update schon anhält, zählen für „überall anhalten“ mit.
    const alreadyHeld = new Set(allHolds.filter((h) => !h.lifted_at && h.source === "gate" && h.update_id === updateId && h.customer_id !== null).map((h) => h.customer_id));
    for (const h of hits) alreadyHeld.add(h.customerId);
    const global = !live(updateId) && alreadyHeld.size >= opts.globalCustomers;
    for (const { customerId, stats, list } of hits) {
      const reason = `Gesundheits-Tor: ${patches.gateText(stats)}`;
      const ins = await db.query(
        `INSERT INTO rmm_patch_holds (update_id, customer_id, source, reason, stats, held_by)
         VALUES ($1, $2, 'gate', $3, $4, 'Gesundheits-Tor') ON CONFLICT DO NOTHING RETURNING id`,
        [updateId, customerId, reason.slice(0, 1000), JSON.stringify({ ...stats, devices: stats.devices.slice(0, 50) })]);
      if (!ins.rowCount) continue;
      held++;
      const bad = new Set(stats.devices.map((d) => d.agentId));
      const hosts = [...new Set(list.filter((r) => bad.has(r.agent_id)).map((r) => r.hostname))];
      await db.query(
        `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind)
         VALUES ($1, NULL, $2, NULL, $3, $4, 'critical', $5)`,
        [customerId, "Windows Update", `Update zurückgehalten: ${label}`.slice(0, 200),
         `${reason}. Auffällig: ${hosts.slice(0, 20).join(", ")}. Bei diesem Kunden${global ? " (und wegen mehrerer Kunden überall)" : ""} installiert es niemand mehr, bis jemand den Halt in Windows Update aufhebt. (Update ${updateId})`.slice(0, 2000),
         GATE_ALERT_KIND]);
      if (logAudit) {
        await logAudit(db, { customerId, entityType: "rmm_patch_holds", entityName: String(label).slice(0, 200), action: "patch-held",
          detail: `${reason} — für diesen Kunden angehalten`, actor: "system" }).catch(() => {});
      }
    }
    if (global) {
      const ins = await db.query(
        `INSERT INTO rmm_patch_holds (update_id, customer_id, source, reason, stats, held_by)
         VALUES ($1, NULL, 'gate', $2, $3, 'Gesundheits-Tor') ON CONFLICT DO NOTHING RETURNING id`,
        [updateId, `Gesundheits-Tor: bei ${alreadyHeld.size} Kunden auffällig — für alle Kunden angehalten`,
         JSON.stringify({ customers: hits.map((h) => ({ customerId: h.customerId, bad: h.stats.bad, considered: h.stats.considered })) })]);
      if (ins.rowCount) {
        held++;
        if (logAudit) {
          await logAudit(db, { entityType: "rmm_patch_holds", entityName: String(label).slice(0, 200), action: "patch-held",
            detail: `Gesundheits-Tor: bei ${alreadyHeld.size} Kunden auffällig — für alle Kunden angehalten`, actor: "system" }).catch(() => {});
        }
      }
    }
  }
  return { held };
}

// Geräte-Karte für die Beobachtungszeit (patches.ringInfoByCustomer): Ring, verstaubt, und ob das
// Gerät ein Update installieren KANN.
function ringAgents(agents, effOf, approvalsByUpdate, holds, now) {
  const staleBefore = now.getTime() - patches.GATE.staleDays * 86400000;
  const map = new Map();
  for (const agent of agents) {
    const v = effOf.get(agent.id);
    if (!v) continue;
    const contact = Math.max(new Date(agent.last_seen_at || 0).getTime(), new Date(agent.last_heartbeat_at || 0).getTime());
    const allowsInstall = policies.allows(v, "patchMode", "install");
    map.set(agent.id, {
      customer_id: agent.customer_id, ring: Math.max(0, Math.min(3, Number(v.patchRing) || 0)), stale: contact < staleBefore,
      canInstall: (row) => patches.canInstall(row, { values: v, approvals: approvalsByUpdate.get(row.update_id), holds, customerId: agent.customer_id, now, allowsInstall, maxAttempts: MAX_ATTEMPTS }),
    });
  }
  return map;
}

// Für die Anzeige am Gerät (patch-routes.js): Stand des Tors je Update dieses Geräts —
// Map updateId → { ok, reason, forced }.
async function ringStatus(db, agent, eff, updates, { now = new Date() } = {}) {
  const out = new Map();
  if (!updates.length) return out;
  const ids = updates.map((u) => u.update_id);
  const peers = (await db.query(`SELECT * FROM rmm_agents WHERE customer_id = $1 AND status = 'active'`, [agent.customer_id])).rows;
  const effOf = new Map();
  for (const p of peers) effOf.set(p.id, p.id === agent.id ? eff : (await policyStore.effectiveForAgent(db, p)).values);
  const approvals = (await db.query(`SELECT * FROM rmm_patch_approvals WHERE update_id = ANY($1::text[])`, [ids])).rows;
  const byUpdate = new Map();
  for (const a of approvals) { if (!byUpdate.has(a.update_id)) byUpdate.set(a.update_id, []); byUpdate.get(a.update_id).push(a); }
  const holds = (await db.query(`SELECT update_id, customer_id FROM rmm_patch_holds WHERE lifted_at IS NULL AND update_id = ANY($1::text[])`, [ids])).rows;
  const rows = (await db.query(
    `SELECT p.agent_id, p.update_id, p.status, p.attempts, p.installed_at, p.first_seen_at, p.severity, p.categories, p.update_type, p.title
       FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id WHERE a.customer_id = $1 AND p.update_id = ANY($2::text[])`,
    [agent.customer_id, ids])).rows;
  const info = patches.ringInfoByCustomer(rows, ringAgents(peers, effOf, byUpdate, holds, now));
  for (const u of updates) {
    const d = patches.decide(u, byUpdate.get(u.update_id), eff, agent.customer_id, now);
    out.set(u.update_id, patches.soakAllows(eff.patchRing, info.get(`${agent.customer_id}|${u.update_id}`), eff.patchGateHours, now,
      { readySince: patches.ringReadyAt(eff.patchRing, d.since) }));
  }
  return out;
}

// intakeState: Zustand des Fehlalarm-Schutzes (rmm-monitor.intakeState()); server.js reicht ihn durch.
async function tick(pool, { logAudit = null, now = new Date(), intakeState = null } = {}) {
  const client = await pool.connect();
  let scans = 0, installs = 0, released = 0, waiting = 0;
  try {
    const lock = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_PATCH]);
    if (!lock.rows[0].ok) return null;
    try {
      // N7: vor allem anderen — ein freigegebenes Update ist im selben Takt wieder Kandidat.
      released = (await releaseStuckInstalls(client).catch((err) => { console.error("Hängende Installationen:", err.message); return []; })).length;
      const minVersion = commandState.commandDef("PATCH_SCAN").minAgent;
      const agents = (await client.query(
        `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE a.status = 'active' AND a.service_mode`)).rows
        .filter((a) => commandState.compareVersions(a.agent_version || "0.0.0", minVersion) >= 0);
      const scanning = await openCommandAgents(client, "PATCH_SCAN");
      const installing = await openCommandAgents(client, "PATCH_INSTALL");
      const approvals = (await client.query(`SELECT * FROM rmm_patch_approvals`)).rows;
      const byUpdate = new Map();
      for (const a of approvals) {
        if (!byUpdate.has(a.update_id)) byUpdate.set(a.update_id, []);
        byUpdate.get(a.update_id).push(a);
      }
      // P1-3: erst das Tor (kann Updates anhalten), dann die lebenden Halte laden.
      await evaluateGates(client, { logAudit, now, intakeState }).catch((err) => console.error("Gesundheits-Tor:", err.message));
      const holds = (await client.query(`SELECT update_id, customer_id FROM rmm_patch_holds WHERE lifted_at IS NULL`)).rows;

      const effOf = new Map();
      for (const agent of agents) effOf.set(agent.id, (await policyStore.effectiveForAgent(client, agent)).values);

      // Wartung-Delta (G1): laufende und kommende Wartungsfenster mit „Patches bevorzugt" je Gerät, so weit voraus wie
      // die Ring-Frist reicht. Scheitert die Abfrage, gilt für diesen Takt das Richtlinienfenster wie bisher.
      const deviceIds = [...new Set(agents.map((a) => a.general_device_id).filter(Boolean))];
      const preferred = deviceIds.length
        ? await maintenance.preferredWindows(client, deviceIds, { from: now, to: new Date(now.getTime() + patches.PREFER_GRACE_DAYS * 86400000) })
          .catch((err) => { console.error("Bevorzugte Wartungsfenster:", err.message); return new Map(); })
        : new Map();

      const candidates = [];
      for (const agent of agents) {
        const v = effOf.get(agent.id);
        if (!policies.allows(v, "patchMode")) continue;

        // 1. Täglich suchen — gestreut: nicht alle 3000 Geräte in derselben Minute.
        const scanDue = !agent.last_patch_scan_at || now - new Date(agent.last_patch_scan_at) > SCAN_EVERY_HOURS * 3600000;
        if (scanDue && !scanning.has(agent.id) && scans < 200) {
          const out = await commandQueue.enqueue(client, {
            agent, type: "PATCH_SCAN", params: {}, createdBy: "Patchverwaltung", source: "patch",
          });
          if (!out.error) scans++;
          else await client.query(`UPDATE rmm_agents SET last_patch_scan_at = now() WHERE id = $1`, [agent.id]); // nicht jede Runde neu versuchen
        }

        // 2. Im Wartungsfenster installieren (nur approve/auto) — im bevorzugten Fenster, wenn eines läuft, sonst im
        //    Fenster der Richtlinie (chooseInstallWindow: ein laufendes bevorzugtes Fenster geht vor).
        if (!policies.allows(v, "patchMode", "install") || installing.has(agent.id)) continue;
        const prefs = (agent.general_device_id && preferred.get(agent.general_device_id)) || [];
        const policyWin = currentWindow(v, now);
        const choice = patches.chooseInstallWindow({ preferred: prefs, policyWindow: policyWin, now });
        const win = choice.window;
        if (!win) continue;
        if (agent.last_patch_install_at && new Date(agent.last_patch_install_at) >= win.start) continue;
        const open = (await client.query(
          `SELECT * FROM rmm_device_patches WHERE agent_id = $1 AND (status = 'detected' OR (status = 'failed' AND attempts < $2))`,
          [agent.id, MAX_ATTEMPTS])).rows;
        const since = new Map();
        const ids = open.filter((p) => {
          const d = patches.decide(p, byUpdate.get(p.update_id), v, agent.customer_id, now);
          since.set(p.update_id, d.since);
          return d.decision === "approved" && patches.ringAllows(v.patchRing, d.since, now) && !patches.heldFor(holds, p.update_id, agent.customer_id);
        }).map((p) => p.update_id);
        // Liegt ein bevorzugtes Fenster vor uns und beginnt innerhalb der Ring-Frist der fälligen Updates, wartet der
        // Lauf darauf (Installation und Neustart gehören ins Fenster). Sonst wie bisher.
        if (choice.mode === "policy" && prefs.length && ids.length) {
          const later = patches.chooseInstallWindow({ preferred: prefs, policyWindow: policyWin, readySince: patches.earliestReady(ids, since, v.patchRing), now });
          if (later.mode === "wait") { waiting++; continue; }
        }
        if (ids.length) candidates.push({ agent, v, win, ids, since, viaWindow: choice.mode === "preferred" });
      }

      // Beobachtungszeit je Kunde und Ring (P1-3): eine Abfrage für alle Kandidaten-Updates. Wer
      // ein Update nicht installieren KANN, blockiert die höheren Ringe nicht.
      const candidateIds = [...new Set(candidates.flatMap((c) => c.ids))];
      const ringInfo = candidateIds.length ? patches.ringInfoByCustomer((await client.query(
        `SELECT agent_id, update_id, status, attempts, installed_at, first_seen_at, severity, categories, update_type, title
           FROM rmm_device_patches WHERE update_id = ANY($1::text[])`, [candidateIds])).rows, ringAgents(agents, effOf, byUpdate, holds, now)) : new Map();
      for (const { agent, v, win, ids: all, since, viaWindow } of candidates) {
        const forced = [];
        const ids = all.filter((id) => {
          const g = patches.soakAllows(v.patchRing, ringInfo.get(`${agent.customer_id}|${id}`), v.patchGateHours, now, { readySince: patches.ringReadyAt(v.patchRing, since.get(id)) });
          if (g.forced) forced.push(g.reason);
          return g.ok;
        }).slice(0, 100);
        if (ids.length === 0) continue;
        const out = await commandQueue.enqueue(client, {
          agent, type: "PATCH_INSTALL",
          params: { updateIds: ids, reboot: v.rebootPolicy, deadlineHours: v.rebootDeadlineHours },
          createdBy: "Patchverwaltung (Wartungsfenster)", source: "patch", expiresAt: win.end, logAudit,
          auditDetail: `PATCH_INSTALL: ${ids.length} Updates im ${viaWindow ? "bevorzugten " : ""}Wartungsfenster${forced.length ? ` (Gesundheits-Tor: ${forced[0]})` : ""}`,
        });
        if (out.error) continue;
        installs++;
        await client.query(`UPDATE rmm_agents SET last_patch_install_at = now() WHERE id = $1`, [agent.id]);
        await client.query(
          `UPDATE rmm_device_patches SET status = 'installing', attempts = attempts + 1 WHERE agent_id = $1 AND update_id = ANY($2::text[])`,
          [agent.id, ids]);
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_PATCH]);
    }
    return { scans, installs, released, waiting };
  } finally {
    client.release();
  }
}

module.exports = { ingestScan, ingestInstall, tick, currentWindow, evaluateGates, ringStatus, releaseStuckInstalls, GATE_ALERT_KIND, STUCK_REASON };
