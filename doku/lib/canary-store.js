// Köderdateien (Paket H4 „Grundschutz-2“, Agent 2.8) — der Datenbankteil. Reiner Teil: lib/canary.js.
//
// Eingang (agent-extras.js, POST /api/agent/v1/help mit kind "canary"): jede Meldung wird ein Treffer
// (rmm_canary_hits, Migration 076) — auch von einem Agenten in Quarantäne, einem, der auf Freigabe
// wartet, und einem ohne zugeordnetes Doku-Gerät. Dazu, in DERSELBEN Transaktion:
//   - Vorfall: der offene des Geräts (bzw. des Agenten ohne Gerät) oder ein neuer (Ransomware-Verdacht,
//     Automatik angehalten) — lib/incidents.js openForAgent. So hat jeder Köder-Alarm einen Vorfall,
//     über den er sich schließt (Sonderalarm kind 'incident', lib/alert-kinds.js).
//   - Alarm: rmm_alerts.kind 'incident', kritisch — meldet auch im Wartungsfenster (lib/alert-notifier.js
//     ALWAYS_NOTIFY_KINDS). Höchstens ein offener je Agent; weitere Meldungen führen ihn nach (Treffer,
//     Stand der Isolierung). Tickets: Regel „Kundenvorgabe“ (Automatische Vorgänge), eine Kette je Agent
//     (ticket_external_id canary:agent:<id>).
//   - Isolierung: meldet der Agent „isoliert durch Köder“, übernimmt der Vorfall den Stand
//     (incidents.applyAgentIsolation); aufgehoben wird über den Vorfall wie immer.
//   - Ereignis rmm.canary_triggered: bei der ersten Meldung einer Auslösung und beim Wechsel auf
//     isoliert/gescheitert, nie für Demo-Kunden.
// Scheitert die Transaktion, ist nichts geschrieben: der Agent bekommt 503 und sendet in einer Minute
// erneut (lieber ein Treffer doppelt als einer verloren).
"use strict";

const canary = require("./canary");
const incidents = require("./incidents");

// pg_advisory_xact_lock(LOCK, agentId): Meldungen DESSELBEN Agenten nacheinander — ein Vorfall, ein Alarm.
const LOCK = 74265076;
const HISTORY_DAYS = 30;

function publicBase(env = process.env) {
  const domain = env.DOMAIN || "localhost";
  return String(env.PUBLIC_BASE_URL || `https://doku.${domain}`).replace(/\/+$/, "");
}

// active | quarantined | pending (wartet auf Freigabe)
function agentStateOf(agent) {
  if (agent && agent.status === "quarantined") return agent.approval_pending_at ? "pending" : "quarantined";
  return "active";
}

const ticketExternalId = (agentId) => `canary:agent:${agentId}`;

// Eine Meldung annehmen. Liefert { hitId, alertId, alertCreated, incidentId, incidentCreated, isolation,
// customerId, deviceId, deviceName, headline } für afterIngest.
async function ingest(pool, agent, body, { now = new Date(), emit = true } = {}) {
  const hit = canary.normalizeReport(body, { now: now.getTime() });
  const agentState = agentStateOf(agent);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [LOCK, agent.id]);
    const device = agent.general_device_id
      ? (await client.query(`SELECT id, name FROM general_devices WHERE id = $1`, [agent.general_device_id])).rows[0] || null
      : null;
    const deviceId = device ? device.id : null;
    const deviceName = String((device && device.name) || agent.hostname || `Agent ${agent.id}`).slice(0, 200);

    // 1. Der Treffer selbst — zuerst, er ist der Beweis.
    const hitRow = (await client.query(
      `INSERT INTO rmm_canary_hits (customer_id, agent_id, general_device_id, device_name, event, path, new_path, at, process, pid,
                                    logged_on_user, hits, action, isolation, isolate_in_seconds, detail, text, agent_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING id`,
      [agent.customer_id, agent.id, deviceId, deviceName, hit.event, hit.path, hit.newPath, hit.at, hit.process, hit.pid,
        hit.user, hit.hits, hit.action, hit.isolation, hit.isolateInSeconds, hit.detail, hit.text, agentState])).rows[0];

    // 2. Vorfall: offener des Geräts/Agenten oder neu.
    const headline = canary.hitHeadline(hit);
    const summary = `${headline}${hit.path ? ` (${hit.path})` : ""} — Prozess ${hit.process || "unbekannt"}, Benutzer ${hit.user || "niemand angemeldet"}. Gemeldet vom Agenten (Köderdatei).`;
    const opened = await incidents.openForAgent(client, { customerId: agent.customer_id, deviceId, agentId: agent.id, deviceName, summary });
    const inc = opened.incident;

    // 3. Stand der Isolierung laut Agent übernehmen.
    const isolation = await incidents.applyAgentIsolation(client, inc, hit.isolation, hit.detail || hit.text);

    // 4. Alarm: offener Köder-Alarm dieses Agenten (über seine Treffer verbunden) → nachführen, sonst neu.
    const open = (await client.query(
      `SELECT al.id FROM rmm_alerts al
        WHERE al.status IN ('open', 'acknowledged', 'suppressed')
          AND al.id IN (SELECT h.alert_id FROM rmm_canary_hits h WHERE h.agent_id = $1 AND h.alert_id IS NOT NULL)
        ORDER BY al.id DESC LIMIT 1`, [agent.id])).rows[0] || null;
    const before = open
      ? (await client.query(`SELECT COALESCE(sum(hits), 0)::int AS n FROM rmm_canary_hits WHERE alert_id = $1`, [open.id])).rows[0].n
      : 0;
    const totalHits = before + hit.hits;
    const shown = inc.isolation === "isolated" ? "isolated" : inc.isolation === "failed" ? "failed" : hit.isolation;
    const title = canary.alertTitle(shown);
    const detail = canary.alertDetail(hit, {
      deviceName, totalHits, agentState, linked: deviceId !== null, incidentUrl: `${publicBase()}/#/rmm/vorfaelle/${inc.id}`,
    });
    let alertId;
    let alertCreated = false;
    if (open) {
      alertId = open.id;
      await client.query(`UPDATE rmm_alerts SET title = $2, detail = $3 WHERE id = $1`, [alertId, title, detail]);
    } else {
      alertId = (await client.query(
        `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind, ticket_external_id)
         VALUES ($1, $2, $3, NULL, $4, $5, 'critical', 'incident', $6) RETURNING id`,
        [agent.customer_id, deviceId, deviceName, title, detail, ticketExternalId(agent.id)])).rows[0].id;
      alertCreated = true;
    }
    // Ein neuer Vorfall schließt sich über diesen Alarm (und umgekehrt); ein schon offener behält seinen.
    await client.query(`UPDATE rmm_incidents SET alert_id = $2 WHERE id = $1 AND alert_id IS NULL`, [inc.id, alertId]);
    await client.query(`UPDATE rmm_canary_hits SET alert_id = $2, incident_id = $3 WHERE id = $1`, [hitRow.id, alertId, inc.id]);

    // 5. Ereignis: erste Meldung einer Auslösung und Wechsel auf isoliert/gescheitert. Nie für Demo-Kunden.
    if (emit && (alertCreated || isolation === "isolated" || isolation === "failed")) {
      const demo = await require("./demo-customers").among(client, [agent.customer_id]);
      if (!demo.has(Number(agent.customer_id))) {
        await require("./doku-events").canaryTriggered(client, {
          customerId: agent.customer_id, deviceId, agentId: agent.id, name: deviceName, file: canary.fileName(hit.path),
          event: hit.event, hits: totalHits, isolation: shown, process: hit.process,
        }, { client });
      }
    }
    await client.query("COMMIT");
    return {
      hitId: Number(hitRow.id), alertId, alertCreated, incidentId: inc.id, incidentCreated: opened.created, isolation,
      customerId: agent.customer_id, agentId: agent.id, deviceId, deviceName, headline, agentState,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Nach dem Commit, im Hintergrund (der Agent wartet nicht darauf): Verlauf, beim neuen Vorfall die wartende
// Automatik stornieren, beim neuen Alarm Ticket nach der Kundenvorgabe und dessen Verweis am Vorfall.
// Wirft nie.
async function afterIngest(pool, out, { logAudit = null, alertTickets = require("./alert-tickets") } = {}) {
  if (!out) return;
  try {
    if (logAudit) {
      await logAudit(pool, {
        customerId: out.customerId, entityType: "rmm_canary_hits", entityName: out.deviceName, action: "canary-triggered",
        agentId: out.agentId, deviceId: out.deviceId || undefined, actor: "agent",
        detail: `Köderdatei: ${out.headline}${out.isolation ? ` — Isolierung: ${incidents.ISOLATION_LABELS[out.isolation] || out.isolation}` : ""} (Vorfall #${out.incidentId}${out.incidentCreated ? ", neu" : ""})`,
      });
    }
    if (out.incidentCreated && out.deviceId) await incidents.pauseAutomation(pool, out.incidentId, out.deviceId, { logAudit });
    // Ticket wie beim Öffnen von Hand (incident-routes.js raiseAlertAndTicket) direkt über send — nicht über
    // flush, sonst käme zu rmm.canary_triggered noch ein alarm.raised. Regel: Kundenvorgabe „Automatische
    // Vorgänge“ (wantsFiring mit mode inherit).
    if (out.alertCreated && alertTickets.enabled()) {
      const alert = await alertTickets.loadAlert(pool, out.alertId);
      if (alert && !alert.customer_deleted_at && (await alertTickets.wantsFiring({ mode: "inherit" }, alert))) {
        const r = await alertTickets.send(pool, alert, "firing", { logAudit });
        if (r && r.ok && r.ticket && out.incidentCreated) {
          await pool.query(`UPDATE rmm_incidents SET ticket_label = $2, ticket_url = $3 WHERE id = $1 AND ticket_url = ''`,
            [out.incidentId, r.ticket.label || "", r.ticket.url || ""]);
          await incidents.addEvent(pool, out.incidentId, { kind: "ticket", title: `Ticket ${r.ticket.label || ""} angelegt (kritisch)`.replace(/\s+/g, " "),
            detail: r.ticket.url || "", status: "success", actor: "system" });
        } else if (r && !r.ok) {
          await incidents.addEvent(pool, out.incidentId, { kind: "ticket", title: r.queued ? "Ticket wird nachgereicht" : "Kein Ticket angelegt",
            detail: r.error || "", status: r.queued ? "queued" : "failed", actor: "system" });
        }
      }
    }
  } catch (err) {
    console.error("Köderdatei: Nacharbeit nach der Meldung:", err.message);
  }
}

// --- Lesen ----------------------------------------------------------------------------------------------

const HIT_COLUMNS = `h.id, h.at, h.received_at, h.event, h.path, h.new_path, h.process, h.pid, h.logged_on_user, h.hits, h.action,
  h.isolation, h.isolate_in_seconds, h.detail, h.agent_state, h.incident_id, h.alert_id`;

// Treffer eines Geräts (oder eines Agenten ohne Gerät) der letzten 30 Tage, neueste zuerst, für die Karte.
async function recentHits(db, { deviceId = null, agentId = null, days = HISTORY_DAYS, limit = 20 } = {}) {
  if (!deviceId && !agentId) return [];
  const { rows } = await db.query(
    `SELECT ${HIT_COLUMNS} FROM rmm_canary_hits h
      WHERE ${deviceId ? "h.general_device_id = $1" : "h.agent_id = $1 AND h.general_device_id IS NULL"}
        AND h.received_at > now() - ($2::int * interval '1 day')
      ORDER BY h.received_at DESC, h.id DESC LIMIT $3`, [deviceId || agentId, days, limit]);
  return rows;
}

// Treffer für die Zeitleiste eines Vorfalls: am Vorfall selbst und die des Geräts (bzw. Agenten) im Zeitraum.
async function hitsForIncident(db, inc, { from, to }) {
  const { rows } = await db.query(
    `SELECT ${HIT_COLUMNS} FROM rmm_canary_hits h
      WHERE (h.incident_id = $1
             OR ($2::int IS NOT NULL AND h.general_device_id = $2)
             OR ($2::int IS NULL AND $3::int IS NOT NULL AND h.agent_id = $3 AND h.general_device_id IS NULL))
        AND h.received_at BETWEEN $4 AND $5
      ORDER BY h.received_at DESC, h.id DESC LIMIT 200`,
    [inc.id, inc.general_device_id || null, inc.agent_id || null, from, to]);
  return rows;
}

// Karte „Köderdateien“ auf der Geräteseite: Treffer und offener Vorfall. Die Richtlinie ergänzt die Route.
async function deviceCard(db, { deviceId = null, agentId = null } = {}) {
  const hits = await recentHits(db, { deviceId, agentId });
  const incident = (await db.query(deviceId
    ? `SELECT id, isolation, isolated_at, opened_at, opened_by FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 1`
    : `SELECT id, isolation, isolated_at, opened_at, opened_by FROM rmm_incidents WHERE agent_id = $1 AND general_device_id IS NULL AND status = 'open' ORDER BY id DESC LIMIT 1`,
  [deviceId || agentId])).rows[0] || null;
  return {
    hits: hits.map((h) => ({
      id: Number(h.id), at: h.at || h.received_at, receivedAt: h.received_at, event: h.event, eventWord: canary.EVENTS[h.event] || canary.EVENTS.unknown,
      file: canary.fileName(h.path), path: h.path, newPath: h.new_path, process: h.process, pid: h.pid, user: h.logged_on_user, hits: h.hits,
      action: h.action, isolation: h.isolation, isolationWord: canary.isolationText(canary.rowToHit(h)), status: h.hits === 0,
      detail: h.detail, agentState: h.agent_state, incidentId: h.incident_id,
    })),
    incident: incident ? { ...incident, isolationLabel: incidents.ISOLATION_LABELS[incident.isolation] || incident.isolation } : null,
  };
}

module.exports = { LOCK, HISTORY_DAYS, agentStateOf, ticketExternalId, ingest, afterIngest, recentHits, hitsForIncident, deviceCard };
