// Hintergrundjobs des RMM-Teils (Masterplan Kap. 66–69, 131): Checks auswerten, Alerts öffnen und
// auflösen, Rohwerte verdichten und aufräumen. Läuft im doku-Prozess per Intervall; ein Advisory-
// Lock sorgt dafür, dass bei mehreren Instanzen nur eine arbeitet.
//
// Kein N+1 (Kap. 161): ein Schnappschuss aller Geräte mit Agent in EINER Abfrage, dann alles im
// Speicher. Bei 3000 Geräten sind das 3000 Zeilen pro Minute — trivial für Postgres, und der
// LATERAL-Join nutzt den Index (general_device_id, collected_at DESC) je Gerät.
const checks = require("./checks");
const deviceGroups = require("./device-groups");
const retention = require("./retention");
const commandState = require("./command-state");
const featureFlags = require("./feature-flags");
// Spät geladen (in den Funktionen): command-queue zieht policy-store und crypto-fields nach, und
// dieses Modul wird von Tests ohne Schlüssel geladen.
let commandQueue = null;
const queue = () => (commandQueue ||= require("./command-queue"));

const LOCK_CHECKS = 7741;
const LOCK_RETENTION = 7742;

// --- Abgelaufene Befehle (Sicherheitsbericht 1.11/1.13, AP-4) ---------------------------------
//
// agent-api.js räumt beim Poll auf — aber genau der Fall, um den es geht, hat keinen Poll mehr:
// ein Agent, der mitten in einem Befehl gestorben ist, fragt nie wieder. Sein Befehl bliebe für
// immer 'running' und zählte für immer gegen die 20er-Reboot-Bremse seines Kunden.
//
// Deshalb derselbe Lauf hier, ohne den toten Agenten. Läuft im Check-Takt (eine Minute) unter
// demselben Advisory-Lock wie die Checks; eine Anweisung, die in der Regel null Zeilen trifft.
async function expireStaleCommands(db) {
  const { rowCount } = await db.query(
    `UPDATE rmm_commands SET status = 'expired', finished_at = now()
      WHERE ( (status IN ('queued', 'delivered') AND expires_at < now())
           OR (status = 'running' AND GREATEST(expires_at, CASE WHEN run_limit_seconds > 0
                                    THEN COALESCE(delivered_at, created_at) + (run_limit_seconds || ' seconds')::interval
                                    ELSE expires_at END)
                                  + ($1 || ' minutes')::interval < now()) )`,
    [String(commandState.RUNNING_GRACE_MINUTES)]
  );
  return rowCount;
}

// Geräte mit Agent, jeweils mit dem neuesten Messwert. customerId null = alle Kunden.
async function loadSnapshots(pool, customerId) {
  const { rows } = await pool.query(
    `SELECT gd.id, gd.customer_id, gd.location_id, gd.name, gd.os, gd.geraetetyp, gd.standort, gd.ip_adresse,
            c.name AS customer_name,
            a.id AS agent_id, a.status AS agent_status, a.service_mode, a.last_heartbeat_at, a.last_seen_at, a.agent_version,
            m.cpu_percent, m.mem_percent, m.disks, m.pending_reboot, m.defender_ok, m.firewall_ok, m.uptime_seconds, m.collected_at, m.watch, m.disk_health, m.vms
       FROM rmm_agents a
       JOIN general_devices gd ON gd.id = a.general_device_id
       -- 2026-09-21: ein soft-gelöschter Kunde (customers.deleted_at) darf hier nicht mehr
       -- auftauchen — loadSnapshots() ist die EINE Quelle für Geräteliste, Gruppen-Mitgliedschaft
       -- (rmm-routes.js' /groups/:id/devices, /groups/preview) UND die Check-Auswertung
       -- (runChecks() unten: ein Gerät, das hier fehlt, bekommt keine neuen Alerts mehr).
       JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
       LEFT JOIN LATERAL (
         SELECT * FROM rmm_device_metrics WHERE general_device_id = gd.id ORDER BY collected_at DESC LIMIT 1
       ) m ON true
      WHERE a.status <> 'revoked' ${customerId ? "AND gd.customer_id = $1" : ""}
      ORDER BY gd.customer_id, lower(gd.name)`,
    customerId ? [customerId] : []
  );
  return rows.map((r) => ({
    id: r.id, customer_id: r.customer_id, customer_name: r.customer_name, location_id: r.location_id,
    name: r.name, os: r.os, geraetetyp: r.geraetetyp, standort: r.standort, ip_adresse: r.ip_adresse,
    agent: { id: r.agent_id, status: r.agent_status, service_mode: r.service_mode, last_heartbeat_at: r.last_heartbeat_at,
             last_seen_at: r.last_seen_at, agent_version: r.agent_version },
    metrics: r.collected_at
      ? { cpu_percent: r.cpu_percent, mem_percent: r.mem_percent, disks: r.disks, pending_reboot: r.pending_reboot,
          defender_ok: r.defender_ok, firewall_ok: r.firewall_ok, uptime_seconds: r.uptime_seconds, collected_at: r.collected_at,
          watch: r.watch || null, disk_health: r.disk_health || null, vms: r.vms || null }
      : null,
  }));
}

async function withLock(pool, key, fn) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [key]);
    if (!rows[0].ok) return null;
    try {
      return await fn(client);
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [key]);
    }
  } finally {
    client.release();
  }
}

// Ein Durchlauf: alle aktiven Checks gegen alle Geräte. Rückgabe: Zähler fürs Log.
async function runChecks(pool, { logAudit } = {}) {
  return withLock(pool, LOCK_CHECKS, async (client) => {
    const started = Date.now();
    const now = new Date();
    const [snapshots, checkRows, stateRows] = await Promise.all([
      loadSnapshots(pool, null),
      client.query(`SELECT * FROM rmm_checks WHERE enabled`),
      client.query(`SELECT * FROM rmm_check_state`),
    ]);
    const state = new Map(stateRows.rows.map((s) => [`${s.check_id}:${s.general_device_id}`, s]));
    let opened = 0, resolved = 0, evaluated = 0;

    // Skript-Checks (Kap. 66): die Ergebnisse der letzten Prüfläufe in EINER Abfrage.
    const lastIds = stateRows.rows.map((s) => s.last_command_id).filter(Boolean);
    const scriptRuns = new Map(lastIds.length
      ? (await client.query(`SELECT id, status, exit_code, output, finished_at FROM rmm_commands WHERE id = ANY($1::uuid[])`, [lastIds])).rows.map((r) => [r.id, r])
      : []);
    // Offene Alerts mit Behebung — für die Eskalation, wenn die Behebung nichts gebracht hat (Kap. 71).
    const remediated = new Map((await client.query(
      `SELECT al.id, al.check_id, al.general_device_id, al.escalated_at, c.status AS command_status, c.finished_at AS command_finished_at
         FROM rmm_alerts al LEFT JOIN rmm_commands c ON c.id = al.remediation_command_id
        WHERE al.status IN ('open', 'acknowledged') AND al.remediation_command_id IS NOT NULL`)).rows
      .map((a) => [`${a.check_id}:${a.general_device_id}`, a]));
    // Was nach dem COMMIT passieren soll: Befehle einreihen (Prüfskripte, Behebungen). Erst nach
    // dem COMMIT, damit der geweckte Long-Poll des Agenten die Zeile auch sieht.
    const actions = [];

    // AP-4: vor der Auswertung und AUSSERHALB der Transaktion unten — ein Fehler beim Aufräumen
    // darf den Check-Lauf nicht mitnehmen (dieselbe Lehre wie bei runRetention, Befund 8).
    // Bewusst hier und nicht in einem eigenen Intervall: server.js ruft runChecks() bereits jede
    // Minute auf, und eine zweite Schleife für eine Anweisung wäre eine Schleife zu viel.
    let expired = 0;
    try {
      expired = await expireStaleCommands(client);
    } catch (err) {
      console.error("Abgelaufene Befehle aufräumen fehlgeschlagen:", err.message);
    }

    await client.query("BEGIN");
    try {
      for (const check of checkRows.rows) {
        if (checks.SNMP_TYPES.includes(check.type)) continue;   // eigene Schleife unten
        for (const dev of snapshots) {
          if (check.customer_id !== null && check.customer_id !== dev.customer_id) continue;
          const st = state.get(`${check.id}:${dev.id}`);
          let scriptResult = null;
          if (check.type === "script_check") {
            const last = st?.last_command_id ? scriptRuns.get(st.last_command_id) : null;
            // "warning" ist ein finaler Zustand wie success/failed (Skriptbibliothekskonvention,
            // docs/module/doku.md) — ohne sie hier stünde ein dauerhaft warnendes Skript nie wieder
            // als "fertig" da, und der nächste Prüflauf würde nicht mehr eingereiht.
            const lastDone = last && ["success", "failed", "warning", "expired", "cancelled"].includes(last.status);
            // Nächster Prüflauf fällig und keiner mehr unterwegs → einreihen (nach dem COMMIT).
            if ((!st?.next_due_at || new Date(st.next_due_at) <= now) && (!last || lastDone)) {
              actions.push({ kind: "script-check", check, dev });
            }
            // Urteilen nur über ein NEUES Ergebnis — sonst zählte derselbe Fehlschlag jede Minute
            // erneut gegen die Fehlerschwelle. Abgelaufene/abgebrochene Läufe sind kein Urteil
            // über das Gerät (es war aus), nur über den Lauf. "warning" gehört mit ins Urteil,
            // sonst bliebe ein alter Fehler-Alarm für ein jetzt nur noch warnendes Skript offen
            // stehen — checks.js entscheidet dann, dass eine Warnung keinen Fehler-Alarm ist.
            if (!last || !lastDone || !["success", "failed", "warning"].includes(last.status)) continue;
            if (st?.last_evaluated_at && last.finished_at && new Date(last.finished_at) <= new Date(st.last_evaluated_at)) continue;
            scriptResult = last;
          }
          evaluated++;
          const { failed, value } = checks.evaluateCheck(check, { metrics: dev.metrics, agent: dev.agent, now, scriptResult });
          const prev = st?.consecutive_failures || 0;
          const next = checks.nextState(prev, failed, check.failure_threshold);
          await client.query(
            `INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_value, last_evaluated_at)
             VALUES ($1, $2, $3, $4, now())
             ON CONFLICT (check_id, general_device_id) DO UPDATE
               SET consecutive_failures = EXCLUDED.consecutive_failures, last_value = EXCLUDED.last_value, last_evaluated_at = now()`,
            [check.id, dev.id, next.failures, value]
          );
          if (next.openAlert) {
            // Ein unterdrückter Alert, dessen Frist abgelaufen ist, wird wieder geöffnet statt verdoppelt.
            const reopened = await client.query(
              `UPDATE rmm_alerts SET status = 'open', suppressed_until = NULL, opened_at = now(), detail = $3
                WHERE check_id = $1 AND general_device_id = $2 AND status = 'suppressed' AND (suppressed_until IS NULL OR suppressed_until < now())
                RETURNING id`,
              [check.id, dev.id, `Wert: ${value}`]
            );
            const ins = reopened.rowCount > 0 ? reopened : await client.query(
              `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (check_id, general_device_id) WHERE status IN ('open', 'acknowledged', 'suppressed') DO NOTHING
               RETURNING id`,
              [dev.customer_id, dev.id, dev.name, check.id, check.name, `Wert: ${value}`, check.severity]
            );
            if (ins.rowCount > 0) {
              opened++;
              if (logAudit) await logAudit(client, { customerId: dev.customer_id, entityType: "rmm_alerts", entityName: dev.name,
                action: "alert-opened", deviceId: dev.id, agentId: dev.agent.id, detail: `${check.name} (${check.severity}): ${value}`, actor: "system" });
              // Kap. 71: Check → Behebung. Ob sie läuft, entscheiden Feature Flag und Richtlinie
              // des Geräts (nach dem COMMIT, in runActions).
              if (check.remediation) actions.push({ kind: "remediation", check, dev, alertId: ins.rows[0].id });
            }
          } else if (failed && prev >= check.failure_threshold) {
            // Alert steht schon. Hat die Behebung ihr Ergebnis und der Check scheitert zwei Runden
            // später immer noch, wird eskaliert (Kap. 71: "fehlgeschlagen → escalation") — einmal.
            const rem = remediated.get(`${check.id}:${dev.id}`);
            // Nur auf FRISCHE Daten hin (Review 2026-09-23, Befund 7): Checks laufen jede Minute,
            // Messwerte kommen alle fünf. Ohne diese Bedingung wurde ein Dienst, den die Behebung
            // längst gestartet hatte, auf Grund des alten "Stopped" als kritisch eskaliert.
            const fresh = check.type === "script_check" ||
              (dev.metrics && dev.metrics.collected_at && rem && rem.command_finished_at &&
               new Date(dev.metrics.collected_at) > new Date(rem.command_finished_at));
            if (rem && fresh && !rem.escalated_at && ["success", "failed", "warning", "expired"].includes(rem.command_status) && next.failures >= check.failure_threshold + 2) {
              await client.query(
                `UPDATE rmm_alerts SET severity = 'critical', escalated_at = now(),
                        detail = detail || ' — automatische Behebung ohne Erfolg (' || $2 || ')' WHERE id = $1`,
                [rem.id, rem.command_status]);
              if (logAudit) await logAudit(client, { customerId: dev.customer_id, entityType: "rmm_alerts", entityName: dev.name,
                action: "alert-escalated", deviceId: dev.id, agentId: dev.agent.id, detail: `${check.name}: Behebung ${rem.command_status}, Problem besteht weiter → kritisch`, actor: "system" });
            }
          } else if (next.resolveAlert) {
            const upd = await client.query(
              `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto'
                WHERE check_id = $1 AND general_device_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
              [check.id, dev.id]
            );
            if (upd.rowCount > 0) {
              resolved++;
              if (logAudit) await logAudit(client, { customerId: dev.customer_id, entityType: "rmm_alerts", entityName: dev.name,
                action: "alert-resolved", deviceId: dev.id, agentId: dev.agent.id, detail: `${check.name}: wieder in Ordnung (${value})`, actor: "system" });
            }
          }
        }
      }
      // SNMP-Checks (Agent 2.6): je eingerichtetem SNMP-Ziel statt je Agenten-Gerät. Zustand und
      // Alarm hängen am dokumentierten Gerät des Ziels — dieselbe Tabelle, dieselbe Schwellenlogik.
      const snmpChecks = checkRows.rows.filter((c) => checks.SNMP_TYPES.includes(c.type));
      if (snmpChecks.length) {
        const targets = (await client.query(
          `SELECT t.id, t.customer_id, t.general_device_id, t.profile, gd.name AS device_name, s.ok, s.error, s.collected_at, s.data
             FROM rmm_snmp_targets t JOIN general_devices gd ON gd.id = t.general_device_id
             JOIN customers c ON c.id = t.customer_id AND c.deleted_at IS NULL
             LEFT JOIN rmm_snmp_status s ON s.target_id = t.id WHERE t.enabled`)).rows;
        for (const check of snmpChecks) {
          for (const t of targets) {
            if (check.customer_id !== null && check.customer_id !== t.customer_id) continue;
            evaluated++;
            const { failed, value } = checks.evaluateSnmp(check, t.collected_at ? { ok: t.ok, error: t.error, collected_at: t.collected_at, data: t.data } : null, now);
            const st = state.get(`${check.id}:${t.general_device_id}`);
            const prev = st?.consecutive_failures || 0;
            const next = checks.nextState(prev, failed, check.failure_threshold);
            await client.query(
              `INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_value, last_evaluated_at)
               VALUES ($1, $2, $3, $4, now())
               ON CONFLICT (check_id, general_device_id) DO UPDATE
                 SET consecutive_failures = EXCLUDED.consecutive_failures, last_value = EXCLUDED.last_value, last_evaluated_at = now()`,
              [check.id, t.general_device_id, next.failures, value]);
            if (next.openAlert) {
              const ins = await client.query(
                `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 ON CONFLICT (check_id, general_device_id) WHERE status IN ('open', 'acknowledged', 'suppressed') DO NOTHING RETURNING id`,
                [t.customer_id, t.general_device_id, t.device_name, check.id, check.name, `Wert: ${value}`, check.severity]);
              if (ins.rowCount > 0) {
                opened++;
                if (logAudit) await logAudit(client, { customerId: t.customer_id, entityType: "rmm_alerts", entityName: t.device_name,
                  action: "alert-opened", deviceId: t.general_device_id, detail: `${check.name} (${check.severity}): ${value}`, actor: "system" });
              }
            } else if (next.resolveAlert) {
              const upd = await client.query(
                `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto'
                  WHERE check_id = $1 AND general_device_id = $2 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
                [check.id, t.general_device_id]);
              if (upd.rowCount > 0) resolved++;
            }
          }
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    }
    const enqueued = await runActions(client, actions, { logAudit, now });
    return { evaluated, opened, resolved, expired, enqueued, ms: Date.now() - started, devices: snapshots.length, checks: checkRows.rows.length };
  });
}

// Befehle, die der Check-Lauf auslöst: Prüfskripte und Behebungen. Jeder einzeln gekapselt — ein
// Gerät, dessen Richtlinie Skripte verbietet, darf die übrigen nicht aufhalten.
async function runActions(db, actions, { logAudit, now }) {
  let n = 0;
  const agents = new Map();
  const agentOf = async (id) => {
    if (!agents.has(id)) agents.set(id, (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] || null);
    return agents.get(id);
  };
  for (const a of actions) {
    try {
      const agent = await agentOf(a.dev.agent.id);
      if (!agent) continue;
      if (a.kind === "script-check") {
        const v = (await db.query(`SELECT id, sha256 FROM rmm_script_versions WHERE id = $1`, [Number(a.check.params.versionId)])).rows[0];
        const interval = Math.max(5, Number(a.check.params.intervalMinutes) || 15);
        // Auch ohne Erfolg den nächsten Termin setzen: ein Gerät, auf dem Skripte verboten sind,
        // soll nicht jede Minute neu versucht werden.
        let commandId = null;
        if (v) {
          const out = await queue().enqueue(db, {
            agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, scriptVersionId: v.id,
            createdBy: `Check: ${a.check.name}`, source: "check",
            expiresAt: new Date(now.getTime() + interval * 60000),
          });
          if (!out.error) { commandId = out.id; n++; }
        }
        await db.query(
          `INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_value, last_evaluated_at, last_command_id, next_due_at)
           VALUES ($1, $2, 0, '', now(), $3, now() + ($4 || ' minutes')::interval)
           ON CONFLICT (check_id, general_device_id) DO UPDATE
             SET last_command_id = COALESCE(EXCLUDED.last_command_id, rmm_check_state.last_command_id), next_due_at = EXCLUDED.next_due_at`,
          [a.check.id, a.dev.id, commandId, String(interval)]);
      } else if (a.kind === "remediation") {
        const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
        if (!(await featureFlags.isEnabled(db, "auto_remediation", ctx))) continue;
        const step = a.check.remediation;
        const out = await queue().enqueue(db, {
          agent, type: step.type, params: step.params || {},
          scriptVersionId: step.type === "RUN_SCRIPT" ? step.params.versionId : null,
          createdBy: `Automatik: ${a.check.name}`, source: "automation", logAudit,
          auditDetail: `${step.type} als Behebung für „${a.check.name}"`,
        });
        await db.query(
          `UPDATE rmm_alerts SET remediation_command_id = $2, detail = detail || $3 WHERE id = $1`,
          [a.alertId, out.id || null, out.error ? ` — Behebung nicht möglich: ${out.error}` : ` — Behebung angestoßen: ${commandState.commandDef(step.type)?.label || step.type}`]);
        if (!out.error) n++;
      }
    } catch (err) {
      console.error(`Check-Aktion ${a.kind} (${a.check.name}) fehlgeschlagen:`, err.message);
    }
  }
  return n;
}

// Befund 8, dritte Schicht: jede Anweisung einzeln gekapselt.
//
// Vorher riss die erste scheiternde Anweisung den ganzen Job mit — und die erste ist die
// Verdichtung, die als einzige über agentengelieferte Werte rechnet. Ein Agent konnte damit
// alle sechs Löschanweisungen UND das endgültige Löschen gekündigter Kunden dauerhaft
// verhindern. Aufräumen ist eine Folge unabhängiger Schritte; ein kaputter Schritt darf die
// übrigen nicht mitnehmen. Der Fehler wird gemeldet, nicht verschluckt: er steht im Log und
// in der Ergebniszeile.
async function runRetention(pool) {
  return withLock(pool, LOCK_RETENTION, async (client) => {
    const out = [];
    for (const st of retention.statements()) {
      try {
        const { rowCount } = await client.query(st.sql);
        out.push(`${st.table} ${rowCount}`);
      } catch (err) {
        // Eine abgebrochene Anweisung lässt die Verbindung in einem Fehlerzustand zurück;
        // ohne ROLLBACK würde jede weitere Anweisung darauf nur noch "current transaction
        // is aborted" liefern.
        await client.query("ROLLBACK").catch(() => {});
        console.error(`Aufräumen: ${st.table} fehlgeschlagen:`, err.message);
        out.push(`${st.table} FEHLER`);
      }
    }
    return out;
  });
}

// Gruppen: Geräte eines Kunden (oder aller), die auf die Regeln passen. 60 s Cache je Schlüssel,
// weil das Dashboard je Kachel fragt.
const groupCache = new Map();
async function groupMembers(pool, group, customerId) {
  const key = `${group.id}:${customerId || "all"}`;
  const hit = groupCache.get(key);
  if (hit && hit.at > Date.now() - 60000) return hit.items;
  const snapshots = await loadSnapshots(pool, customerId || group.customer_id || null);
  const now = Date.now();
  const items = snapshots.filter((d) => deviceGroups.matchesGroup(group.rules, d, now));
  groupCache.set(key, { at: Date.now(), items });
  return items;
}
function invalidateGroupCache() { groupCache.clear(); }

module.exports = { loadSnapshots, runChecks, runRetention, groupMembers, invalidateGroupCache, expireStaleCommands };
