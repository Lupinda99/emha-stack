// Agent 2.7 „Betriebsfestigkeit" auf der Serverseite (Tiefen-Audit A8, P1-8):
//
//   1. Befehl abbrechen — POST /api/commands/:id/cancel
//      Wartend (queued): wie bisher sofort 'cancelled'. Zugestellt oder laufend: an einen Agenten ab
//      2.7 geht CANCEL_COMMAND; er beendet den Prozessbaum (Job-Objekt) und meldet den Zielbefehl
//      selbst als 'cancelled'. Ältere Agenten können das nicht — dann bleibt es bei der bisherigen
//      Antwort „läuft schon". CANCEL_COMMAND wird auch bei Notaus zugestellt
//      (command-state.js KILL_SWITCH_EXEMPT, agent-api.js).
//   2. Agent deinstallieren — POST /api/agents/:id/uninstall
//      Eigenes Recht rmm.agent.uninstall, Bestätigung mit dem Rechnernamen (der Agent prüft ihn
//      noch einmal gegen seinen eigenen). Der Agent plant die Deinstallation entkoppelt über eine
//      geplante Aufgabe, meldet das Endergebnis und meldet sich danach ab (deregister).
//
// Rückwärtskompatibel: beide Befehlstypen haben minAgent 2.7.0; command-queue.refusal() lehnt ältere
// Agenten ab, bevor irgendetwas eingereiht wird. Eine Migration braucht es nicht — Typ und Status
// sind TEXT, die Zustandsübergänge stehen in command-state.js.
const commandState = require("./command-state");
const commandQueue = require("./command-queue");
const rmmHold = require("../lib/rmm-hold");

function ok(status, body) {
  return { status, body };
}

// --- 1. Abbrechen ---------------------------------------------------------------------------

// cmd: Zeile aus rmm_commands (mit hostname); agent: Zeile aus rmm_agents.
async function requestCancel(db, { cmd, agent, user, logAudit }) {
  if (!cmd) return ok(404, { error: "Befehl nicht gefunden." });
  // Fernsteuerung trennen (REMOTE_RESET) nimmt nur Zugriff weg; abbrechen könnte gerade der
  // Techniker, dessen Rechte eben entzogen wurden (Review 2026-10-01).
  if (cmd.type === "REMOTE_RESET") return ok(409, { error: "Das Trennen der Fernsteuerung lässt sich nicht abbrechen." });
  // Bedenkzeit: ein gehaltener Befehl wird mit seinem Antrag abgebrochen (lib/rmm-hold.js) — er
  // war nie beim Agenten. Das Recht (das des Befehlstyps) hat die Route schon geprüft.
  if (cmd.status === "held") {
    const hold = (await db.query(`SELECT id FROM rmm_holds WHERE command_id = $1 AND status = 'waiting'`, [cmd.id])).rows[0];
    if (hold) {
      const out = await rmmHold.cancelHold(db, hold.id, { user, logAudit });
      return out.status === 200 ? ok(204, null) : ok(out.status, out.body);
    }
    // Antrag schon freigegeben, Befehl aber noch nicht umgestellt: gleich noch einmal ansehen.
    cmd = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [cmd.id])).rows[0];
  }
  // Signierte Befehle (Paket H2): ein Befehl, der noch auf die Signatur wartet, war nie beim Agenten —
  // abbrechen wie einen wartenden (die Oberfläche tut das, wenn das Signieren abgebrochen wird).
  if (cmd.status === "queued" || cmd.status === "awaiting_signature") {
    const { rows } = await db.query(
      `UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), signature_payload = NULL, secret_params = ''
        WHERE id = $1 AND status IN ('queued', 'awaiting_signature') RETURNING id`,
      [cmd.id]);
    if (rows.length > 0) {
      if (logAudit) {
        await logAudit(db, {
          customerId: cmd.customer_id, entityType: "rmm_commands", entityName: cmd.hostname || agent?.hostname || "",
          action: "command-cancelled", agentId: cmd.agent_id, detail: cmd.type, actor: user,
        });
      }
      return ok(204, null);
    }
    // Inzwischen zugestellt — weiter unten wie ein zugestellter Befehl behandeln.
    cmd = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [cmd.id])).rows[0];
  }
  if (!["delivered", "running"].includes(cmd.status)) {
    return ok(409, { error: "Der Befehl ist schon abgeschlossen." });
  }
  if (cmd.type === "CANCEL_COMMAND" || cmd.type === "UNINSTALL_AGENT") {
    return ok(409, { error: cmd.type === "UNINSTALL_AGENT"
      ? "Eine eingeleitete Deinstallation lässt sich nicht mehr abbrechen."
      : "Ein Abbruch lässt sich nicht abbrechen." });
  }
  if (!agent || !commandState.agentKnows(agent.agent_version, "CANCEL_COMMAND")) {
    return ok(409, {
      error: `Nur wartende Befehle lassen sich abbrechen — dieser Agent (Version ${agent?.agent_version || "unbekannt"}) kann laufende Befehle erst ab 2.7.0 beenden.`,
    });
  }
  // Schon angefordert? Dann denselben Abbruch nennen statt einen zweiten einzureihen.
  const open = (await db.query(
    `SELECT id FROM rmm_commands
      WHERE agent_id = $1 AND type = 'CANCEL_COMMAND' AND params->>'commandId' = $2
        AND status IN ('queued', 'delivered', 'running')
      LIMIT 1`, [cmd.agent_id, String(cmd.id)])).rows[0];
  if (open) return ok(202, { cancelRequested: true, cancelCommandId: open.id, duplicate: true });

  const res = await commandQueue.enqueue(db, {
    agent, type: "CANCEL_COMMAND",
    params: { commandId: String(cmd.id), requestedBy: String(user || "").slice(0, 120) },
    createdBy: user, source: "manual", logAudit,
    auditDetail: `CANCEL_COMMAND für ${cmd.type} (${String(cmd.id).slice(0, 8)}, ${cmd.status})`,
  });
  if (res.error) return ok(409, { error: res.error });
  return ok(202, { cancelRequested: true, cancelCommandId: res.id });
}

// --- 2. Deinstallieren ------------------------------------------------------------------------

function sameHost(a, b) {
  const norm = (s) => String(s || "").trim().split(".")[0].toUpperCase();
  return norm(a).length > 0 && norm(a) === norm(b);
}

async function requestUninstall(db, { agent, confirm, user, logAudit }) {
  if (!agent) return ok(404, { error: "Agent nicht gefunden." });
  if (!sameHost(confirm, agent.hostname)) {
    return ok(400, { error: `Zur Bestätigung den Rechnernamen „${agent.hostname}" eingeben.` });
  }
  if (!commandState.agentKnows(agent.agent_version, "UNINSTALL_AGENT")) {
    return ok(409, {
      error: `Dieser Agent (Version ${agent.agent_version || "unbekannt"}) lässt sich erst ab 2.7.0 per Befehl deinstallieren. Besser zuerst auf 2.7.1 aktualisieren; sonst vor Ort als Administrator „EmhaCollector.exe --uninstall" und danach „msiexec /x {Produktcode} /qn UPGRADINGPRODUCTCODE={Produktcode}" — ein einfaches msiexec /x bricht bei Paketen bis 2.7.0 mit 1603 ab.`,
    });
  }
  const pending = (await db.query(
    `SELECT id FROM rmm_commands WHERE agent_id = $1 AND type = 'UNINSTALL_AGENT' AND status IN ('held', 'queued', 'delivered', 'running') LIMIT 1`,
    [agent.id])).rows[0];
  if (pending) return ok(409, { error: "Die Deinstallation ist bereits angefordert.", commandId: pending.id });
  if (!/^[A-Za-z0-9._-]{1,255}$/.test(String(agent.hostname || ""))) {
    return ok(409, { error: "Der gemeldete Rechnername enthält Zeichen, die sich nicht bestätigen lassen." });
  }
  const res = await commandQueue.enqueue(db, {
    agent, type: "UNINSTALL_AGENT", params: { hostname: agent.hostname },
    createdBy: user, source: "manual", logAudit,
    auditDetail: `UNINSTALL_AGENT — Agent auf ${agent.hostname} wird entfernt (Dienst, Aufgaben, Registry, Dateien), danach Abmeldung`,
  });
  if (res.error) return ok(409, { error: res.error });
  const { notice, ...body } = res;
  return ok(202, body);
}

// --- Ergebnisse (aus agent-api.js) ------------------------------------------------------------

async function ingestResult(db, agent, cur, next, { output = "", data = null, logAudit } = {}) {
  if (!logAudit || next === "running") return;
  if (cur.type === "UNINSTALL_AGENT" && next === "success") {
    await logAudit(db, {
      customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname,
      action: "uninstall-started", agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `Deinstallation läuft (Dienst und Aufgaben entfernt); die Abmeldung folgt${cur.created_by ? ` — angefordert von ${cur.created_by}` : ""}`,
      actor: "agent",
    });
  }
  if (cur.type === "CANCEL_COMMAND") {
    const outcome = data && typeof data === "object" ? String(data.outcome || "") : "";
    await logAudit(db, {
      customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
      action: "command-cancel-result", agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `Abbruch von ${String(cur.params?.commandId || "").slice(0, 8)}: ${outcome || next}${output ? ` — ${String(output).slice(0, 200)}` : ""}`,
      actor: "agent", result: next === "success" ? "ok" : "error",
    });
  }
}

// --- Routen -----------------------------------------------------------------------------------

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  app.post("/api/commands/:id/cancel", async (req, res) => {
    if (!/^[0-9a-f-]{8,64}$/i.test(req.params.id)) return res.status(404).json({ error: "Befehl nicht gefunden." });
    const cmd = (await pool.query(
      `SELECT c.*, a.hostname FROM rmm_commands c JOIN rmm_agents a ON a.id = c.agent_id WHERE c.id = $1`, [req.params.id]
    )).rows[0];
    if (!cmd) return res.status(404).json({ error: "Befehl nicht gefunden." });
    // Recht des Zielbefehls — wer ihn nicht anlegen dürfte, darf ihn auch nicht abbrechen.
    if (!requirePermission(req, res, commandState.COMMAND_TYPES[cmd.type]?.permission || "rmm.command.reboot")) return;
    const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [cmd.agent_id])).rows[0];
    const out = await requestCancel(pool, { cmd, agent, user: currentUser(req), logAudit });
    if (out.status === 204) return res.status(204).end();
    res.status(out.status).json(out.body);
  });

  app.post("/api/agents/:id/uninstall", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.uninstall")) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: "Agent nicht gefunden." });
    const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0];
    const out = await requestUninstall(pool, { agent, confirm: req.body?.confirm, user: currentUser(req), logAudit });
    res.status(out.status).json(out.body);
  });
}

module.exports = { register, requestCancel, requestUninstall, ingestResult, sameHost };
