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
           OR (status = 'running' AND expires_at + ($1 || ' minutes')::interval < now()) )`,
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
            m.cpu_percent, m.mem_percent, m.disks, m.pending_reboot, m.defender_ok, m.firewall_ok, m.uptime_seconds, m.collected_at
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
          defender_ok: r.defender_ok, firewall_ok: r.firewall_ok, uptime_seconds: r.uptime_seconds, collected_at: r.collected_at }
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
        for (const dev of snapshots) {
          if (check.customer_id !== null && check.customer_id !== dev.customer_id) continue;
          evaluated++;
          const { failed, value } = checks.evaluateCheck(check, { metrics: dev.metrics, agent: dev.agent, now });
          const prev = state.get(`${check.id}:${dev.id}`)?.consecutive_failures || 0;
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
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    }
    return { evaluated, opened, resolved, expired, ms: Date.now() - started, devices: snapshots.length, checks: checkRows.rows.length };
  });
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
