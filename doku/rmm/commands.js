// RMM: Befehle an Agenten, Agent-Versionen, Quarantäne, eingegangenes Inventar
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const commandState = require("./command-state");
const commandBus = require("../lib/command-bus");
const commandQueue = require("./command-queue");
const signing = require("../lib/signing");
const enrollGuard = require("../lib/enroll-guard");
const policyStore = require("./policy-store");
const policies = require("./policies");
const featureFlags = require("../feature-flags");
const rateLimit = require("../rate-limit");
const commandSource = require("../lib/rmm-api").commandSource;
const { scopeOf, requireUnrestricted } = require("../lib/rmm-scope");

module.exports = function register(app, deps) {
  const { currentUser, hasPermission, logAudit, pool, requirePermission, revokeRemoteForLock } = deps;
  // Erst weiter unten in server.js angelegt: beim Aufruf über deps auflösen.
  const buildWindowsImportPreview = (...args) => deps.buildWindowsImportPreview(...args);

  // --- Befehle an Agenten (Kap. 18/19, 103, 162) -----------------------------------------------
  //
  // Ein Befehl entsteht nur hier: mit SSO-Nutzer, geprüftem Recht je Typ, Parametern aus dem
  // Katalog und einem Ablauf. Der Agent holt ihn sich beim nächsten Poll.

  app.post("/api/agents/:id/commands", rateLimit.perUser(30, "commands", currentUser), async (req, res) => {
    const type = String(req.body?.type || "");
    const def = Object.prototype.hasOwnProperty.call(commandState.COMMAND_TYPES, type) ? commandState.COMMAND_TYPES[type] : null;
    if (!def) return res.status(400).json({ error: "Unbekannter Befehlstyp." });
    // Skripte laufen über ihre eigene Route (scripts-routes.js): nur dort werden Version, Hash und
    // geheime Parameter geprüft.
    if (def.dedicatedRoute) return res.status(400).json({ error: "Dieser Befehl hat eine eigene Oberfläche (Skriptbibliothek, Softwarekatalog, Dateien, Terminal, Fernsteuerung, Netzwerk) und lässt sich hier nicht direkt anlegen." });
    if (!requirePermission(req, res, def.permission)) return;
    const paramError = commandState.validateParams(type, req.body?.params);
    if (paramError) return res.status(400).json({ error: paramError });

    const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id])).rows[0];
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden" });
    if (agent.status !== "active") return res.status(409).json({ error: commandQueue.agentStatusSentence(agent) });
    if (!agent.service_mode && type !== "RUN_INVENTORY" && type !== "RUN_METRICS") {
      return res.status(409).json({ error: "Dieser Agent läuft nur als geplante Aufgabe — für diesen Befehl ist der Dienst-Modus nötig." });
    }
    if (def.minAgent && commandState.compareVersions(agent.agent_version || "0.0.0", def.minAgent) < 0) {
      return res.status(409).json({
        error: `Dieser Agent (Version ${agent.agent_version || "unbekannt"}) kennt „${def.label}" noch nicht — nötig ist ${def.minAgent} oder neuer.`,
      });
    }
    // Feature Flag (Kap. 154): der Neustart ist standardmäßig aus und wird je Kunde, Standort oder
    // Gerät freigeschaltet. Zusätzlich zum Recht — beides muss stimmen. Welcher Typ an welchem Flag
    // hängt, steht seit dem Agent-Ausbau im Katalog (def.flag), nicht mehr hier.
    const flagFor = def.flag;
    if (flagFor) {
      const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
      if (!(await featureFlags.isEnabled(pool, flagFor, ctx))) {
        await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
          action: "denied", detail: `${type}: Funktion ${flagFor} für dieses Gerät nicht freigeschaltet`, actor: currentUser(req), result: "denied" });
        return res.status(403).json({ error: featureFlags.offSentence(flagFor) });
      }
    }
    // Geräterichtlinie (Kap. 109/110): zweite, vom Nutzerrecht unabhängige Ebene. Skripte, Dateien,
    // Registry sind je Richtlinie aus, bis sie jemand für diesen Kunden/Standort/dieses Gerät
    // einschaltet. Der Agent prüft dasselbe noch einmal (CommandRunner.cs) — beide Seiten müssen
    // zustimmen.
    if (def.capability) {
      const eff = await policyStore.effectiveForAgent(pool, agent);
      const v = eff.values[def.capability];
      if (!policies.allows(eff.values, def.capability, def.capabilityLevel)) {
        await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
          action: "denied", detail: `${type}: Richtlinie ${def.capability}=${JSON.stringify(v)} (${eff.sources[def.capability]?.label || policies.DEFAULT_LABEL})`,
          actor: currentUser(req), result: "denied" });
        return res.status(403).json({
          error: `Die Richtlinie dieses Geräts erlaubt das nicht (${def.capability}, gesetzt durch: ${eff.sources[def.capability]?.label || policies.DEFAULT_LABEL}).`,
          policy: def.capability,
        });
      }
    }
    // Anlegen über dieselbe Stelle wie alle anderen Wege (command-queue.enqueue): Neustart-Bremse
    // unter Advisory-Lock, Ablauf nach Zeitlimit, Audit, Bedenkzeit (lib/rmm-hold.js) — eine
    // Implementierung statt zweier (Review Welle 3). Die Prüfungen oben bleiben für die
    // ausführlichen Meldungen und die „denied"-Einträge im Verlauf.
    const params = req.body?.params && typeof req.body.params === "object" ? req.body.params : {};
    // source 'api' nur über die öffentliche API (lib/rmm-api.js); Bedenkzeit gilt dort genauso.
    // Signierte Befehle (Paket H2): mit dem Signier-Kontext des Browsers (lib/signing.js contextFrom).
    const out = await commandQueue.enqueue(pool, { agent, type, params, createdBy: currentUser(req), logAudit, source: commandSource(req), signing: signing.contextFrom(req, currentUser) });
    if (out.error) return res.status(/Neustarts/.test(out.error) ? 429 : 409).json({ error: out.error });
    // Wartet auf die Signatur des Technikers: 202 mit Nutzlast; die Oberfläche (public/rmm-signing-ui.js)
    // signiert und schickt POST /api/commands/:id/signature — erst dann ist der Befehl zustellbar.
    if (out.awaitingSignature) return res.status(202).json(signing.awaitingResponse(out, { id: out.id, expiresAt: out.expiresAt }));
    if (out.held) {
      const { notice, ...held } = out;
      return res.status(202).json({ ...(await commandForClient(out.id)), ...held });
    }
    const signatureNotice = out.signatureNotice ? { signatureNotice: out.signatureNotice } : {};

    // wait (Sekunden, max 30): für die Werkzeuge der Geräteansicht. Der Techniker klickt „Dienste"
    // und will die Liste sehen, nicht eine Befehls-ID. Kommt in der Zeit nichts, liefert die Antwort
    // den aktuellen Zustand, und die Oberfläche fragt über GET /api/commands/:id weiter.
    const wait = Math.min(30, Math.max(0, parseInt(req.body?.wait, 10) || 0));
    if (wait > 0) {
      await commandBus.waitForCommand(out.id, wait * 1000);
      return res.json({ ...(await commandForClient(out.id)), ...signatureNotice });
    }
    res.json({ id: out.id, expiresAt: out.expiresAt, ...signatureNotice });
  });


  // Ein Befehl mit Ergebnis, so wie ihn die Oberfläche braucht.
  async function commandForClient(id) {
    const { rows } = await pool.query(
      `SELECT c.id, c.agent_id, c.type, c.params, c.status, c.created_by, c.created_at, c.expires_at, c.delivered_at, c.finished_at,
            c.exit_code, c.output, c.result, h.hold_until,
            c.signature_required, c.signature_mode, c.signature_state, c.signature_kid, c.signed_by
       FROM rmm_commands c LEFT JOIN rmm_holds h ON h.command_id = c.id AND h.status = 'waiting' WHERE c.id = $1`,
      [id]
    );
    if (!rows[0]) return null;
    // Signatur (Paket H2): signiert von/Schlüssel und das Ergebnis des Geräts als Wort (ab „warnen").
    await signing.decorate(pool, rows);
    const { signature_required: _r, signature_mode: _m, signature_state: _s, signature_kid: _k, signed_by: _b, ...c } = rows[0];
    return { ...c, expiresAt: c.expires_at, held: c.status === "held", done: ["success", "failed", "warning", "expired", "cancelled"].includes(c.status) };
  }

  // Nachfragen, ob ein Befehl fertig ist (Oberfläche, nachdem `wait` abgelaufen war). Mit
  // ?wait=N wartet auch diese Route bis zu N Sekunden auf das Ergebnis.
  app.get("/api/commands/:id", async (req, res) => {
    if (!/^[0-9a-f-]{8,64}$/i.test(req.params.id)) return res.status(404).json({ error: "Befehl nicht gefunden." });
    if (!requirePermission(req, res, "rmm.view")) return;
    let c = await commandForClient(req.params.id);
    if (!c) return res.status(404).json({ error: "Befehl nicht gefunden." });
    // Das Ergebnis (Prozessliste mit Befehlszeilen, Ereignistexte, Skriptausgabe) sieht nur, wer den
    // Befehl auch hätte anlegen dürfen (Review 2026-09-23, Befund 3) — rmm.view hat jeder.
    const def = commandState.commandDef(c.type);
    if (def && !requirePermission(req, res, def.permission)) return;
    const wait = Math.min(30, Math.max(0, parseInt(req.query.wait, 10) || 0));
    if (!c.done && wait > 0) {
      await commandBus.waitForCommand(c.id, wait * 1000);
      c = await commandForClient(c.id);
    }
    res.json(c);
  });

  app.get("/api/agents/:id/commands", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return; // AP-9
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const agentRow = (await pool.query(`SELECT agent_version FROM rmm_agents WHERE id = $1`, [req.params.id])).rows[0];
    const { rows } = await pool.query(
      `SELECT c.id, c.type, c.params, c.status, c.created_by, c.created_at, c.expires_at, c.delivered_at, c.finished_at, c.exit_code, c.output,
            h.hold_until, c.signature_required, c.signature_mode, c.signature_state, c.signature_kid, c.signed_by
       FROM rmm_commands c LEFT JOIN rmm_holds h ON h.command_id = c.id AND h.status = 'waiting'
      WHERE c.agent_id = $1 ORDER BY c.created_at DESC LIMIT $2`,
      [req.params.id, limit]
    );
    // Signatur (Paket H2): signiert von/Schlüssel und das Ergebnis des Geräts als Wort (ab „warnen").
    await signing.decorate(pool, rows);
    // Ausgaben nur für Typen, die der Nutzer selbst anlegen dürfte (siehe GET /api/commands/:id).
    for (const r of rows) {
      const def = commandState.commandDef(r.type);
      if (def && !hasPermission(req, def.permission)) r.output = r.output ? "(Ausgabe nur mit dem Recht für diesen Befehl sichtbar)" : "";
      // Audit C8: die Sitzungskennung eines Live-Terminals braucht niemand aus der Liste (die
      // Oberfläche bekommt sie beim Öffnen) — nicht an jeden mit rmm.view herausgeben.
      if (r.type === "TERMINAL_OPEN" && r.params && r.params.sessionId) r.params = { ...r.params, sessionId: undefined };
      for (const k of ["signature_required", "signature_mode", "signature_state", "signature_kid", "signed_by"]) delete r[k];
    }
    res.json({ items: rows, types: commandState.publicCatalog(), features: commandState.agentFeatures(agentRow?.agent_version) });
  });

  // POST /api/commands/:id/cancel steht seit Agent 2.7 in agent-lifecycle.js: wartende Befehle wie
  // bisher sofort, zugestellte und laufende über CANCEL_COMMAND an den Agenten.

  // Kompatibilitätsmatrix (Kap. 153) — eine Zeile, vom Betreiber gepflegt.
  app.get("/api/rmm/agent-versions", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return; // AP-9
    const { rows } = await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`);
    res.json(rows[0]);
  });

  app.put("/api/rmm/agent-versions", async (req, res) => {
    if (!requirePermission(req, res, "rmm.versions.edit")) return;
    requireUnrestricted(scopeOf(req)); // Matrix gilt für alle Kunden
    const v = (x) => String(x || "").trim().slice(0, 20);
    const body = { current: v(req.body?.current_version), recommended: v(req.body?.recommended_version), minimum: v(req.body?.minimum_version) };
    for (const [k, val] of Object.entries(body)) {
      if (val && !/^\d+\.\d+\.\d+$/.test(val)) return res.status(400).json({ error: `Version ${k} muss wie 1.2.3 aussehen.` });
    }
    if (!body.minimum) return res.status(400).json({ error: "Mindestversion ist Pflicht." });
    const { rows } = await pool.query(
      `UPDATE rmm_agent_versions SET current_version = $1, recommended_version = $2, minimum_version = $3,
            updated_by = $4, updated_at = now() WHERE id = 1 RETURNING *`,
      [body.current, body.recommended, body.minimum, currentUser(req)]
    );
    await logAudit(pool, {
      entityType: "rmm_agent_versions", entityName: "Matrix", action: "updated",
      detail: `current=${body.current || "–"} recommended=${body.recommended || "–"} minimum=${body.minimum}`,
      actor: currentUser(req),
    });
    res.json(rows[0]);
  });


  // Quarantäne (Kap. 116): das Gerät meldet weiter (Heartbeat, Messwerte, Inventar), bekommt aber
  // keine Befehle mehr. Für "das kommt mir komisch vor" — ohne gleich das Credential zu verbrennen.
  app.post("/api/agents/:id/quarantine", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.quarantine")) return;
    const on = req.body?.quarantined !== false;
    // P0-5: wartet der Agent auf Freigabe, ist „Quarantäne aufheben" die Freigabe — mit Verknüpfung
    // des vermuteten Geräts und Onboarding beim nächsten Heartbeat (lib/enroll-guard.js).
    if (!on) {
      const out = await enrollGuard.approveAgents(pool, [Number(req.params.id)], { actor: currentUser(req), logAudit });
      if (out.approved.length) return res.status(204).end();
    }
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET status = $1
      WHERE id = $2 AND status IN ('active', 'quarantined') AND status <> $1
      RETURNING customer_id, hostname, general_device_id`,
      [on ? "quarantined" : "active", req.params.id]
    );
    if (rows.length === 0) return res.status(409).json({ error: "Agent nicht gefunden oder Zustand unverändert." });
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_agents", entityName: rows[0].hostname,
      action: on ? "quarantined" : "unquarantined", agentId: Number(req.params.id),
      deviceId: rows[0].general_device_id || undefined,
      detail: on ? "Agent in Quarantäne: meldet weiter, führt nichts mehr aus" : "Quarantäne aufgehoben",
      actor: currentUser(req),
    });
    if (on) {
      revokeRemoteForLock({ scope: "agent", id: Number(req.params.id), level: "all", reason: "quarantaene", actor: currentUser(req) },
        { customerId: rows[0].customer_id, agentId: Number(req.params.id), deviceId: rows[0].general_device_id || undefined, entityName: rows[0].hostname });
    }
    res.status(204).end();
  });

  // --- Eingegangenes Inventar ------------------------------------------------------------------

  app.get("/api/customers/:id/inventory-uploads", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.source_host, u.collector_version, u.status, u.received_at,
            u.reviewed_at, u.reviewed_by, COALESCE(l.name, '') AS location_name,
            jsonb_array_length(COALESCE(u.payload->'users', '[]'::jsonb))     AS n_users,
            jsonb_array_length(COALESCE(u.payload->'computers', '[]'::jsonb)) AS n_computers,
            jsonb_array_length(COALESCE(u.payload->'vms', '[]'::jsonb))       AS n_vms,
            jsonb_array_length(COALESCE(u.payload->'printers', '[]'::jsonb))  AS n_printers
       FROM rmm_inventory_uploads u
       LEFT JOIN locations l ON l.id = u.location_id
      WHERE u.customer_id = $1 AND u.status = 'pending'
      ORDER BY u.received_at DESC
      LIMIT 50`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  // Dasselbe Review wie beim Hochladen einer Datei — nur dass die Daten schon dastehen.
  app.post("/api/customers/:id/inventory-uploads/:uploadId/preview", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT payload FROM rmm_inventory_uploads WHERE id = $1 AND customer_id = $2`,
      [req.params.uploadId, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Eingang nicht gefunden" });
    try {
      res.json(await buildWindowsImportPreview(req.params.id, Buffer.from(JSON.stringify(rows[0].payload), "utf8")));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/inventory-uploads/:id/status", async (req, res) => {
    // Befund 6, geprüft und bewusst NICHT verschärft: diese Route übernimmt nichts in die
    // Dokumentation. Sie hakt einen Eingang im Korb ab (geprüft/verworfen) — das eigentliche
    // Übernehmen läuft über die Import-Commit-Routen, die ihre eigenen Prüfungen haben. Ein
    // zusätzliches RMM-Recht würde hier nur den Arbeitsablauf eines normalen Doku-Schreibers
    // blockieren, ohne Daten zu schützen. Die globale Schreibsperre reicht.
    const status = req.body?.status === "discarded" ? "discarded" : "reviewed";
    const { rows } = await pool.query(
      `UPDATE rmm_inventory_uploads SET status = $1, reviewed_at = now(), reviewed_by = $2
      WHERE id = $3 AND status = 'pending' RETURNING customer_id, source_host`,
      [status, currentUser(req), req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden oder bereits bearbeitet." });
    await logAudit(pool, {
      customerId: rows[0].customer_id,
      entityType: "rmm_inventory_uploads",
      entityName: rows[0].source_host,
      action: status === "discarded" ? "discarded" : "reviewed",
      detail: status === "discarded" ? "Eingegangenes Inventar verworfen" : "Eingegangenes Inventar als geprüft markiert",
      actor: currentUser(req),
    });
    res.status(204).end();
  });


  return { commandForClient };
};
