// RMM: Agent-Download und Enrollment-Token
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const nodeCrypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { encryptField, fieldAad } = require("../crypto-fields");
const enrollGuard = require("../lib/enroll-guard");
const rateLimit = require("../rate-limit");
const agentApi = require("../agent-api");

module.exports = function register(app, deps) {
  const { currentUser, logAudit, pool, requirePermission } = deps;
  // Erst weiter unten in server.js angelegt: beim Aufruf über deps auflösen.
  const revokeRemoteForAgents = (...args) => deps.revokeRemoteForAgents(...args);
  const revokeRemoteForLock = (...args) => deps.revokeRemoteForLock(...args);

  // --- Agent-Download -------------------------------------------------------------------------
  //
  // Die Dateien werden nicht ins Image gebacken, sondern als Verzeichnis eingehängt (siehe
  // docker-compose.yml). Sonst müsste doku bei jedem Collector-Build neu gebaut und neu gestartet
  // werden — für zwei Dateien, die den Code von doku überhaupt nicht berühren.
  const AGENT_DIST_DIR = process.env.AGENT_DIST_DIR || "/app/agent-dist";
  const AGENT_FILES = {
    msi: { file: "EmhaCollector.msi", type: "application/x-msi" },
    exe: { file: "EmhaCollector.exe", type: "application/vnd.microsoft.portable-executable" },
  };

  function agentFileInfo(kind) {
    const entry = AGENT_FILES[kind];
    if (!entry) return null;
    const full = path.join(AGENT_DIST_DIR, entry.file);
    if (!fs.existsSync(full)) return null;
    const stat = fs.statSync(full);
    return { ...entry, full, size: stat.size, mtime: stat.mtime };
  }

  // Was die Oberfläche über die verfügbaren Dateien wissen muss, damit sie nicht einen Download
  // anbietet, den es gar nicht gibt. Die Prüfsumme steht mit dabei: wer eine Installationsdatei auf
  // Kundensysteme verteilt, will sie vergleichen können.
  app.get("/api/agent/info", async (req, res) => {
    // AP-9: heute ohne praktische Wirkung (jeder Angemeldete hat rmm.view), aber die Stelle muss
    // existieren, BEVOR rmm.view je eingeschränkt wird — sonst bleibt genau hier eine Lücke, die
    // niemand mehr findet. Gilt für alle sechs mit „AP-9" markierten Leserouten in dieser Datei.
    if (!requirePermission(req, res, "rmm.view")) return;
    const out = {};
    for (const kind of Object.keys(AGENT_FILES)) {
      const info = agentFileInfo(kind);
      if (!info) continue;
      out[kind] = {
        size: info.size,
        built: info.mtime.toISOString(),
        sha256: nodeCrypto.createHash("sha256").update(fs.readFileSync(info.full)).digest("hex"),
      };
    }
    // Versionsnummer der bereitgestellten Fassung: build.sh legt sie als VERSION neben die Dateien.
    let version = "";
    try { version = fs.readFileSync(path.join(AGENT_DIST_DIR, "VERSION"), "utf8").trim().slice(0, 20); } catch { /* ältere Bereitstellung ohne Datei */ }
    res.json({ files: out, version, available: Object.keys(out).length > 0 });
  });

  // Die ROHE Datei, noch mit dem Platzhalter statt einem Token. Wird vom Installationsskript
  // benutzt und ist absichtlich NICHT mehr in der Oberflaeche verlinkt: wer sie von Hand
  // installiert, bekommt einen Collector, der sich nie melden kann — genau das ist am 2026-09-16
  // passiert, weil zwei Knoepfe "MSI" hiessen und nur einer einen Token enthielt.
  app.get("/api/agent/download/:kind", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return; // AP-9
    const info = agentFileInfo(req.params.kind);
    if (!info) return res.status(404).send("Diese Datei steht derzeit nicht bereit.");
    res.type(info.type);
    res.download(info.full, info.file);
  });

  // --- Enrollment-Token verwalten (Technikerseite) ---------------------------------------------
  //
  // Der Token bestimmt, welchem Kunden und Standort sich ein Gerät zuordnet. Ihn auszustellen ist
  // damit eine Rechtevergabe und keine Kleinigkeit — deshalb admin-gebunden, und deshalb wird jede
  // Ausstellung und jeder Widerruf auditiert.

  // Liste und Ausstellen (Gültigkeit Pflicht, 1–90 Tage, Vorgabe 30): lib/enrollment-routes.js (Paket H1).
  require("../lib/enrollment-routes").register(app, {
    pool, requirePermission, rateLimit, currentUser, logAudit, encryptField, fieldAad, agentApi, enrollGuard,
    packageAvailability: (row) => deps.packageAvailability(row),
  });

  app.post("/api/enrollment-profiles/:id/revoke", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const { rows } = await pool.query(
      `UPDATE rmm_enrollment_profiles SET enabled = false, revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL RETURNING customer_id, name`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden oder bereits widerrufen." });

    await logAudit(pool, {
      customerId: rows[0].customer_id,
      entityType: "rmm_enrollment_profiles",
      entityName: rows[0].name,
      action: "revoked",
      detail: "Enrollment-Token widerrufen — bereits registrierte Agenten bleiben davon unberührt",
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  // Freigabe-Modus eines Profils umschalten (Tiefen-Audit A8, P0-5). Gilt für Agenten, die sich ab
  // jetzt registrieren; wer schon wartet, bleibt in der Freigabeliste.
  app.patch("/api/enrollment-profiles/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    if (typeof req.body?.autoApprove !== "boolean") return res.status(400).json({ error: "autoApprove (true/false) fehlt." });
    const { rows } = await pool.query(
      `UPDATE rmm_enrollment_profiles SET auto_approve = $2 WHERE id = $1 AND purpose <> 'recovery'
      RETURNING customer_id, name, auto_approve`, [Number(req.params.id) || 0, req.body.autoApprove]);
    if (!rows.length) return res.status(404).json({ error: "Nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_enrollment_profiles", entityName: rows[0].name, action: "updated",
      detail: rows[0].auto_approve ? "Neue Agenten dieses Zugangs sind ab jetzt sofort aktiv (ohne Freigabe)" : "Neue Agenten dieses Zugangs warten ab jetzt auf Freigabe",
      actor: currentUser(req),
    });
    res.json({ autoApprove: rows[0].auto_approve });
  });

  // „Token geleakt" (Tiefen-Audit A8, P0-5, Szenario 6): Zugang sperren, die seit einem Zeitpunkt
  // darüber registrierten Agenten zurück in die Freigabe-Quarantäne, ihre wartenden Befehle
  // zurückziehen. Ohne confirm nur die Vorschau. Das Credential bleibt gültig — die echten Geräte
  // melden weiter und lassen sich einzeln oder gesammelt wieder freigeben.
  app.post("/api/enrollment-profiles/:id/leaked", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.quarantine")) return;
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const profileId = Number(req.params.id);
    if (!Number.isInteger(profileId)) return res.status(404).json({ error: "Nicht gefunden." });
    const prof = (await pool.query(
      `SELECT p.id, p.name, p.customer_id, p.created_at, c.name AS customer_name
       FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id WHERE p.id = $1`, [profileId])).rows[0];
    if (!prof) return res.status(404).json({ error: "Nicht gefunden." });
    const since = req.body?.since ? new Date(req.body.since) : new Date(prof.created_at);
    if (Number.isNaN(since.getTime())) return res.status(400).json({ error: "Zeitpunkt „seit“ ist ungültig." });
    if (req.body?.confirm !== true) {
      const preview = await enrollGuard.quarantineLeaked(pool, profileId, { since, dryRun: true });
      return res.json({ preview: true, since: since.toISOString(), agents: preview.agents.length,
        hostnames: preview.agents.slice(0, 20).map((a) => a.hostname) });
    }
    const out = await enrollGuard.quarantineLeaked(pool, profileId, { since });
    const actor = currentUser(req);
    revokeRemoteForAgents(out.agents.map((a) => a.id), "quarantaene", actor);
    await logAudit(pool, {
      customerId: prof.customer_id, customerName: prof.customer_name, entityType: "rmm_enrollment_profiles", entityName: prof.name,
      action: "leaked", actor,
      detail: `Token als geleakt gemeldet: Zugang gesperrt, ${out.agents.length} seit ${since.toISOString()} registrierte Agenten zurück in die Freigabe, ${out.cancelledCommands} wartende Befehle zurückgezogen${out.runningCommands ? `; ${out.runningCommands} laufende Befehle laufen zu Ende (Abbrechen erst ab Agent 2.7)` : ""}`,
    });
    for (const a of out.agents) {
      await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "quarantined",
        agentId: a.id, deviceId: a.general_device_id || undefined, actor,
        detail: `Token „${prof.name}" geleakt — wartet wieder auf Freigabe` });
    }
    res.json({ quarantined: out.agents.length, cancelledCommands: out.cancelledCommands, runningCommands: out.runningCommands });
  });

  // Agenten sperren (einzeln und Massenwiderruf je Registrierungsprofil) samt Bedenkzeit-Weiche:
  // agent-revoke-routes.js.
  require("../agent-revoke-routes").register(app, {
    pool, requirePermission, logAudit, currentUser,
    revokeRemoteForLock: (...a) => revokeRemoteForLock(...a), revokeRemoteForAgents: (...a) => revokeRemoteForAgents(...a),
  });


  return { agentFileInfo };
};
