// Schnellaktionen am Gerät (Auftrag doku-rmm, 2026-09-29): die häufigen Befehle direkt unter dem
// Gerätekopf. Angeboten wird nur, was für DIESES Gerät und DIESE Person gerade wirklich geht —
// Recht, Agent (Zustand, Dienst-Modus, Version), Feature Flag, Richtlinie und Notaus. Für den Rest
// liefert der Server den Grund, damit die Oberfläche sagen kann, warum etwas fehlt.
//
// plan() ist rein (getestet in quick-actions.test.js); register() sammelt die Eingaben aus der
// Datenbank über dieselben Stellen, die auch beim Anlegen entscheiden (command-queue.refusal,
// command-guard.haltState, remote-routes.sessionRefusal) — keine zweite Regelsammlung.
const commandGuard = require("./command-guard");

// Reihenfolge = Reihenfolge auf dem Bildschirm. „Inventar jetzt" steht schon im Block „Agent"
// darunter und fehlt hier deshalb. `type` ist der Befehl, dessen Regeln gelten;
// `halt` die Notaus-Stufe, die ihn zusätzlich anhält („scripts" hält auch Terminal und Skripte).
const QUICK_ACTIONS = [
  { key: "remote", label: "Fernsteuerung", perm: "rmm.remote.desktop" },
  { key: "terminal", label: "Terminal", perm: "rmm.terminal.powershell", type: "TERMINAL_OPEN", halt: "scripts" },
  { key: "script", label: "Skript ausführen", perm: "rmm.script.run", type: "RUN_SCRIPT", halt: "scripts" },
  { key: "services", label: "Dienste", perm: "rmm.service.read", type: "SERVICE_LIST" },
  { key: "patchScan", label: "Nach Updates suchen", perm: "rmm.patch.scan", type: "PATCH_SCAN" },
  { key: "message", label: "Nachricht an Benutzer", perm: "rmm.user.message", type: "USER_MESSAGE" },
  { key: "reboot", label: "Neu starten", perm: "rmm.command.reboot", type: "REBOOT", danger: true },
  { key: "shutdown", label: "Herunterfahren", perm: "rmm.command.reboot", type: "SHUTDOWN", danger: true },
];

// Eingaben:
//   may(perm)       Recht der anfragenden Person
//   refusals        { TYPE: Grund|null } aus command-queue.refusal (Agent, Flag, Richtlinie)
//   halt            { all, scripts } aus command-guard.haltState
//   remote          { configured, installed, refusal } — refusal aus remote-routes.sessionRefusal
//                   (Modus Bildschirm) bzw. ein Richtlinien-Grund
// Ergebnis: [{ key, label, ok, reason, danger, installed? }]
function plan({ may = () => false, refusals = {}, halt = {}, remote = {} } = {}) {
  return QUICK_ACTIONS.map((a) => {
    const out = { key: a.key, label: a.label, ok: false, reason: "", danger: Boolean(a.danger) };
    if (!may(a.perm)) return { ...out, reason: "Dafür fehlt dir das Recht." };
    if (a.key === "remote") {
      if (!remote.configured) return { ...out, reason: "Die Fernsteuerung ist auf diesem Server nicht eingerichtet." };
      if (remote.refusal) return { ...out, reason: remote.refusal };
      return { ...out, ok: true, installed: Boolean(remote.installed) };
    }
    const why = refusals[a.type];
    if (why) return { ...out, reason: why };
    if (halt.all && !commandGuard.ALWAYS_DELIVER.includes(a.type)) {
      return { ...out, reason: "Notaus: die Befehlsauslieferung ist angehalten." };
    }
    if (a.halt === "scripts" && halt.scripts) return { ...out, reason: "Notaus: Skripte und Automatik sind angehalten." };
    return { ...out, ok: true };
  });
}

function register(app, { pool, requirePermission, hasPermission, commandQueue, policyStore, remoteRoutes, policies }) {
  app.get("/api/agents/:id/quick-actions", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = Number(req.params.id);
    const agent = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const refusals = {};
    for (const a of QUICK_ACTIONS) {
      if (a.type) refusals[a.type] = await commandQueue.refusal(pool, agent, a.type, { source: "manual", brake: false });
    }
    const halt = await commandGuard.haltState(pool, agent);
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const incidentOpen = agent.general_device_id
      ? (await pool.query(`SELECT 1 FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' LIMIT 1`, [agent.general_device_id])).rows.length > 0
      : false;
    const may = (p) => hasPermission(req, p);
    // Kundenkreis (Auftrag kke-fern): Beschränkte nur bei SCOPE_REMOTE=on.
    let remoteWhy = typeof remoteRoutes.scopeRefusal === "function" ? remoteRoutes.scopeRefusal(req) : null;
    if (!remoteWhy && eff.values.remoteConsent === "disabled") {
      remoteWhy = `Die Richtlinie sperrt die Fernsteuerung (gesetzt durch: ${eff.sources.remoteConsent?.label || policies.DEFAULT_LABEL}).`;
    } else if (!remoteWhy) {
      const r = remoteRoutes.sessionRefusal({ agent, mode: "desktop", halt, values: eff.values, incidentOpen, may });
      remoteWhy = r ? r.error : null;
    }
    res.json({
      items: plan({
        may, refusals, halt,
        remote: { configured: remoteRoutes.configured(), installed: Boolean(agent.mesh_node_id), refusal: remoteWhy },
      }),
    });
  });
}

module.exports = { QUICK_ACTIONS, plan, register };
