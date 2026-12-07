// RMM: Agenten, Wiederanmeldungen, Verknüpfen mit Geräten
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const deviceMatch = require("../device-match");
const commandState = require("./command-state");

module.exports = function register(app, deps) {
  const { currentUser, customerNameOf, hasPermission, logAudit, pool, requirePermission } = deps;

  // --- Agenten (Technikerseite) ----------------------------------------------------------------

  app.get("/api/customers/:id/agents", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return; // AP-9
    const matrix = (await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`)).rows[0];
    const { rows } = await pool.query(
      `SELECT a.id, a.hostname, a.status, a.agent_version, a.enrolled_at, a.last_seen_at,
            a.last_heartbeat_at, a.heartbeat_state, a.service_mode, a.approval_pending_at,
            (SELECT count(*)::int FROM rmm_commands c WHERE c.agent_id = a.id AND c.status IN ('held','queued','delivered','running')) AS open_commands,
            a.general_device_id, a.machine_guid, a.smbios_uuid, a.serial,
            a.os, a.device_type, a.ip_address, a.mac_address,
            COALESCE(g.name, '') AS device_name,
            COALESCE(l.name, '') AS location_name,
            COALESCE(p.name, '') AS profile_name,
            a.link_conflict_device_id, COALESCE(cg.name, '') AS conflict_device_name
       FROM rmm_agents a
       LEFT JOIN general_devices g ON g.id = a.general_device_id
       LEFT JOIN general_devices cg ON cg.id = a.link_conflict_device_id AND a.general_device_id IS NULL
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN rmm_enrollment_profiles p ON p.id = a.profile_id
      WHERE a.customer_id = $1
      ORDER BY (a.general_device_id IS NULL) DESC, lower(a.hostname)`,
      [req.params.id]
    );
    // Befund 5: machine_guid/smbios_uuid/serial SIND die Geräteidentität. Wer sie kennt, kann sich
    // mit einem Enrollment-Token als genau dieses Gerät ausgeben (Befund 4) — sie an jeden
    // Angemeldeten auszuliefern war die halbe Miete für eine Übernahme. Sie bleiben deshalb denen
    // vorbehalten, die Agenten ohnehin Geräten zuordnen dürfen (rmm.agent.link, Admins inklusive).
    // Die Oberfläche zeigt diese drei Felder in der Agentenliste nirgends an — sie funktioniert
    // ohne sie unverändert weiter.
    const maySeeIdentity = hasPermission(req, "rmm.agent.link");
    for (const r of rows) {
      r.version_status = commandState.versionStatus(r.agent_version, matrix);
      // Was dieser Agent kann (Agent 2.7: Abbrechen laufender Befehle, Deinstallation per Befehl …).
      r.features = commandState.agentFeatures(r.agent_version);
      if (!maySeeIdentity) {
        delete r.machine_guid;
        delete r.smbios_uuid;
        delete r.serial;
      }
    }
    res.json({ items: rows, matrix });
  });

  // --- Wartende Wiederanmeldungen (Befund 4) ---------------------------------------------------
  //
  // Meldet sich eine Hardware-Identität erneut an, die gerade noch produktiv ist, tauscht die
  // Agent-API das Credential NICHT mehr still aus, sondern legt die Anmeldung als "wartet auf
  // Freigabe" ab (siehe agent-api.js und Migration 013). Hier wird sie sichtbar und entschieden.
  //
  // Ein Rechnertausch mit gleicher Hardware-Identität kommt vor — er soll also möglich bleiben,
  // nur nicht unbemerkt passieren. Deshalb eine Freigabe und keine Ablehnung als Standard.
  app.get("/api/customers/:id/agent-reenrollments", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT r.id, r.agent_id, r.hostname, r.os, r.device_type, r.ip_address, r.agent_version,
            r.requested_at, r.source_ip,
            a.hostname AS current_hostname, a.status AS agent_status, a.last_seen_at,
            a.general_device_id, COALESCE(g.name, '') AS device_name,
            COALESCE(l.name, '') AS location_name
       FROM rmm_agent_reenrollments r
       JOIN rmm_agents a ON a.id = r.agent_id
       LEFT JOIN general_devices g ON g.id = a.general_device_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE r.customer_id = $1 AND r.status = 'pending'
      ORDER BY r.requested_at DESC`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  app.post("/api/agent-reenrollments/:id/decide", async (req, res) => {
    // Dasselbe Recht wie /api/agents/:id/link: hier wird entschieden, welcher Rechner künftig als
    // dieser Agent gilt — die weitreichendere Fassung derselben Zuordnungsfrage.
    if (!requirePermission(req, res, "rmm.agent.link")) return;
    const decision = req.body?.decision === "approve" ? "approve" : req.body?.decision === "reject" ? "reject" : "";
    if (!decision) return res.status(400).json({ error: "Ungültige Entscheidung." });

    const reqRes = await pool.query(
      `SELECT * FROM rmm_agent_reenrollments WHERE id = $1 AND status = 'pending'`,
      [req.params.id]
    );
    const rr = reqRes.rows[0];
    if (!rr) return res.status(404).json({ error: "Anfrage nicht gefunden oder bereits entschieden." });
    const actor = currentUser(req);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (decision === "approve") {
        // Das bereits erzeugte Credential wandert jetzt — und erst jetzt — auf den Agenten. Der
        // anfragende Rechner hält es seit seiner Anmeldung und arbeitet ab hier von selbst weiter.
        //
        // Eine Quarantäne bleibt dabei bestehen: freigegeben wird die Wiederanmeldung, nicht das
        // Gerät. Sonst wäre dieser Knopf ein zweiter, unbeschrifteter Weg aus der Quarantäne.
        await client.query(
          `UPDATE rmm_agents
            SET credential_hash = $2, hostname = $3, machine_guid = $4, smbios_uuid = $5, serial = $6,
                agent_version = $7, os = $8, device_type = $9, ip_address = $10, mac_address = $11,
                profile_id = COALESCE($12, profile_id), location_id = COALESCE(location_id, $13),
                enrolled_at = now(),
                status = CASE WHEN status = 'quarantined' THEN 'quarantined' ELSE 'active' END
          WHERE id = $1`,
          [rr.agent_id, rr.credential_hash, rr.hostname, rr.machine_guid, rr.smbios_uuid, rr.serial,
           rr.agent_version, rr.os, rr.device_type, rr.ip_address, rr.mac_address,
           rr.profile_id, rr.location_id]
        );
        if (rr.profile_id) {
          await client.query(
            `UPDATE rmm_enrollment_profiles SET use_count = use_count + 1, last_used_at = now() WHERE id = $1`,
            [rr.profile_id]
          );
        }
      }
      await client.query(
        `UPDATE rmm_agent_reenrollments SET status = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
        [rr.id, decision === "approve" ? "approved" : "rejected", actor]
      );
      await logAudit(client, {
        customerId: rr.customer_id,
        entityType: "rmm_agents",
        entityName: rr.hostname,
        action: decision === "approve" ? "credential-rotated" : "reenroll-rejected",
        agentId: rr.agent_id,
        result: decision === "approve" ? "ok" : "denied",
        detail: decision === "approve"
          ? `Wiederanmeldung freigegeben — der Agent arbeitet ab jetzt mit dem neuen Credential (Herkunft ${rr.source_ip || "unbekannt"})`
          : `Wiederanmeldung abgelehnt — das bestehende Credential bleibt gültig (Herkunft ${rr.source_ip || "unbekannt"})`,
        actor,
      });
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    res.status(204).end();
  });

  // Einen meldenden Agenten einem dokumentierten Gerät zuordnen. Das ist die Handlung, die den Fall
  // auflöst, in dem das automatische Matching nichts Starkes gefunden hat (Kap. 52) — bewusst ein
  // Mensch und kein Automatismus, denn genau hier entscheidet sich, ob Messwerte am richtigen Gerät
  // landen.
  app.post("/api/agents/:id/link", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.link")) return;
    const deviceId = req.body?.generalDeviceId ? Number(req.body.generalDeviceId) : null;

    const agentRes = await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id]);
    if (agentRes.rows.length === 0) return res.status(404).json({ error: "Agent nicht gefunden" });
    const agent = agentRes.rows[0];

    if (deviceId !== null) {
      // Das Gerät muss demselben Kunden gehören — sonst könnte eine Zuordnung die Messwerte eines
      // Kunden an die Dokumentation eines anderen hängen.
      const devRes = await pool.query(`SELECT id, name, customer_id FROM general_devices WHERE id = $1`, [deviceId]);
      // Review W1 Nr. 5: Gerät eines Kunden außerhalb des Kreises wie ein unbekanntes (kein Existenz-Orakel).
      if (devRes.rows.length === 0 || (req.scope && !req.scope.has(devRes.rows[0].customer_id))) return res.status(404).json({ error: "Gerät nicht gefunden" });
      if (devRes.rows[0].customer_id !== agent.customer_id) {
        return res.status(400).json({ error: "Gerät gehört zu einem anderen Kunden." });
      }

      // Ein aktiver Agent je Gerät (Tiefe-Audit A8, P0-4, UNIQUE-Index aus Migration 040). Hängt dort
      // schon ein anderer aktiver Agent, wird nicht still ein zweiter danebengelegt — sonst meldet
      // der alte „offline" und der neue „online", und der Offline-Alarm öffnet und schließt sich
      // jede Minute. Stattdessen 409 mit dem Angebot „ersetzen".
      if (agent.status === "active" || agent.status === "quarantined") {
        const other = (await pool.query(
          `SELECT id, hostname, status, last_seen_at, last_heartbeat_at, agent_version FROM rmm_agents
          WHERE general_device_id = $1 AND id <> $2 AND status IN ('active', 'quarantined')`,
          [deviceId, agent.id])).rows[0];
        if (other) {
          const replaceId = Number(req.body?.replaceAgentId);
          if (req.body?.replace !== true || replaceId !== other.id) {
            return res.status(409).json({
              error: `Am Gerät „${devRes.rows[0].name}" hängt schon der aktive Agent „${other.hostname}". Ersetzen nimmt ihn außer Betrieb.`,
              conflict: {
                deviceId, deviceName: devRes.rows[0].name,
                agent: { id: other.id, hostname: other.hostname, status: other.status, lastSeenAt: other.last_heartbeat_at || other.last_seen_at, version: other.agent_version },
              },
            });
          }
          // Ersetzen nimmt einen Agenten außer Betrieb — dasselbe Recht wie /api/rmm/agents/retire.
          if (!requirePermission(req, res, "rmm.agent.revoke")) return;
          return replaceAgentOnDevice(req, res, { agent, device: devRes.rows[0], old: other });
        }
      }

      // Beim Zuordnen wandert die Identität des Agenten in die Dokumentation — ab dann erkennt auch
      // der Import dieses Gerät wieder, nicht nur der Agent. Vorhandene Werte werden dabei nicht
      // überschrieben: steht dort schon eine Seriennummer, ist die von einem früheren Lauf und
      // gehört nicht stillschweigend ersetzt.
      await pool.query(
        `UPDATE general_devices
          SET machine_guid = CASE WHEN machine_guid = '' THEN $2 ELSE machine_guid END,
              smbios_uuid  = CASE WHEN smbios_uuid  = '' THEN $3 ELSE smbios_uuid  END,
              serial       = CASE WHEN serial       = '' THEN $4 ELSE serial       END,
              last_seen_at = COALESCE($5, last_seen_at),
              last_source  = 'Collector'
        WHERE id = $1`,
        [deviceId, agent.machine_guid, agent.smbios_uuid, agent.serial, agent.last_seen_at]
      );
    }

    try {
      // Die Konfliktmarke (Dublettenliste) ist mit jeder Entscheidung erledigt.
      await pool.query(
        `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
        [deviceId, agent.id]);
    } catch (err) {
      // Wettlauf mit einer zweiten Zuordnung zwischen Prüfung und Schreiben: der Index hält.
      if (err.code === "23505" && err.constraint === "uq_agents_one_active_per_device") {
        return res.status(409).json({ error: "An diesem Gerät hängt inzwischen ein anderer aktiver Agent. Bitte neu laden." });
      }
      throw err;
    }

    await logAudit(pool, {
      customerId: agent.customer_id,
      entityType: "rmm_agents",
      entityName: agent.hostname,
      action: deviceId === null ? "unlinked" : "linked",
      detail: deviceId === null ? "Zuordnung zum Gerät aufgehoben" : "Agent einem Gerät zugeordnet",
      agentId: agent.id,
      deviceId: deviceId || agent.general_device_id || undefined,
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  // Ersetzen (P0-4): der bisherige aktive Agent des Geräts wird außer Betrieb genommen wie über
  // POST /api/rmm/agents/retire (Papierkorb, 30 Tage wiederherstellbar — dann in Quarantäne und ohne
  // Gerät, falls dort inzwischen ein anderer hängt), der neue übernimmt Gerät und Identität. Die
  // Identitätsfelder des Geräts kommen hier ausdrücklich vom NEUEN Agenten (neues Mainboard, neue
  // SMBIOS-UUID) — das ist der Unterschied zum normalen Zuordnen, das nur leere Felder füllt.
  // Alles in einer Transaktion: ein halber Tausch hinterließe ein Gerät ohne Agent oder mit zweien.
  async function replaceAgentOnDevice(req, res, { agent, device, old }) {
    const actor = currentUser(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const retired = await client.query(
        `UPDATE rmm_agents SET status = 'revoked', revoked_at = now(), retired_at = now(), retired_by = $2
        WHERE id = $1 AND status IN ('active', 'quarantined') RETURNING id`, [old.id, actor]);
      if (!retired.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Der bisherige Agent hat sich inzwischen geändert. Bitte neu laden." });
      }
      await client.query(
        `UPDATE rmm_commands SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END, finished_at = now()
        WHERE agent_id = $1 AND status IN ('held', 'queued', 'delivered', 'running')`, [old.id]);
      await client.query(
        `UPDATE rmm_agent_credentials SET valid_until = now() WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now())`, [old.id]);
      await client.query(
        `UPDATE general_devices
          SET machine_guid = CASE WHEN $2 <> '' THEN $2 ELSE machine_guid END,
              smbios_uuid  = CASE WHEN $3 <> '' THEN $3 ELSE smbios_uuid  END,
              serial       = CASE WHEN $4 <> '' THEN $4 ELSE serial       END,
              last_seen_at = COALESCE($5, last_seen_at),
              last_source  = 'Collector'
        WHERE id = $1`,
        [device.id, agent.machine_guid, agent.smbios_uuid, agent.serial, agent.last_seen_at]);
      await client.query(
        `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
        [device.id, agent.id]);
      await logAudit(client, {
        customerId: agent.customer_id, entityType: "rmm_agents", entityName: old.hostname, action: "retired",
        agentId: old.id, deviceId: device.id, actor,
        detail: `Durch Agent „${agent.hostname}" ersetzt (Papierkorb, 30 Tage wiederherstellbar) — Credential ungültig, offene Befehle abgebrochen`,
      });
      await logAudit(client, {
        customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname, action: "linked",
        agentId: agent.id, deviceId: device.id, actor,
        detail: `Agent dem Gerät „${device.name}" zugeordnet und ersetzt „${old.hostname}"; Identitätsfelder des Geräts vom neuen Agenten übernommen`,
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err.code === "23505" && err.constraint === "uq_agents_one_active_per_device") {
        return res.status(409).json({ error: "An diesem Gerät hängt inzwischen ein anderer aktiver Agent. Bitte neu laden." });
      }
      throw err;
    } finally {
      client.release();
    }
    res.status(204).end();
  }

  // Ein neues Gerät aus einem gemeldeten Agenten anlegen.
  //
  // Der Gegenpart zum Zuordnen: wenn das Gerät in der Dokumentation noch gar nicht existiert, soll
  // man es nicht erst von Hand anlegen müssen, nur um den Agenten daranhängen zu können.
  //
  // Angelegt wird mit dem, was der Agent bei der Registrierung mitgeteilt hat — Name, Identität,
  // Betriebssystem, Geräteart, IP und MAC. Alles Weitere füllt der erste Inventarlauf, der wie
  // gehabt durch die Prüfstrecke geht. Passwörter, Standort-Freitext und Tags bleiben leer: das
  // sind Angaben, die ein Mensch setzt (Kap. 54).
  app.post("/api/agents/:id/create-device", async (req, res) => {
    // Befund 6: diese Route setzt am Ende dasselbe rmm_agents.general_device_id wie die
    // Schwesterroute /link — sie entscheidet also genauso darüber, an welches dokumentierte
    // Gerät die Messwerte eines Agenten gehen. Sie hing bisher nur an der globalen
    // Schreibsperre und war damit der offene Seiteneingang zu einem geprüften Recht.
    if (!requirePermission(req, res, "rmm.agent.link")) return;

    const agentRes = await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id]);
    if (agentRes.rows.length === 0) return res.status(404).json({ error: "Agent nicht gefunden" });
    const agent = agentRes.rows[0];
    if (agent.general_device_id) {
      return res.status(409).json({ error: "Dieser Agent ist bereits einem Gerät zugeordnet." });
    }

    // Bevor etwas angelegt wird: gibt es dieses Gerät vielleicht doch schon? Genau der Fall, den
    // die Identitätsfelder lösen sollen — ein zweites Mal anzulegen wäre der Duplikatfehler, nur
    // von Hand ausgelöst.
    const candidates = await pool.query(
      `SELECT id, name, mac_adresse, machine_guid, smbios_uuid, serial, ad_object_guid
       FROM general_devices WHERE customer_id = $1`,
      [agent.customer_id]
    );
    const hit = deviceMatch.matchExisting(
      {
        name: agent.hostname,
        mac_adresse: agent.mac_address,
        machine_guid: agent.machine_guid,
        smbios_uuid: agent.smbios_uuid,
        serial: agent.serial,
      },
      candidates.rows
    );
    if (hit && deviceMatch.IDENTITY_FIELDS.includes(hit.reason)) {
      return res.status(409).json({
        error: `Dieses Gerät gibt es schon: „${hit.row.name}". Bitte dorthin zuordnen statt neu anzulegen.`,
        existingDeviceId: hit.row.id,
      });
    }

    const actor = currentUser(req);
    const { rows } = await pool.query(
      `INSERT INTO general_devices
       (customer_id, location_id, name, geraetetyp, ip_adresse, mac_adresse, os,
        machine_guid, smbios_uuid, serial, last_seen_at, last_source, created_by, bemerkungen)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Collector',$12,$13)
     RETURNING id, name`,
      [
        agent.customer_id, agent.location_id, agent.hostname, agent.device_type,
        agent.ip_address, agent.mac_address, agent.os,
        agent.machine_guid, agent.smbios_uuid, agent.serial,
        agent.last_seen_at, actor,
        "Vom Agenten angelegt",
      ]
    );
    const device = rows[0];

    await pool.query(`UPDATE rmm_agents SET general_device_id = $1 WHERE id = $2`, [device.id, agent.id]);

    const customerName = await customerNameOf(agent.customer_id);
    await logAudit(pool, {
      customerId: agent.customer_id,
      customerName,
      entityType: "general_devices",
      entityName: device.name,
      action: "created",
      detail: "Aus einem gemeldeten Agenten angelegt",
      actor,
      deviceId: device.id,
      recordTable: "general_devices",
      recordId: device.id,
    });

    res.json({ id: device.id, name: device.name });
  });


  // --- Feature Flags (Kap. 154): flag-routes.js, registriert weiter unten ----------------------

  // Mehrere Agenten auf einmal (Massen-Quarantäne, Profil widerrufen, Abmeldung durch den Agenten).
  function revokeRemoteForAgents(ids, reason, actor = "system") {
    for (const id of [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]) {
      revokeRemoteForLock({ scope: "agent", id, level: "all", reason, actor }, { agentId: id, entityName: `Agent ${id}` });
    }
  }

  // Laufende Fernsteuerungs-Rechte entziehen, wenn ein Notaus umgelegt oder ein Agent in Quarantäne
  // gestellt wird (lib/mesh-users.js revokeForLock). Im Hintergrund: MeshCentral darf den Notaus nie
  // verzögern oder scheitern lassen; was MeshCentral nicht bestätigt, zieht der Aufräumlauf nach.
  function revokeRemoteForLock(opts, auditBase) {
    if (!deps.meshClient.configured() || !process.env.REMOTE_HOST) return;
    deps.meshUsers.revokeForLock(pool, deps.meshClient, opts).then((r) => {
      if (!r.requested && !r.reset) return null;
      return logAudit(pool, {
        ...auditBase, entityType: "rmm_remote_sessions", action: "remote-revoke", result: r.errors.length ? "error" : "ok", actor: opts.actor,
        detail: `Fernsteuerungs-Rechte entzogen (${opts.reason === "notaus" ? `Notaus ${opts.level === "all" ? "alles" : "Skripte und Automatik"}` : ({ gesperrt: "Agent gesperrt", vorfall: "Vorfall geöffnet", abgemeldet: "Agent abgemeldet", profil: "Registrierungsprofil widerrufen" }[opts.reason] || "Quarantäne")}): ${r.revoked} von ${r.requested} von MeshCentral bestätigt${r.reset ? `; offene Sitzungen auf ${r.reset} Gerät(en) werden getrennt` : ""}`,
      });
    }).catch((err) => console.error("Fernsteuerung entziehen:", err.message));
  }




  return { revokeRemoteForAgents, revokeRemoteForLock };
};
