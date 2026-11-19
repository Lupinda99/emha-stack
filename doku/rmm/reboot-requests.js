// Neustart mit Rückfrage und Aufschub (Masterplan Kap. 94, 99; Agent 2.6).
//
// Ablauf je Anfrage (rmm_reboot_requests):
//   pending    → zur nächsten Rückfragezeit REBOOT_PROMPT an den Agenten: der angemeldete Benutzer
//                sieht "Jetzt neu starten?" (Ja/Nein, 5 min Zeit).
//   prompting  → Antwort kommt:
//                  "now"/"nobody"  der Agent startet in einer Minute neu → rebooting
//                  "later"/"timeout" → pending, nächste Rückfrage nach defer_minutes
//   Frist erreicht (deadline_at) → REBOOT ohne Rückfrage (shutdown mit 10 min Vorwarnung macht der
//                  Befehl REBOOT nicht; deshalb eine letzte Rückfrage mit dem Hinweis, dass der
//                  Neustart jetzt kommt) → rebooting
//   rebooting  → sobald der Agent sich nach dem Neustart meldet (Uptime klein) → done
//   Gerät offline (über eine Stunde still) oder eine frühere Rückfrage noch offen → keine neue Rückfrage, kein
//                  Befehl, kein Verlaufseintrag; die Anfrage bleibt pending und wird in 15 min wieder geprüft.
//
// Entstehen: aus der Oberfläche ("Neustart anfragen") oder nach Windows-Updates, wenn die
// Richtlinie rebootPolicy "notify" oder "force_after_deadline" ist (patch-engine.js).
const commandQueue = require("./command-queue");
const commandState = require("./command-state");
const commandGuard = require("../lib/command-guard");
const rmmHold = require("../lib/rmm-hold");

const LOCK = 7753;

// Offline wie überall, wo „offline“ steht (central-customers.js OFFLINE_WHERE_SQL, Agentenliste): letzter Kontakt
// (Dienstmodus per Heartbeat, sonst Datenupload) älter als eine Stunde oder nie gemeldet. Fester SQL-Text auf rmm_agents a.
const CONTACT_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";
const OFFLINE_SQL = `(${CONTACT_SQL} IS NULL OR ${CONTACT_SQL} < now() - interval '1 hour')`;
// Eine Rückfrage, die noch zugestellt werden oder laufen kann (auch gehalten oder wartend auf Signatur).
const OPEN_PROMPT_STATUSES = ["queued", "delivered", "running", "held", "awaiting_signature"];
const WAIT_OFFLINE = "Gerät offline — Rückfrage, sobald es sich wieder meldet";
const WAIT_OPEN_PROMPT = "Frühere Rückfrage noch offen — keine zweite";

async function create(db, agent, { reason, requestedBy, deadlineHours = null, deferMinutes = 60, logAudit = null }) {
  if (commandState.compareVersions(agent.agent_version || "0.0.0", "2.6.0") < 0) return { error: "Agent zu alt für Neustart-Rückfragen (ab 2.6)." };
  const deadline = deadlineHours ? new Date(Date.now() + deadlineHours * 3600000) : null;
  const existing = (await db.query(`SELECT * FROM rmm_reboot_requests WHERE agent_id = $1 AND status IN ('pending', 'prompting', 'rebooting')`, [agent.id])).rows[0];
  if (existing) {
    // Schon eine offene Anfrage: die frühere Frist gilt.
    if (deadline && (!existing.deadline_at || new Date(existing.deadline_at) > deadline)) {
      await db.query(`UPDATE rmm_reboot_requests SET deadline_at = $2 WHERE id = $1`, [existing.id, deadline]);
    }
    return { id: existing.id, existing: true };
  }
  const id = (await db.query(
    `INSERT INTO rmm_reboot_requests (agent_id, customer_id, reason, requested_by, deadline_at, defer_minutes)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [agent.id, agent.customer_id, String(reason || "").slice(0, 200), String(requestedBy || "").slice(0, 200), deadline, Math.max(15, Math.min(1440, deferMinutes))])).rows[0].id;
  if (logAudit) {
    await logAudit(db, { customerId: agent.customer_id, entityType: "rmm_reboot_requests", entityName: agent.hostname, action: "reboot-requested",
      agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `${reason}${deadline ? `, Frist ${deadline.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}` : ", ohne Frist"}`, actor: requestedBy || "system" });
  }
  return { id };
}

function promptText(req, final) {
  const why = req.reason ? `Grund: ${req.reason}.\n\n` : "";
  if (final) return `${why}Die Frist für den Neustart ist erreicht. Der Rechner startet in einer Minute neu — bitte jetzt speichern.\n\n„Ja" startet sofort neu.`;
  const deadline = req.deadline_at
    ? `\n\nSpätestens ${new Date(req.deadline_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} startet der Rechner ohne Rückfrage neu.`
    : "";
  return `${why}Ihre IT bittet um einen Neustart dieses Rechners.\n\nJetzt neu starten? (Nein = in ${req.defer_minutes} Minuten erneut fragen)${deadline}`;
}

// Minutentakt.
async function tick(pool, { logAudit } = {}) {
  const client = await pool.connect();
  let prompted = 0, done = 0;
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0].ok) return { skipped: true };
    try {
      // Nach dem Neustart: Agent meldet sich mit kleiner Uptime oder ohne ausstehenden Neustart.
      const rebooting = (await client.query(
        `SELECT r.id, r.agent_id, r.created_at FROM rmm_reboot_requests r WHERE r.status = 'rebooting'`)).rows;
      for (const r of rebooting) {
        const m = (await client.query(
          `SELECT m.uptime_seconds, m.collected_at FROM rmm_device_metrics m JOIN rmm_agents a ON a.general_device_id = m.general_device_id
            WHERE a.id = $1 ORDER BY m.collected_at DESC LIMIT 1`, [r.agent_id])).rows[0];
        const rebootedAfter = m && m.uptime_seconds != null && new Date(m.collected_at) - m.uptime_seconds * 1000 > new Date(r.created_at);
        if (rebootedAfter) {
          await client.query(`UPDATE rmm_reboot_requests SET status = 'done', finished_at = now() WHERE id = $1`, [r.id]);
          done++;
        }
      }
      // Neustart angekündigt, aber nach 2 Stunden nicht passiert (shutdown abgebrochen oder
      // gescheitert): wieder fragen statt ewig "startet neu" (Review 2026-09-24). next_prompt_at
      // trägt im Zustand rebooting die Frist dafür.
      await client.query(
        `UPDATE rmm_reboot_requests SET status = 'pending', next_prompt_at = now(), last_answer = 'Neustart ist nicht erfolgt — erneut'
          WHERE status = 'rebooting' AND next_prompt_at < now()`);
      // Verwaiste Rückfragen (Befehl abgelaufen, Agent weg): wieder auf pending — erst, wenn der
      // Befehl selbst nicht mehr laufen kann (REBOOT_PROMPT verfällt nach 30 min, läuft höchstens 12).
      await client.query(
        `UPDATE rmm_reboot_requests r SET status = 'pending', next_prompt_at = now() + (r.defer_minutes || ' minutes')::interval
          WHERE r.status = 'prompting' AND NOT EXISTS (
            SELECT 1 FROM rmm_commands c WHERE c.id = r.last_command_id AND c.status IN ('queued', 'delivered', 'running') AND c.created_at > now() - interval '45 minutes')`);

      // Betriebssystem, Rolle und MachineGuid gehören dazu (Review Welle H): ohne sie galt jedes Gerät als
      // Server (Rückfrage signaturpflichtig, lib/signing.js serverClass), die Rollen-Richtlinie griff nicht,
      // und in „erzwingen" scheiterte jede Rückfrage an „keine MachineGuid gemeldet".
      const due = (await client.query(
        `SELECT r.*, a.hostname, a.agent_version, a.status AS agent_status, a.service_mode, a.customer_id AS a_customer, a.location_id, a.general_device_id,
                a.os AS a_os, a.device_type AS a_device_type, a.role AS a_role, a.detected_role AS a_detected_role, a.machine_guid AS a_machine_guid,
                ${OFFLINE_SQL} AS a_offline,
                EXISTS (SELECT 1 FROM rmm_commands c WHERE c.agent_id = r.agent_id AND c.type = 'REBOOT_PROMPT'
                         AND c.status IN (${OPEN_PROMPT_STATUSES.map((s) => `'${s}'`).join(", ")})) AS open_prompt
           FROM rmm_reboot_requests r JOIN rmm_agents a ON a.id = r.agent_id
          WHERE r.status = 'pending' AND r.next_prompt_at <= now()`)).rows;
      for (const r of due) {
        // Nachzug rp, Befund F3: ein seit Tagen stiller Agent bekam alle ~90 min eine neue Rückfrage (Befehl bleibt
        // unzugestellt, verfällt, die Anfrage gilt als verwaist → wieder pending → nächste Rückfrage samt Verlaufseintrag).
        // Offline oder mit noch offener Rückfrage: keine neue — nur in 15 Minuten wieder nachsehen, ohne Befehl und Verlauf.
        if (r.a_offline || r.open_prompt) {
          const why = r.open_prompt ? WAIT_OPEN_PROMPT : WAIT_OFFLINE;
          await client.query(`UPDATE rmm_reboot_requests SET next_prompt_at = now() + interval '15 minutes', last_answer = $2 WHERE id = $1`, [r.id, why]);
          continue;
        }
        const agent = { id: r.agent_id, customer_id: r.a_customer, location_id: r.location_id, general_device_id: r.general_device_id,
          hostname: r.hostname, agent_version: r.agent_version, status: r.agent_status, service_mode: r.service_mode,
          os: r.a_os, device_type: r.a_device_type, role: r.a_role, detected_role: r.a_detected_role, machine_guid: r.a_machine_guid };
        const final = r.deadline_at && new Date(r.deadline_at) <= new Date();
        const out = await commandQueue.enqueue(client, {
          agent, type: "REBOOT_PROMPT", params: { text: promptText(r, final), timeoutSeconds: final ? 60 : 300 },
          createdBy: r.requested_by || "Neustart-Steuerung", source: "reboot", logAudit,
          auditDetail: `Neustart-Rückfrage ${r.prompts + 1}${final ? " (Frist erreicht)" : ""}`,
        });
        if (out.error) {
          // Agent offline oder Richtlinie: später erneut.
          await client.query(`UPDATE rmm_reboot_requests SET next_prompt_at = now() + interval '15 minutes', last_answer = $2 WHERE id = $1`, [r.id, `nicht zugestellt: ${out.error}`.slice(0, 200)]);
          continue;
        }
        await client.query(
          `UPDATE rmm_reboot_requests SET status = 'prompting', prompts = prompts + 1, last_command_id = $2 WHERE id = $1`, [r.id, out.id]);
        prompted++;
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return { prompted, done };
}

// Ergebnis von REBOOT_PROMPT (agent-api.js).
async function ingestResult(db, agent, command, status, data) {
  const r = (await db.query(`SELECT * FROM rmm_reboot_requests WHERE last_command_id = $1`, [command.id])).rows[0];
  // Auch "pending": eine späte Antwort auf eine schon als verwaist geltende Rückfrage zählt noch —
  // hat der Benutzer "Ja" gesagt, startet das Gerät ja tatsächlich neu.
  if (!r || !["prompting", "pending"].includes(r.status)) return;
  const answer = data && typeof data.answer === "string" ? data.answer : "";
  const final = r.deadline_at && new Date(r.deadline_at) <= new Date();
  if (status === "success" && (answer === "now" || answer === "nobody")) {
    await db.query(`UPDATE rmm_reboot_requests SET status = 'rebooting', next_prompt_at = now() + interval '2 hours', last_answer = $2 WHERE id = $1`, [r.id, answer === "now" ? `Zugestimmt${data.user ? ` (${String(data.user).slice(0, 80)})` : ""}` : "Niemand angemeldet"]);
    return;
  }
  if (final) {
    // Frist erreicht und kein "Ja": jetzt ohne weitere Rückfrage neu starten.
    const out = await commandQueue.enqueue(db, { agent, type: "REBOOT", params: {}, createdBy: "Neustart-Steuerung (Frist)", source: "reboot" });
    await db.query(`UPDATE rmm_reboot_requests SET status = $2, last_answer = $3, next_prompt_at = now() + interval '2 hours' WHERE id = $1`,
      [r.id, out.error ? "pending" : "rebooting", out.error ? `Neustart nicht möglich: ${out.error}`.slice(0, 200) : "Frist erreicht — Neustart erzwungen"]);
    return;
  }
  const label = { later: `Verschoben${data?.user ? ` (${String(data.user).slice(0, 80)})` : ""}`, timeout: "Keine Antwort" }[answer] || (status === "success" ? answer : "Rückfrage fehlgeschlagen");
  await db.query(
    `UPDATE rmm_reboot_requests SET status = 'pending', last_answer = $2, next_prompt_at = now() + (defer_minutes || ' minutes')::interval WHERE id = $1`,
    [r.id, label]);
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  const agentById = async (id) => (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [Number(id)])).rows[0] || null;
  rmmHold.registerAction("reboot_request", async (hold) => {
    const agent = await agentById(hold.agent_id);
    if (!agent || agent.status !== "active") return { error: "Agent fehlt oder ist nicht aktiv." };
    const d = hold.detail || {};
    const out = await create(pool, agent, { reason: d.reason || "Wartung", requestedBy: hold.requested_by, deadlineHours: d.deadlineHours ?? null, deferMinutes: d.deferMinutes || 60, logAudit });
    return out.error ? { error: out.error } : { note: out.existing ? "offene Anfrage übernommen" : "" };
  });

  app.get("/api/agents/:id/reboot-request", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const rows = (await pool.query(`SELECT * FROM rmm_reboot_requests WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 5`, [Number(req.params.id)])).rows;
    res.json({ items: rows });
  });

  app.post("/api/agents/:id/reboot-request", async (req, res) => {
    if (!requirePermission(req, res, "rmm.command.reboot")) return;
    const agent = await agentById(req.params.id);
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const hours = req.body?.deadlineHours === null || req.body?.deadlineHours === "" || req.body?.deadlineHours === undefined ? null : Number(req.body.deadlineHours);
    if (hours !== null && !(Number.isInteger(hours) && hours >= 1 && hours <= 720)) return res.status(400).json({ error: "Frist: 1 bis 720 Stunden oder keine." });
    const defer = Number(req.body?.deferMinutes || 60);
    if (!(Number.isInteger(defer) && defer >= 15 && defer <= 1440)) return res.status(400).json({ error: "Aufschub: 15 bis 1440 Minuten." });
    const reason = String(req.body?.reason || "").trim().slice(0, 200);
    // Bedenkzeit (lib/rmm-hold.js): eine Rückfrage an einen Server startet ihn neu, sobald niemand
    // angemeldet ist („nobody" → nach 1 min) — wie REBOOT auf einem Server gehalten. Danach legt der
    // Takt die Anfrage an (Aktion reboot_request unten); die Rückfragen selbst sind Automatik.
    if (commandGuard.isServerAgent(agent) && (await rmmHold.isEnabled(pool, agent.customer_id))) {
      if (commandState.compareVersions(agent.agent_version || "0.0.0", "2.6.0") < 0) return res.status(409).json({ error: "Agent zu alt für Neustart-Rückfragen (ab 2.6)." });
      const { hold } = await rmmHold.createHold(pool, {
        kind: "reboot_request", customerId: agent.customer_id, agentId: agent.id, riskClass: "reboot-request",
        requestedBy: currentUser(req), summary: `Neustart-Rückfrage an ${agent.hostname}`,
        detail: { hostname: agent.hostname, reason: reason || "Wartung", deadlineHours: hours, deferMinutes: defer },
      }, { logAudit });
      return res.status(202).json(rmmHold.heldResponse(hold));
    }
    const out = await create(pool, agent, { reason: reason || "Wartung", requestedBy: currentUser(req), deadlineHours: hours, deferMinutes: defer, logAudit });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });

  app.delete("/api/reboot-requests/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.command.reboot")) return;
    const r = (await pool.query(
      `UPDATE rmm_reboot_requests SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('pending', 'prompting', 'rebooting') RETURNING *`,
      [Number(req.params.id)])).rows[0];
    if (!r) return res.status(404).json({ error: "Keine offene Anfrage." });
    await logAudit(pool, { customerId: r.customer_id, entityType: "rmm_reboot_requests", entityName: `Agent ${r.agent_id}`, action: "reboot-cancelled", agentId: r.agent_id, actor: currentUser(req) });
    res.json({ ok: true });
  });
}

module.exports = { create, tick, ingestResult, register, promptText, OFFLINE_SQL, OPEN_PROMPT_STATUSES, WAIT_OFFLINE, WAIT_OPEN_PROMPT };
