// Agenten sperren — einzeln und als Massenwiderruf eines Registrierungsprofils (Kap. 115, AP-8,
// Befund 1.9). Aus server.js herausgelöst (Härtung Welle 3), damit die Bedenkzeit-Weiche
// (lib/rmm-hold.js) als Route testbar ist: beim Kunden mit eingeschalteter Bedenkzeit entsteht ein
// Antrag (kind agent_revoke bzw. profile_revoke), die Sperre selbst läuft nach Ablauf über die hier
// registrierten Aktionen.
//
// Massenwiderruf: zwei Schritte, nie einer — ohne `confirm: true` antwortet die Route mit der
// Vorschau („n Agenten betroffen") und ändert nichts. Die Zustandslogik liegt in agent-api.js
// (`revokeAgentsByProfile`): Status 'revoked', wartende Befehle abbrechen, laufende auf 'expired',
// Credentials sofort ungültig.
"use strict";

const agentApi = require("./agent-api");
const rmmHold = require("../lib/rmm-hold");

function register(app, { pool, requirePermission, logAudit, currentUser, revokeRemoteForLock = () => {}, revokeRemoteForAgents = () => {} }) {
  // Die Sperre selbst. true, wenn gesperrt wurde; false, wenn der Agent fehlt oder schon gesperrt war.
  async function revokeAgentNow(agentId, actor, note = "") {
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET status = 'revoked', revoked_at = now()
        WHERE id = $1 AND status <> 'revoked' RETURNING customer_id, hostname`, [agentId]);
    if (rows.length === 0) return false;
    // Gesperrt heißt auch keine Befehle mehr — was noch wartet (auch gehalten), wird abgebrochen.
    await pool.query(
      `UPDATE rmm_commands SET status = 'cancelled', finished_at = now()
        WHERE agent_id = $1 AND status IN ('held', 'queued', 'delivered')`, [agentId]);
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_agents", entityName: rows[0].hostname, action: "revoked",
      detail: `Agent gesperrt — das Credential ist ab sofort ungültig${note}`, actor,
    });
    revokeRemoteForLock({ scope: "agent", id: Number(agentId), level: "all", reason: "gesperrt", actor },
      { customerId: rows[0].customer_id, agentId: Number(agentId), entityName: rows[0].hostname });
    return true;
  }

  async function revokeProfileNow(prof, grund, actor) {
    const result = await agentApi.revokeAgentsByProfile(pool, prof.id);
    revokeRemoteForAgents((result.agents || []).map((a) => a.id), "profil", actor);
    await logAudit(pool, {
      customerId: prof.customer_id, customerName: prof.customer_name, entityType: "rmm_enrollment_profiles",
      entityName: prof.name, action: "revoke-agents",
      detail: `${result.total} ${result.total === 1 ? "Agent" : "Agenten"} gesperrt, ${result.cancelledCommands || 0} Befehle abgebrochen — Begründung: ${grund}`,
      actor,
    });
    return result;
  }

  rmmHold.registerAction("agent_revoke", async (hold) => ((await revokeAgentNow(hold.agent_id, hold.requested_by, " (nach Ablauf der Bedenkzeit)"))
    ? {} : { error: "Agent fehlt oder ist schon gesperrt." }));
  rmmHold.registerAction("profile_revoke", async (hold) => {
    const prof = (await pool.query(
      `SELECT p.id, p.name, p.customer_id, c.name AS customer_name FROM rmm_enrollment_profiles p
         JOIN customers c ON c.id = p.customer_id WHERE p.id = $1`, [hold.profile_id])).rows[0];
    if (!prof) return { error: "Registrierungsprofil nicht mehr vorhanden." };
    const r = await revokeProfileNow(prof, `${(hold.detail && hold.detail.reason) || ""} (nach Ablauf der Bedenkzeit)`, hold.requested_by);
    return { note: `${r.total} Agenten gesperrt` };
  });

  app.post("/api/enrollment-profiles/:id/revoke-agents", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.revoke")) return;
    const profileId = Number(req.params.id);
    if (!Number.isInteger(profileId)) return res.status(404).json({ error: "Nicht gefunden." });
    const { rows: prof } = await pool.query(
      `SELECT p.id, p.name, p.customer_id, c.name AS customer_name
         FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id
        WHERE p.id = $1`, [profileId]);
    if (prof.length === 0) return res.status(404).json({ error: "Nicht gefunden." });
    if (req.body?.confirm !== true) {
      const preview = await agentApi.revokeAgentsByProfile(pool, profileId, { dryRun: true });
      return res.json({
        preview: true,
        profile: { id: prof[0].id, name: prof[0].name, customerName: prof[0].customer_name },
        agents: preview.total,
        hostnames: preview.agents.slice(0, 20).map((a) => a.hostname),
      });
    }
    // Begründung ist Pflicht: ein Massenwiderruf ohne Grund im Verlauf ist hinterher nicht einzuordnen.
    const grund = String(req.body?.reason || "").trim().slice(0, 300);
    if (!grund) return res.status(400).json({ error: "Bitte eine kurze Begründung angeben." });
    if (await rmmHold.isEnabled(pool, prof[0].customer_id)) {
      const { hold } = await rmmHold.createHold(pool, {
        kind: "profile_revoke", customerId: prof[0].customer_id, profileId, riskClass: "profile-revoke",
        requestedBy: currentUser(req), summary: `Alle Agenten des Profils „${prof[0].name}" sperren`, detail: { reason: grund },
      }, { logAudit });
      return res.status(202).json(rmmHold.heldResponse(hold));
    }
    const result = await revokeProfileNow(prof[0], grund, currentUser(req));
    res.json({ revoked: result.total, cancelledCommands: result.cancelledCommands || 0 });
  });

  app.post("/api/agents/:id/revoke", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.revoke")) return;
    const id = Number(req.params.id);
    const agent = Number.isInteger(id) ? (await pool.query(`SELECT id, customer_id, hostname, status FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!agent || agent.status === "revoked") return res.status(404).json({ error: "Nicht gefunden oder bereits gesperrt." });
    if (await rmmHold.isEnabled(pool, agent.customer_id)) {
      const waiting = (await pool.query(
        `SELECT hold_until FROM rmm_holds WHERE kind = 'agent_revoke' AND agent_id = $1 AND status = 'waiting' LIMIT 1`, [id])).rows[0];
      if (waiting) return res.status(409).json({ error: `Die Sperre ist bereits angefordert (Bedenkzeit bis ${rmmHold.berlinTime(waiting.hold_until)} Uhr).` });
      const { hold } = await rmmHold.createHold(pool, {
        kind: "agent_revoke", customerId: agent.customer_id, agentId: id, riskClass: "agent-revoke",
        requestedBy: currentUser(req), summary: `Agent ${agent.hostname} sperren`, detail: { hostname: agent.hostname },
      }, { logAudit });
      return res.status(202).json(rmmHold.heldResponse(hold));
    }
    if (!(await revokeAgentNow(id, currentUser(req)))) return res.status(404).json({ error: "Nicht gefunden oder bereits gesperrt." });
    res.status(204).end();
  });

  return { revokeAgentNow, revokeProfileNow };
}

module.exports = { register };
