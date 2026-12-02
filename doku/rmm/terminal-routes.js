// Live-Terminal (Masterplan Kap. 86 Interactive Mode, 78 Rechte je Shell, 30 Audit).
//
//   Browser  POST /api/agents/:id/terminal        Sitzung öffnen (Recht je Shell + Richtlinie terminalEnabled)
//            POST /api/terminal/:sid/input        eine Zeile senden (wird protokolliert)
//            GET  /api/terminal/:sid/output       neue Ausgabe (Long-Poll)
//            POST /api/terminal/:sid/close
//   Agent    GET  /api/agent/v1/terminal/:sid/input   (Long-Poll, Agent-Credential)
//            POST /api/agent/v1/terminal/:sid/output
//            POST /api/agent/v1/terminal/:sid/closed
//
// Eine Sitzung gehört genau einem Benutzer und genau einem Agenten. Wer sie nicht geöffnet hat,
// sieht sie nicht — auch kein Administrator: fremde Terminals mitzulesen ist keine Funktion.
const crypto = require("crypto");
const hub = require("../lib/terminal-hub");
const commandQueue = require("./command-queue");
const commandGuard = require("../lib/command-guard");
const signing = require("../lib/signing");

const SID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERM = { powershell: "rmm.terminal.powershell", cmd: "rmm.terminal.cmd" };

function register(app, { pool, express, requirePermission, logAudit, currentUser, requireAgent }) {
  const small = express.json({ limit: "16kb" });
  const output = express.json({ limit: "512kb" });

  async function closeSession(s, reason, actor) {
    if (!hub.close(s, reason)) return;
    const row = (await pool.query(
      `UPDATE rmm_terminal_sessions SET closed_at = now(), close_reason = $2 WHERE id = $1 AND closed_at IS NULL
       RETURNING customer_id, agent_id, shell`, [s.id, reason])).rows[0];
    if (row) {
      await logAudit(pool, {
        customerId: row.customer_id, entityType: "rmm_terminal_sessions", entityName: row.shell, action: "terminal-closed",
        agentId: row.agent_id, detail: reason, actor,
      });
    }
  }

  // Sitzungen, die niemand mehr benutzt, schließen — und den Agenten damit freigeben.
  setInterval(() => {
    for (const id of hub.sweep()) {
      pool.query(`UPDATE rmm_terminal_sessions SET closed_at = now(), close_reason = '15 Minuten ohne Aktivität' WHERE id = $1 AND closed_at IS NULL`, [id])
        .catch(() => {});
    }
  }, 60 * 1000).unref();

  // Audit C8: die Sitzung hängt an der Authentik-Kennung (X-Authentik-Uid), nicht nur an Mail/Name —
  // zwei Konten mit gleicher Mail (oder Name = Mail eines anderen) teilen sich so kein Terminal.
  // Und jede Ein-/Ausgabe verlangt weiter das Recht der Shell: ein entzogenes Recht beendet den Zugriff.
  const ownerUid = (req) => String(req.get("X-Authentik-Uid") || "");
  const own = (req, res) => {
    if (!SID.test(req.params.sid)) { res.status(404).json({ error: "Sitzung nicht gefunden." }); return null; }
    const s = hub.get(req.params.sid);
    if (!s || s.openedBy !== currentUser(req) || (s.openedByUid || "") !== ownerUid(req)) { res.status(404).json({ error: "Sitzung nicht gefunden." }); return null; }
    if (!requirePermission(req, res, PERM[s.shell] || PERM.powershell)) return null;
    return s;
  };

  app.post("/api/agents/:id/terminal", small, async (req, res) => {
    const shell = req.body?.shell === "cmd" ? "cmd" : "powershell";
    if (!requirePermission(req, res, PERM[shell])) return;
    const agentId = Number(req.params.id);
    const agent = Number.isInteger(agentId) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [agentId])).rows[0] : null;
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const sid = crypto.randomUUID();
    // Signierte Befehle (Paket H2): die Sitzungsöffnung ist signaturpflichtig (die Eingaben danach laufen
    // über den Server — bekannte Grenze von Format v1).
    const out = await commandQueue.enqueue(pool, {
      agent, type: "TERMINAL_OPEN", params: { sessionId: sid, shell }, createdBy: currentUser(req), logAudit,
      auditDetail: `Live-Terminal (${shell}) geöffnet`, signing: signing.contextFrom(req, currentUser),
    });
    if (out.error) return res.status(409).json({ error: out.error });
    await pool.query(
      `INSERT INTO rmm_terminal_sessions (id, agent_id, customer_id, shell, opened_by) VALUES ($1, $2, $3, $4, $5)`,
      [sid, agent.id, agent.customer_id, shell, currentUser(req)]);
    hub.create(sid, { agentId: agent.id, openedBy: currentUser(req), openedByUid: ownerUid(req), shell });
    // Wartet auf die Signatur: die Sitzung steht, der Agent bekommt TERMINAL_OPEN erst nach der Signatur.
    if (out.awaitingSignature) return res.status(202).json(signing.awaitingResponse(out, { sessionId: sid }));
    // Bedenkzeit (Server): die Sitzung steht, der Agent öffnet sie erst nach Ablauf. Die 15 Minuten
    // Inaktivität zählen erst ab der Freigabe — sonst schlösse eine lange Bedenkzeit die Sitzung,
    // bevor der Agent sie überhaupt öffnet.
    if (out.held) {
      const s = hub.get(sid);
      if (s) s.lastActivity = Math.max(s.lastActivity, new Date(out.holdUntil).getTime());
      return res.status(202).json({ sessionId: sid, held: true, holdId: out.holdId, holdUntil: out.holdUntil, message: out.message });
    }
    res.json({ sessionId: sid, ...(out.signatureNotice ? { signatureNotice: out.signatureNotice } : {}) });
  });

  app.post("/api/terminal/:sid/input", small, async (req, res) => {
    const s = own(req, res);
    if (!s) return;
    const text = String(req.body?.text ?? "");
    if (text.length > 8000 || /\u0000/.test(text)) return res.status(400).json({ error: "Eingabe zu lang oder ungültig." });
    if (!hub.pushInput(s, text)) return res.status(409).json({ error: s.closed ? "Die Sitzung ist beendet." : "Zu viele wartende Eingaben." });
    // Kap. 30: jede Eingabe nachvollziehbar. In einer eigenen Tabelle statt im allgemeinen Audit —
    // ein Terminal erzeugt Dutzende Zeilen, die dort alles andere verdrängen würden.
    await pool.query(`INSERT INTO rmm_terminal_input (session_id, text) VALUES ($1, $2)`, [s.id, text.slice(0, 8000)]);
    res.json({ ok: true });
  });

  app.get("/api/terminal/:sid/output", async (req, res) => {
    const s = own(req, res);
    if (!s) return;
    const after = Math.max(0, parseInt(req.query.after, 10) || 0);
    const wait = Math.min(25, Math.max(0, parseInt(req.query.wait, 10) || 0)) * 1000;
    res.json(await hub.takeOutput(s, after, wait));
  });

  app.post("/api/terminal/:sid/close", async (req, res) => {
    const s = own(req, res);
    if (!s) return;
    await closeSession(s, "vom Benutzer beendet", currentUser(req));
    res.json({ ok: true });
  });

  // Letzte Sitzungen eines Agenten mit ihren Eingaben — für die Nachschau (nur Admins mit beiden
  // Terminal-Rechten, also wer auch selbst eines öffnen dürfte).
  app.get("/api/agents/:id/terminal-sessions", async (req, res) => {
    if (!requirePermission(req, res, "rmm.terminal.powershell")) return;
    const { rows } = await pool.query(
      `SELECT s.*, (SELECT json_agg(json_build_object('at', i.at, 'text', i.text) ORDER BY i.at)
                      FROM rmm_terminal_input i WHERE i.session_id = s.id) AS input
         FROM rmm_terminal_sessions s WHERE s.agent_id = $1 ORDER BY s.opened_at DESC LIMIT 10`,
      [Number(req.params.id) || 0]);
    res.json({ items: rows });
  });

  // --- Agentenseite ---------------------------------------------------------------------------

  // Review M2: Notaus („alles" oder „nur Skripte") und Quarantäne beenden offene Sitzungen — der
  // Agent bekommt closed: true und schließt seine Shell, die Sitzung ist mit Grund geschlossen.
  const agentSession = async (req, res, agent) => {
    if (!SID.test(req.params.sid)) { res.status(404).json({ error: "Unbekannte Sitzung." }); return null; }
    const s = hub.get(req.params.sid);
    // Fremde Sitzung oder nach einem Neustart von doku verloren: der Agent beendet seine Shell.
    if (!s || s.agentId !== agent.id) { res.json({ lines: [], closed: true }); return null; }
    const stop = await commandGuard.channelStop(pool, agent, { terminal: true });
    if (stop) {
      await closeSession(s, stop, "system");
      res.json({ lines: [], ok: false, closed: true, reason: stop });
      return null;
    }
    return s;
  };

  app.get("/api/agent/v1/terminal/:sid/input", requireAgent(async (req, res, agent) => {
    const s = await agentSession(req, res, agent);
    if (!s) return;
    const wait = Math.min(25, Math.max(0, parseInt(req.query.wait, 10) || 0)) * 1000;
    res.json(await hub.takeInput(s, wait));
  }, { bucket: "terminal", limit: 600 }));

  app.post("/api/agent/v1/terminal/:sid/output", output, requireAgent(async (req, res, agent) => {
    const s = await agentSession(req, res, agent);
    if (!s) return;
    hub.pushOutput(s, String(req.body?.text || "").slice(0, 256 * 1024));
    res.json({ ok: true, closed: s.closed });
  }, { bucket: "terminal", limit: 600 }));

  app.post("/api/agent/v1/terminal/:sid/closed", small, requireAgent(async (req, res, agent) => {
    if (!SID.test(req.params.sid)) return res.status(404).json({ error: "Unbekannte Sitzung." });
    const s = hub.get(req.params.sid);
    if (!s || s.agentId !== agent.id) return res.json({ ok: true });
    await closeSession(s, String(req.body?.reason || "Shell beendet").slice(0, 200), "agent");
    res.json({ ok: true });
  }, { bucket: "terminal", limit: 600 }));
}

module.exports = { register };
