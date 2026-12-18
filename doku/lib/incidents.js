// Vorfall-Modus (Tiefen-Audit A8, P1-1, Szenario 1 „Ransomware-Verdacht"). Reiner Teil und die
// Datenbankhelfer, die mehrere Stellen brauchen (command-queue.js, agent-api.js,
// incident-routes.js). Die Routen stehen in incident-routes.js.
//
// Ein Vorfall hängt an einem Gerät. Solange er offen ist:
//   - hält die Automatik für das Gerät an (automation_paused): Jobs, Check-Prüfskripte,
//     automatische Behebung, Patch-Installationen, Softwarebestand und Neustart-Fristen reiht
//     command-queue.js nicht mehr ein, schon Eingereihtes wird beim Öffnen storniert
//     (cancelQueuedAutomation) und im Zustellpfad zurückgehalten (lib/command-guard.js
//     deliveryState, Re-Audit R1 N3). Von Hand angestoßene Werkzeuge und die Befehle des Vorfalls
//     selbst (source 'incident') gehen weiter — gerade die braucht man jetzt, auch an einen Agenten
//     in Sicherheits-Quarantäne (N13).
//   - zeigt die Geräteakte ein Banner („Vorfall offen seit …, isoliert seit …").
// Beweise (Prozessliste, Ereignisse, Snapshot-Skript) werden beim Abschluss des Befehls in die
// Zeitleiste kopiert (ingestResult), weil rmm_commands.result nach einem Tag geleert wird.
"use strict";

const KINDS = {
  ransomware: "Ransomware-Verdacht",
  malware: "Schadsoftware erkannt",
  account: "Konto kompromittiert",
  other: "Sonstiger Sicherheitsvorfall",
};

const ISOLATION_LABELS = {
  none: "nicht isoliert",
  requested: "Isolierung beauftragt",
  isolated: "isoliert",
  failed: "Isolierung gescheitert",
  "release-requested": "Aufhebung beauftragt",
  released: "Isolierung aufgehoben",
};

// Befehle, die im Vorfall (automation_paused) NICHT mehr eingereiht werden: dieselbe Liste wie die
// Notaus-Stufe „Skripte und Automatik“ (lib/command-guard.js). "manual" und "incident" bleiben.
const { AUTOMATION_SOURCES } = require("./command-guard");
// Köderdateien (Paket H4): Wörter für die Zeitleiste. Rein, lädt selbst nichts.
const canaryLib = require("./canary");

// Rollen der Befehle eines Vorfalls — Beschriftung in der Zeitleiste.
const COMMAND_ROLES = {
  isolate: "Gerät isolieren",
  release: "Isolierung aufheben",
  snapshot: "Beweis-Snapshot (Skript)",
  verify: "Stand der Isolierung vor Ort prüfen",
  processes: "Prozessliste",
  "events-defender": "Defender-Ereignisse (24 h)",
  "events-security": "Sicherheitsprotokoll (24 h)",
  "events-system": "Systemprotokoll, Fehler (24 h)",
};

// Die Werkzeug-Befehle des Beweis-Snapshots (alle aus dem bestehenden Agenten; das Skript
// incident-snapshot kommt dazu). Reihenfolge = Reihenfolge in der Zeitleiste.
const EVIDENCE_TOOLS = [
  { role: "processes", type: "PROCESS_LIST", params: {} },
  { role: "events-defender", type: "EVENTLOG_QUERY", params: { log: "Microsoft-Windows-Windows Defender/Operational", level: "all", sinceHours: 24, max: 100 } },
  { role: "events-security", type: "EVENTLOG_QUERY", params: { log: "Security", level: "all", sinceHours: 24, max: 200 } },
  { role: "events-system", type: "EVENTLOG_QUERY", params: { log: "System", level: "error", sinceHours: 24, max: 100 } },
];

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ""; }
}

// Adressen, die beim Isolieren erreichbar bleiben: der eigene Server (Agent-API), MeshCentral und
// was INCIDENT_ALLOW_HOSTS bzw. der Techniker im Dialog ergänzt (Proxy). Rein: env und extra
// hereingeben. Liefert { hosts } oder { error }.
function allowHosts(env, extra = "") {
  const domain = env.DOMAIN || "";
  const base = env.PUBLIC_BASE_URL || (domain ? `https://doku.${domain}` : "");
  const list = [hostOf(base), env.REMOTE_HOST || "", ...String(env.INCIDENT_ALLOW_HOSTS || "").split(/[\s,;]+/)]
    .map((h) => String(h).trim().toLowerCase()).filter(Boolean);
  for (const raw of String(extra || "").split(/[\s,;]+/).map((h) => h.trim().toLowerCase()).filter(Boolean)) {
    if (!HOST_RE.test(raw) && !IPV4_RE.test(raw)) return { error: `„${raw.slice(0, 60)}" ist kein Hostname und keine IPv4-Adresse.` };
    list.push(raw);
  }
  const hosts = [...new Set(list.filter((h) => HOST_RE.test(h) || IPV4_RE.test(h)))];
  if (!hosts.length) return { error: "Keine Serveradresse bekannt (PUBLIC_BASE_URL bzw. DOMAIN fehlt) — Isolieren würde den Agenten aussperren." };
  if (hosts.length > 10) return { error: "Höchstens 10 erlaubte Adressen." };
  return { hosts };
}

// Totmannschalter des Isolier-Skripts (Re-Audit R1, S3): nach so vielen Stunden ohne
// Server-Kontakt hebt eine geplante Aufgabe auf dem Gerät die Isolierung selbst auf. 0 = aus.
const DEADMAN_DEFAULT_HOURS = 24;
const DEADMAN_MAX_HOURS = 168;

// Rein: { value } oder { error }. Leer = Vorgabe.
function deadmanHours(raw) {
  if (raw === undefined || raw === null || raw === "") return { value: DEADMAN_DEFAULT_HOURS };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > DEADMAN_MAX_HOURS) return { error: `Totmannschalter: 0 (aus) bis ${DEADMAN_MAX_HOURS} Stunden.` };
  return { value: n };
}

// Prüft den Antrag „Vorfall öffnen". deviceName: Name aus der Datenbank. Rein.
function validateOpen(body, deviceName) {
  const b = body || {};
  const kind = Object.prototype.hasOwnProperty.call(KINDS, b.kind) ? b.kind : "ransomware";
  const typed = String(b.confirmName || "").trim().toLowerCase();
  if (!typed || typed !== String(deviceName || "").trim().toLowerCase()) {
    return { error: "Zur Bestätigung den Gerätenamen genau eintippen." };
  }
  const deadman = deadmanHours(b.deadmanHours);
  if (deadman.error) return { error: deadman.error };
  const summary = String(b.summary || "").trim().slice(0, 2000);
  return {
    value: {
      kind, summary,
      isolate: b.isolate !== false,
      stopShares: b.stopShares !== false,
      snapshot: b.snapshot !== false,
      ticket: b.ticket !== false,
      extraHosts: String(b.extraHosts || "").slice(0, 500),
      deadmanHours: deadman.value,
    },
  };
}

// Neuer Stand der Isolierung nach dem Ergebnis eines Isolier-/Aufhebe-Befehls. Rein.
// "warning" beim Isolieren: isoliert, nur der Totmannschalter ließ sich nicht einrichten (Exit 1).
// Beim Aufheben heißt Exit 1 „aufgehoben mit Hinweis" bzw. „war nicht isoliert" (etwa weil der
// Totmannschalter schon selbst aufgehoben hat) — beides ist aufgehoben.
// "verify" (unisolate-device ohne Apply, Re-Audit R1): liest nur den Stand am Gerät — „nicht
// isoliert“ (etwa weil der Totmannschalter aufgehoben hat) wird zu released, „ist isoliert“ bleibt.
function isolationAfter(role, status, output = "") {
  if (role === "verify") {
    if (status !== "success" && status !== "warning") return null;
    const first = String(output || "").split(/\r?\n/).find((l) => l.trim()) || "";
    return /nicht isoliert/i.test(first) ? "released" : /ist isoliert/i.test(first) ? "isolated" : null;
  }
  if (role === "isolate") return status === "success" || status === "warning" ? "isolated" : status === "failed" || status === "expired" || status === "cancelled" ? "failed" : null;
  if (role === "release") return status === "success" || status === "warning" ? "released" : status === "failed" || status === "expired" || status === "cancelled" ? "isolated" : null;
  return null;
}

// Stand der Isolierung, den ein Agent SELBST meldet (Köderdatei, Agent 2.8, Paket H4) → neuer Stand des
// Vorfalls oder null (keine Änderung). Das Gerät weiß, ob es isoliert ist: "isolated" und "skipped"
// (war schon isoliert) heißen isoliert; "failed" gescheitert; "pending" (Bedenkzeit läuft) wie
// beauftragt; "aborted" nimmt nur ein solches „beauftragt“ zurück. "waiting"/"none" ändern nichts. Rein.
function isolationFromAgent(current, reported) {
  if (reported === "isolated" || reported === "skipped") return current === "isolated" ? null : "isolated";
  if (reported === "failed") return ["none", "requested", "released"].includes(current) ? "failed" : null;
  if (reported === "pending") return ["none", "released", "failed"].includes(current) ? "requested" : null;
  if (reported === "aborted") return current === "requested" ? "none" : null;
  return null;
}
const AGENT_ISOLATION_TITLES = {
  isolated: "Isoliert durch Köderdatei (vom Agenten gemeldet)",
  skipped: "Gerät war schon isoliert (vom Agenten gemeldet)",
  failed: "Isolierung durch Köderdatei gescheitert",
  pending: "Isolierung durch Köderdatei läuft",
  aborted: "Isolierung durch Köderdatei abgebrochen",
};

// Zeitleiste aus Vorfall-Ereignissen, Alarmen, Befehlen und Patches des Geräts. Rein; jede
// Quelle ist schon auf den Zeitraum beschränkt geladen. Neueste zuerst.
// canary: Zeilen aus rmm_canary_hits (Köderdateien, Paket H4) — Status ist der Stand der Isolierung laut Agent.
function buildTimeline({ events = [], alerts = [], commands = [], patches = [], canary = [], incidentCommandIds = new Set() }) {
  const items = [];
  for (const e of events) {
    items.push({ at: e.at, source: "incident", kind: e.kind, role: e.role || "", title: e.title, detail: e.detail, status: e.status || "", actor: e.actor || "", id: `e${e.id}`,
                 hasData: !!e.data, finishedAt: e.finished_at || null });
  }
  for (const a of alerts) {
    items.push({ at: a.opened_at, source: "alert", kind: "alert", title: a.title, detail: a.detail || "", status: a.status, severity: a.severity, id: `a${a.id}` });
    if (a.resolved_at) items.push({ at: a.resolved_at, source: "alert", kind: "alert-resolved", title: `Alarm geschlossen: ${a.title}`, detail: a.resolved_by ? `von ${a.resolved_by}` : "", status: "resolved", id: `ar${a.id}` });
  }
  for (const c of commands) {
    if (incidentCommandIds.has(String(c.id))) continue;
    items.push({ at: c.created_at, source: "command", kind: "command", title: c.type, detail: c.created_by ? `von ${c.created_by}${c.source && c.source !== "manual" ? ` (${c.source})` : ""}` : "", status: c.status, id: `c${c.id}` });
  }
  for (const p of patches) {
    items.push({ at: p.installed_at, source: "patch", kind: "patch", title: `Update installiert: ${p.kb ? `KB${String(p.kb).replace(/^KB/i, "")}` : p.title}`, detail: p.kb ? p.title : "", status: p.status, id: `p${p.update_id}` });
  }
  for (const h of canary) {
    const t = canaryLib.timelineText(h);
    items.push({ at: h.received_at, source: "canary", kind: "canary", title: t.title, detail: t.detail, status: h.isolation || "none", actor: "Agent", id: `k${h.id}` });
  }
  return items.filter((i) => i.at).sort((x, y) => new Date(y.at) - new Date(x.at));
}

// --- Datenbank -------------------------------------------------------------------------------

// Offener Vorfall mit angehaltener Automatik für dieses Gerät? (command-queue.js)
async function automationPausedFor(db, deviceId) {
  if (!deviceId) return null;
  const { rows } = await db.query(
    `SELECT id FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' AND automation_paused LIMIT 1`, [deviceId]);
  return rows[0] || null;
}

// Wartende (noch nicht zugestellte) Automatik-Befehle aller Agenten des Geräts stornieren
// (Re-Audit R1, N3). Zugestellte und laufende bleiben — die lassen sich serverseitig nicht
// zurückholen. Liefert die Zahl.
// onCancelled(command): für jeden stornierten Befehl (Nahtstellen R3, B2) — incident-routes.js
// schaltet damit Job-Schritte sofort auf „Wegen Vorfall abgebrochen", statt sie bis zum Ende des
// Zeitfensters als „läuft" stehen zu lassen. Ein Fehler dort bricht das Stornieren nicht ab.
async function cancelQueuedAutomation(db, deviceId, { onCancelled = null } = {}) {
  if (!deviceId) return 0;
  const { rows } = await db.query(
    `UPDATE rmm_commands c SET status = 'cancelled', finished_at = now()
       FROM rmm_agents a
      WHERE a.id = c.agent_id AND a.general_device_id = $1 AND c.status = 'queued' AND c.source = ANY($2::text[])
      RETURNING c.*`,
    [deviceId, AUTOMATION_SOURCES]);
  if (onCancelled) {
    for (const c of rows) {
      await Promise.resolve(onCancelled(c)).catch((err) => console.error(`Vorfall: Job-Schritt ${c.id} nicht nachgeführt:`, err.message));
    }
  }
  return rows.length;
}

// Automatik eines Vorfalls anhalten: wartende Automatik-Befehle stornieren, Job-Schritte sofort auf
// „Wegen Vorfall abgebrochen“ (job-engine), Eintrag in die Zeitleiste. Für „Vorfall öffnen“, „Automatik
// aus“ (incident-routes.js) und den Vorfall aus einer Köderdatei (lib/canary-store.js). Liefert die Zahl.
async function pauseAutomation(db, incidentId, deviceId, { logAudit = null } = {}) {
  const n = await cancelQueuedAutomation(db, deviceId, {
    // Erst hier geladen: job-engine hängt an command-queue und damit an diesem Modul.
    onCancelled: (c) => require("../rmm/job-engine").onCommandFinished(db, c, { logAudit, reason: "Wegen Vorfall abgebrochen" }),
  });
  if (n) {
    await addEvent(db, incidentId, { kind: "automation", title: `${n} wartende${n === 1 ? "r" : ""} Automatik-Befehl${n === 1 ? "" : "e"} storniert`,
      detail: "Schon eingereihte Jobs, Patch-Installationen, Neustarts und Prüfskripte gehen nicht mehr an das Gerät.", actor: "system" });
  }
  return n;
}

async function addEvent(db, incidentId, { kind, role = "", title = "", detail = "", commandId = null, status = "", data = null, actor = "" }) {
  const { rows } = await db.query(
    `INSERT INTO rmm_incident_events (incident_id, kind, role, title, detail, command_id, status, data, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, at`,
    [incidentId, kind, role, String(title).slice(0, 300), String(detail).slice(0, 4000), commandId, status, data === null ? null : JSON.stringify(data), actor]);
  return rows[0];
}

// Ergebnis eines Vorfall-Befehls (agent-api.js, source 'incident'): Status und Beweise in die
// Zeitleiste, Stand der Isolierung nachführen. Wirft nie.
async function ingestResult(db, command, status, output, data, { logAudit = null } = {}) {
  try {
    const ev = (await db.query(
      `SELECT e.id, e.role, e.incident_id, i.customer_id, i.device_name, i.general_device_id, i.agent_id
         FROM rmm_incident_events e JOIN rmm_incidents i ON i.id = e.incident_id
        WHERE e.command_id = $1 ORDER BY e.id LIMIT 1`, [command.id])).rows[0];
    if (!ev) return null;
    let parsed = null;
    if (data !== null && data !== undefined) {
      try { parsed = typeof data === "string" ? JSON.parse(data) : data; } catch { parsed = null; }
    }
    await db.query(
      `UPDATE rmm_incident_events SET status = $2, finished_at = now(), data = $3 WHERE id = $1`,
      [ev.id, status, JSON.stringify({ output: String(output || "").slice(0, 16384), result: parsed, exitCode: command.exit_code ?? null })]);
    const next = isolationAfter(ev.role, status, output);
    if (next) {
      await db.query(
        `UPDATE rmm_incidents SET isolation = $2,
                isolated_at = CASE WHEN $2 = 'isolated' AND isolation <> 'isolated' THEN now() ELSE isolated_at END,
                released_at = CASE WHEN $2 = 'released' THEN now() ELSE released_at END
          WHERE id = $1`, [ev.incident_id, next]);
      const firstLine = String(output || "").split(/\r?\n/).find((l) => l.trim()) || "";
      const title = ev.role !== "verify" ? ISOLATION_LABELS[next]
        : next === "released" ? (/Totmannschalter/.test(firstLine) ? "Vom Totmannschalter aufgehoben (vor Ort geprüft)" : "Nicht mehr isoliert (vor Ort geprüft)")
        : "Stand vor Ort geprüft: isoliert";
      await addEvent(db, ev.incident_id, { kind: "isolation", role: ev.role, title, detail: firstLine.slice(0, 300), status: next, actor: "Agent" });
      if (logAudit) {
        await logAudit(db, { customerId: ev.customer_id, entityType: "rmm_incidents", entityName: ev.device_name, action: `incident-${next}`,
          deviceId: ev.general_device_id || undefined, agentId: ev.agent_id || undefined, detail: `Vorfall #${ev.incident_id}: ${ISOLATION_LABELS[next]}${firstLine ? ` — ${firstLine.slice(0, 200)}` : ""}`, actor: "system" });
      }
    }
    return { incidentId: ev.incident_id, role: ev.role, isolation: next };
  } catch (err) {
    console.error("Vorfall-Ergebnis übernehmen:", err.message);
    return null;
  }
}

// --- Vorfall aus einer Köder-Meldung (Paket H4, lib/canary-store.js) ---------------------------------
// Beide laufen in der Transaktion des Aufrufers (db = Client).

// Offenen Vorfall des Geräts finden — bzw. des Agenten, wenn er keinem Doku-Gerät zugeordnet ist — oder
// neu öffnen (Ransomware-Verdacht, Automatik angehalten wie beim Öffnen von Hand). Liefert
// { incident, created }.
async function openForAgent(db, { customerId, deviceId = null, agentId, deviceName, summary = "", actor = "Agent (Köderdatei)" }) {
  const found = (await db.query(deviceId
    ? `SELECT * FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 1`
    : `SELECT * FROM rmm_incidents WHERE agent_id = $1 AND general_device_id IS NULL AND status = 'open' ORDER BY id DESC LIMIT 1`,
  [deviceId || agentId])).rows[0];
  if (found) return { incident: found, created: false };
  const incident = (await db.query(
    `INSERT INTO rmm_incidents (customer_id, general_device_id, agent_id, device_name, kind, summary, opened_by)
     VALUES ($1, $2, $3, $4, 'ransomware', $5, $6) RETURNING *`,
    [customerId, deviceId, agentId, String(deviceName || "").slice(0, 200), String(summary).slice(0, 2000), actor])).rows[0];
  await addEvent(db, incident.id, { kind: "opened", title: `Vorfall geöffnet: ${KINDS.ransomware} (Köderdatei)`, detail: summary, actor });
  await addEvent(db, incident.id, { kind: "automation", title: "Automatik für das Gerät angehalten",
    detail: "Jobs, Patch-Installationen, Prüfskripte, automatische Behebung und Neustart-Fristen reihen nichts mehr ein und werden nicht mehr zugestellt.", actor: "system" });
  return { incident, created: true };
}

// Stand der Isolierung laut Agent in den Vorfall übernehmen (isolationFromAgent) und in die Zeitleiste.
// Aufgehoben wird wie immer über den Vorfall („Isolierung aufheben“, unisolate-device). Liefert den
// neuen Stand oder null.
async function applyAgentIsolation(db, incident, reported, detail = "") {
  const next = incident ? isolationFromAgent(incident.isolation, reported) : null;
  if (!next) return null;
  await db.query(
    `UPDATE rmm_incidents SET isolation = $2,
            isolated_at = CASE WHEN $2 = 'isolated' AND isolation <> 'isolated' THEN now() ELSE isolated_at END
      WHERE id = $1`, [incident.id, next]);
  await addEvent(db, incident.id, { kind: "isolation", role: "canary", title: AGENT_ISOLATION_TITLES[reported] || ISOLATION_LABELS[next],
    detail: String(detail || "").slice(0, 300), status: next, actor: "Agent" });
  incident.isolation = next;
  return next;
}

module.exports = {
  KINDS, ISOLATION_LABELS, AUTOMATION_SOURCES, COMMAND_ROLES, EVIDENCE_TOOLS, HOST_RE, IPV4_RE,
  DEADMAN_DEFAULT_HOURS, DEADMAN_MAX_HOURS, deadmanHours,
  allowHosts, validateOpen, isolationAfter, isolationFromAgent, buildTimeline,
  automationPausedFor, cancelQueuedAutomation, pauseAutomation, addEvent, ingestResult, openForAgent, applyAgentIsolation,
};
