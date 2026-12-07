// Vorfall-Modus: Routen (Tiefen-Audit A8, P1-1, Szenario 1). Logik und Datenbankhelfer:
// lib/incidents.js. Ausführen darf nur, wer das eigene Recht rmm.incident hat — Isolieren trennt
// ein Gerät vom Netz, das ist mehr als „Skripte ausführen". Jede Aktion verlangt eine Bestätigung
// in der Oberfläche (Vorfall öffnen: Gerätename eintippen) und landet im Audit und in der
// Zeitleiste des Vorfalls.
//
//   GET  /api/devices/:id/incident          offener Vorfall + Voraussetzungen (Banner, Dialog)
//   GET  /api/rmm/incidents                 Liste (Kunde, Status)
//   GET  /api/rmm/incidents/:id             Vorfall mit Zeitleiste
//   GET  /api/rmm/incidents/:id/evidence/:eventId   Beweis (Ausgabe/Ergebnis eines Befehls)
//   POST /api/rmm/incidents                 Vorfall öffnen (isolieren, Beweise, Ticket, Automatik aus)
//   POST /api/rmm/incidents/:id/isolate     (erneut) isolieren
//   POST /api/rmm/incidents/:id/release     Isolierung aufheben
//   POST /api/rmm/incidents/:id/evidence    Beweise erneut sichern
//   POST /api/rmm/incidents/:id/note        Notiz in die Zeitleiste
//   POST /api/rmm/incidents/:id/automation  Automatik an/aus
//   POST /api/rmm/incidents/:id/close       abschließen
"use strict";
const incidents = require("./lib/incidents");
const { ensureLibraryVersion } = require("./lib/library-adopt");
const alertTickets = require("./lib/alert-tickets");
const commandQueue = require("./rmm/command-queue");
const policyStore = require("./rmm/policy-store");
const policies = require("./rmm/policies");
const scripts = require("./rmm/scripts");
const { alive } = require("./lib/alive-customer");
const { scopeOf } = require("./lib/rmm-scope");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const commandGuard = require("./lib/command-guard");
const library = require("./rmm/script-library");
const { createDutiesClient } = require("./lib/emergency-duties");

const PERM = "rmm.incident";

function publicBase() {
  const domain = process.env.DOMAIN || "localhost";
  return String(process.env.PUBLIC_BASE_URL || `https://doku.${domain}`).replace(/\/+$/, "");
}
// Notfallhandbuch des Kunden (emergency, Deep-Link wie die Kundenstamm-Kachel).
function emergencyUrl(centralId) {
  const domain = process.env.DOMAIN || "";
  return domain && centralId ? `https://emergency.${domain}/?customer=${encodeURIComponent(centralId)}` : "";
}

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, revokeRemote = null, dutiesClient = createDutiesClient() }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  // Meldepflichten (emergency-tiefe E4): so kennt emergency den Vorfall.
  const dutyRef = (inc, deviceName) => ({
    id: inc.id,
    title: `Vorfall #${inc.id}: ${deviceName || inc.device_name} (${incidents.KINDS[inc.kind] || inc.kind})`,
    url: `${publicBase()}/#/rmm/vorfaelle/${inc.id}`,
    openedAt: inc.opened_at,
    // Feinschliff A (E11): nur offene Vorfälle werden in emergency nachgemeldet.
    open: (inc.status || "open") === "open",
  });

  // sc: Kundenkreis (req.scope oder SYSTEM) — ein fremdes Gerät ist „nicht gefunden".
  async function deviceWithAgent(deviceId, sc) {
    const d = deviceId ? (await pool.query(
      `SELECT gd.id, gd.name, gd.customer_id, c.name AS customer_name, c.central_id
         FROM general_devices gd JOIN customers c ON c.id = gd.customer_id
        WHERE gd.id = $1 AND ${alive("gd.customer_id", sc)}`, [deviceId])).rows[0] : null;
    if (!d) return null;
    const agent = (await pool.query(
      `SELECT * FROM rmm_agents WHERE general_device_id = $1 AND status IN ('active', 'quarantined')
        ORDER BY (status = 'active') DESC, last_seen_at DESC NULLS LAST LIMIT 1`, [d.id])).rows[0] || null;
    return { device: d, agent };
  }

  // Was geht auf diesem Gerät? Für den Dialog und für klare Hinweise statt stiller Fehlschläge.
  async function capabilities(agent) {
    if (!agent) return { agent: false, scripts: false, tools: false, reason: "Kein Agent an diesem Gerät — isolieren und Beweise sichern gehen nur mit Agent." };
    // Re-Audit R1 (N13): ein Agent in Sicherheits-Quarantäne lässt sich eindämmen, ohne die
    // Quarantäne aufzuheben — die Befehle des Vorfalls sind dort die einzigen, die zugestellt werden.
    // Wer auf Freigabe wartet, ist ein unbekanntes Gerät: dort nichts.
    if (!commandGuard.incidentReachable(agent)) {
      return { agent: true, scripts: false, tools: false, reason: agent.status === "quarantined"
        ? "Der Agent wartet auf Freigabe — ein nie freigegebenes Gerät bekommt keine Befehle. Vor Ort vom Netz trennen oder erst freigeben."
        : "Der Agent ist nicht aktiv." };
    }
    if (!agent.service_mode) return { agent: true, scripts: false, tools: false, reason: "Der Agent läuft nicht als Dienst." };
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const scriptsOk = policies.allows(eff.values, "scriptsEnabled");
    const toolsOk = policies.allows(eff.values, "toolsEnabled");
    // Notaus: Vorfall-Befehle sind die Ausnahme (lib/command-guard.js, INCIDENT_SOURCE) — sagen,
    // dass sie trotzdem zugestellt werden, statt still zu hoffen.
    const halt = await commandGuard.haltState(pool, agent);
    const haltNote = [
      halt.all || halt.scripts ? `Notaus aktiv (${halt.all ? "alles" : "Skripte und Automatik"}): die Befehle des Vorfalls werden als Ausnahme trotzdem zugestellt.` : "",
      agent.status === "quarantined" ? "Agent in Quarantäne: zugestellt werden nur die Befehle des Vorfalls (Isolieren, Beweise), die Quarantäne bleibt." : "",
    ].filter(Boolean).join(" ");
    return {
      agent: true, scripts: scriptsOk, tools: toolsOk, haltNote,
      reason: scriptsOk ? "" : `Die Richtlinie erlaubt auf diesem Gerät keine Skripte (scriptsEnabled, ${eff.sources.scriptsEnabled?.label || policies.DEFAULT_LABEL}). Isolieren und der Beweis-Snapshot brauchen das — Richtlinie für das Gerät ändern oder vor Ort vom Netz trennen.`,
    };
  }

  // Stand der Isolierung, wie er wirklich ist: ein beauftragter Befehl, der verfallen oder
  // abgebrochen ist (Gerät war aus), hat nichts bewirkt. Nur lesend — GET schreibt nichts.
  async function effectiveIsolation(inc) {
    if (!["requested", "release-requested"].includes(inc.isolation)) return inc.isolation;
    const role = inc.isolation === "requested" ? "isolate" : "release";
    const last = (await pool.query(
      `SELECT c.status FROM rmm_incident_events e JOIN rmm_commands c ON c.id = e.command_id
        WHERE e.incident_id = $1 AND e.role = $2 ORDER BY e.id DESC LIMIT 1`, [inc.id, role])).rows[0];
    if (!last || !["expired", "cancelled"].includes(last.status)) return inc.isolation;
    return role === "isolate" ? "failed" : "isolated";
  }

  async function loadIncident(id, sc) {
    const inc = id ? (await pool.query(
      `SELECT i.*, c.name AS customer_name, c.central_id FROM rmm_incidents i JOIN customers c ON c.id = i.customer_id
        WHERE i.id = $1 AND ${alive("i.customer_id", sc)}`, [id])).rows[0] || null : null;
    if (inc) inc.isolation = await effectiveIsolation(inc);
    return inc;
  }

  // Bibliotheksskript auf dem Gerät des Vorfalls starten; Ereignis in die Zeitleiste.
  async function runLibrary(inc, agent, role, libraryId, args, req) {
    const title = incidents.COMMAND_ROLES[role];
    const v = await ensureLibraryVersion(pool, libraryId, { actor: currentUser(req), logAudit });
    if (v.error) {
      await incidents.addEvent(pool, inc.id, { kind: "command", role, title, detail: v.error, status: "failed", actor: currentUser(req) });
      return { error: v.error };
    }
    const a = scripts.validateArgs(v.parameters || [], args);
    if (a.error) {
      await incidents.addEvent(pool, inc.id, { kind: "command", role, title, detail: a.error, status: "failed", actor: currentUser(req) });
      return { error: a.error };
    }
    const out = await commandQueue.enqueue(pool, {
      agent, type: "RUN_SCRIPT", params: { versionId: v.versionId, sha256: v.sha256, ...(Object.keys(a.values).length ? { args: a.values } : {}) },
      secrets: a.secrets, createdBy: currentUser(req), source: "incident", scriptVersionId: v.versionId, logAudit,
      auditDetail: `Vorfall #${inc.id}: ${title} (${libraryId} v${v.version})${Object.keys(a.values).length ? " " + JSON.stringify(a.values) : ""}`,
    });
    await incidents.addEvent(pool, inc.id, {
      kind: "command", role, title, detail: out.error ? `Nicht beauftragt: ${out.error}` : `Beauftragt (${libraryId} v${v.version})`,
      commandId: out.error ? null : out.id, status: out.error ? "failed" : "queued", actor: currentUser(req),
    });
    return out;
  }

  async function requestIsolation(inc, agent, { stopShares = true, extraHosts = "", deadmanHours = incidents.DEADMAN_DEFAULT_HOURS }, req) {
    const allow = incidents.allowHosts(process.env, extraHosts);
    if (allow.error) {
      await incidents.addEvent(pool, inc.id, { kind: "command", role: "isolate", title: incidents.COMMAND_ROLES.isolate, detail: allow.error, status: "failed", actor: currentUser(req) });
      await pool.query(`UPDATE rmm_incidents SET isolation = 'failed' WHERE id = $1`, [inc.id]);
      return { error: allow.error };
    }
    const out = await runLibrary(inc, agent, "isolate", "isolate-device",
      { Apply: true, AllowHosts: allow.hosts.join(","), StopShares: stopShares, DeadmanHours: deadmanHours }, req);
    await pool.query(`UPDATE rmm_incidents SET isolation = $2 WHERE id = $1`, [inc.id, out.error ? "failed" : "requested"]);
    return out;
  }

  // Re-Audit R1 (N3): was schon eingereiht war (Job-Schritte, PATCH_INSTALL eines Wartungsfensters,
  // Massen-Neustart mit Vorlauf), wird storniert — der Zustellpfad hielte es zwar zurück
  // (lib/command-guard.js deliveryState), nach dem Abschluss liefe es aber sonst mitten in die
  // Aufräumarbeit. Hängende Installationen setzt der Patch-Takt zurück (releaseStuckInstalls).
  // Seit Paket H4 in lib/incidents.js (pauseAutomation) — der Vorfall aus einer Köderdatei braucht dasselbe.
  const cancelAutomation = (inc, deviceId) => incidents.pauseAutomation(pool, inc.id, deviceId, { logAudit });

  async function requestEvidence(inc, agent, caps, req) {
    const results = [];
    // Das Skript zuerst: es sieht die Netzverbindungen, bevor die Isolierung sie kappt.
    if (caps.scripts) results.push(await runLibrary(inc, agent, "snapshot", "incident-snapshot", {}, req));
    for (const t of incidents.EVIDENCE_TOOLS) {
      const out = await commandQueue.enqueue(pool, {
        agent, type: t.type, params: t.params, createdBy: currentUser(req), source: "incident", logAudit,
        auditDetail: `Vorfall #${inc.id}: ${incidents.COMMAND_ROLES[t.role]}`,
      });
      await incidents.addEvent(pool, inc.id, {
        kind: "command", role: t.role, title: incidents.COMMAND_ROLES[t.role], detail: out.error ? `Nicht beauftragt: ${out.error}` : "Beauftragt",
        commandId: out.error ? null : out.id, status: out.error ? "failed" : "queued", actor: currentUser(req),
      });
      results.push(out);
    }
    return results;
  }

  // Alarm (kind 'incident', kritisch) und Ticket mit höchster Priorität samt Notfallhandbuch-Link.
  async function raiseAlertAndTicket(inc, device, { ticket }, req) {
    const handbook = emergencyUrl(device.central_id);
    const link = `${publicBase()}/#/rmm/vorfaelle/${inc.id}`;
    const detail = [
      `${incidents.KINDS[inc.kind]} auf ${device.name}, gemeldet von ${currentUser(req)}.`,
      inc.summary ? `Beobachtung: ${inc.summary}` : "",
      `Vorfall mit Zeitleiste: ${link}`,
      handbook ? `Notfallhandbuch des Kunden: ${handbook}` : "Notfallhandbuch: im Kundenstamm hinterlegen (emergency).",
      "Automatik für das Gerät ist angehalten (Jobs, Patches, Prüfskripte).",
    ].filter(Boolean).join("\n");
    const alert = (await pool.query(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind)
       VALUES ($1, $2, $3, NULL, $4, $5, 'critical', 'incident') RETURNING id`,
      [device.customer_id, device.id, device.name, `Vorfall: ${incidents.KINDS[inc.kind]}`, detail.slice(0, 2000)])).rows[0];
    await pool.query(`UPDATE rmm_incidents SET alert_id = $2 WHERE id = $1`, [inc.id, alert.id]);
    if (!ticket) return;
    const full = await alertTickets.loadAlert(pool, alert.id);
    const out = full ? await alertTickets.send(pool, full, "firing", { logAudit }) : { ok: false, error: "Alarm nicht gefunden." };
    if (out.ok && out.ticket) {
      await pool.query(`UPDATE rmm_incidents SET ticket_label = $2, ticket_url = $3 WHERE id = $1`, [inc.id, out.ticket.label || "", out.ticket.url || ""]);
      await incidents.addEvent(pool, inc.id, { kind: "ticket", title: `Ticket ${out.ticket.label || ""} angelegt (kritisch)`, detail: out.ticket.url || "", status: "success", actor: "system" });
    } else {
      await incidents.addEvent(pool, inc.id, { kind: "ticket", title: out.queued ? "Ticket wird nachgereicht" : "Kein Ticket angelegt", detail: out.error || "", status: out.queued ? "queued" : "failed", actor: "system" });
    }
  }

  // --- Lesen ----------------------------------------------------------------------------------

  app.get("/api/devices/:id/incident", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const x = await deviceWithAgent(intId(req.params.id), scopeOf(req));
    if (!x) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const open = (await pool.query(
      `SELECT id, kind, summary, isolation, isolated_at, automation_paused, opened_at, opened_by, ticket_label, ticket_url
         FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' LIMIT 1`, [x.device.id])).rows[0] || null;
    if (open) open.isolation = await effectiveIsolation(open);
    const may = hasPermission(req, PERM);
    res.json({
      incident: open ? { ...open, kindLabel: incidents.KINDS[open.kind], isolationLabel: incidents.ISOLATION_LABELS[open.isolation] } : null,
      may,
      prepare: may && !open ? { ...(await capabilities(x.agent)), allowHosts: incidents.allowHosts(process.env).hosts || [], kinds: incidents.KINDS,
        handbook: emergencyUrl(x.device.central_id), ticketing: alertTickets.enabled() } : null,
    });
  });

  // Rücknahme VOR ORT (Review M4): fällt der Server aus oder ändert sich seine Adresse, hebt der
  // Totmannschalter des Isolier-Skripts die Isolierung nach DeadmanHours (Vorgabe 24 h) selbst auf
  // (Re-Audit R1, S3). Wer nicht so lange warten kann oder ihn abgeschaltet hat: dieses Skript am
  // Gerät als Administrator ausführen (Apply ist darin schon gesetzt; entfernt auch den Schalter).
  app.get("/api/rmm/incidents/rollback-script", async (req, res) => {
    if (!requirePermission(req, res, PERM)) return;
    const entry = library.get("unisolate-device");
    if (!entry) return res.status(500).json({ error: "Bibliothekseintrag unisolate-device fehlt." });
    const head = [
      "# Isolierung vor Ort aufheben (Vorfall-Modus). Als Administrator ausfuehren:",
      "#   Rechtsklick > Mit PowerShell ausfuehren, oder: powershell -ExecutionPolicy Bypass -File .\\Isolierung-aufheben.ps1",
      "$Apply = $true",
      "",
    ].join("\r\n");
    await logAudit(pool, { entityType: "rmm_incidents", entityName: "Rücknahme-Skript", action: "incident-rollback-script", detail: "Skript zum Aufheben der Isolierung vor Ort heruntergeladen", actor: currentUser(req) });
    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="Isolierung-aufheben.ps1"');
    res.send("\uFEFF" + head + entry.body.replace(/^#Requires -Version 5\.1\r?\n/, ""));
  });

  app.get("/api/rmm/incidents", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customer_id);
    const status = ["open", "closed"].includes(String(req.query.status)) ? String(req.query.status) : null;
    const { rows } = await pool.query(
      `SELECT i.id, i.customer_id, c.name AS customer_name, i.general_device_id, i.device_name, i.kind, i.status, i.summary,
              i.isolation, i.isolated_at, i.automation_paused, i.opened_at, i.opened_by, i.closed_at, i.closed_by, i.ticket_label, i.ticket_url
         FROM rmm_incidents i JOIN customers c ON c.id = i.customer_id AND c.deleted_at IS NULL
        WHERE ($1::int IS NULL OR i.customer_id = $1) AND ($2::text IS NULL OR i.status = $2) AND ${scopeOf(req).sql("i.customer_id")}
        ORDER BY (i.status = 'open') DESC, i.opened_at DESC LIMIT 200`, [customerId, status]);
    res.json({ items: rows.map((r) => ({ ...r, kindLabel: incidents.KINDS[r.kind], isolationLabel: incidents.ISOLATION_LABELS[r.isolation] })) });
  });

  app.get("/api/rmm/incidents/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) return res.status(404).json({ error: "Vorfall nicht gefunden." });
    // Zeitraum: 24 Stunden vor dem Öffnen bis zum Abschluss (bzw. jetzt).
    const from = new Date(new Date(inc.opened_at).getTime() - 24 * 3600000);
    const to = inc.closed_at ? new Date(inc.closed_at) : new Date();
    const events = (await pool.query(
      `SELECT e.id, e.at, e.kind, e.role, e.title, e.detail, e.command_id, e.finished_at, e.actor, (e.data IS NOT NULL) AS data,
              COALESCE(NULLIF(e.status, ''), '') AS event_status, c.status AS command_status
         FROM rmm_incident_events e LEFT JOIN rmm_commands c ON c.id = e.command_id
        WHERE e.incident_id = $1 ORDER BY e.at, e.id`, [inc.id])).rows
      // Stand des Befehls, solange kein Ergebnis kopiert ist (abgelaufen, noch unterwegs).
      .map((e) => ({ ...e, status: e.command_id && !e.finished_at && e.command_status ? e.command_status : e.event_status }));
    const deviceId = inc.general_device_id;
    const alerts = deviceId ? (await pool.query(
      `SELECT id, title, detail, severity, status, opened_at, resolved_at, resolved_by FROM rmm_alerts
        WHERE general_device_id = $1 AND opened_at BETWEEN $2 AND $3 AND COALESCE(kind, '') <> 'incident' ORDER BY opened_at DESC LIMIT 200`,
      [deviceId, from, to])).rows : [];
    const commands = deviceId ? (await pool.query(
      `SELECT c.id, c.type, c.status, c.created_at, c.created_by, c.source FROM rmm_commands c JOIN rmm_agents a ON a.id = c.agent_id
        WHERE a.general_device_id = $1 AND c.created_at BETWEEN $2 AND $3 ORDER BY c.created_at DESC LIMIT 200`, [deviceId, from, to])).rows : [];
    const patchRows = deviceId ? (await pool.query(
      `SELECT p.update_id, p.kb, p.title, p.status, p.installed_at FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id
        WHERE a.general_device_id = $1 AND p.installed_at BETWEEN $2 AND $3 ORDER BY p.installed_at DESC LIMIT 100`, [deviceId, from, to])).rows : [];
    // Köderdateien (Paket H4): Treffer am Vorfall und die des Geräts (bzw. Agenten ohne Gerät) im Zeitraum.
    const canaryHits = await require("./lib/canary-store").hitsForIncident(pool, inc, { from, to });
    const timeline = incidents.buildTimeline({
      events: events.map((e) => ({ ...e, data: e.data ? true : null })), alerts, commands, patches: patchRows, canary: canaryHits,
      incidentCommandIds: new Set(events.filter((e) => e.command_id).map((e) => String(e.command_id))),
    });
    res.json({
      incident: { ...inc, kindLabel: incidents.KINDS[inc.kind], isolationLabel: incidents.ISOLATION_LABELS[inc.isolation], handbook: emergencyUrl(inc.central_id) },
      timeline,
      may: hasPermission(req, PERM),
      mayEvidence: hasPermission(req, PERM),
    });
  });

  app.get("/api/rmm/incidents/:id/evidence/:eventId", async (req, res) => {
    // Beweise können Benutzernamen, Befehlszeilen und Pfade enthalten: lesen darf nur, wer Vorfälle
    // führt (rmm.incident).
    if (!requirePermission(req, res, PERM)) return;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) return res.status(404).json({ error: "Vorfall nicht gefunden." });
    const e = (await pool.query(
      `SELECT id, role, title, status, at, finished_at, data FROM rmm_incident_events WHERE id = $1 AND incident_id = $2`,
      [intId(req.params.eventId), inc.id])).rows[0];
    if (!e || !e.data) return res.status(404).json({ error: "Kein Beweis zu diesem Eintrag." });
    res.json(e);
  });

  // --- Ändern ---------------------------------------------------------------------------------

  app.post("/api/rmm/incidents", async (req, res) => {
    if (!requirePermission(req, res, PERM)) return;
    const x = await deviceWithAgent(intId(req.body?.deviceId), scopeOf(req));
    if (!x) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const v = incidents.validateOpen(req.body, x.device.name);
    if (v.error) return res.status(400).json({ error: v.error });
    const o = v.value;
    const caps = await capabilities(x.agent);
    if (o.isolate && caps.scripts) {
      const allow = incidents.allowHosts(process.env, o.extraHosts);
      if (allow.error) return res.status(400).json({ error: allow.error });
    }
    let inc;
    try {
      inc = (await pool.query(
        `INSERT INTO rmm_incidents (customer_id, general_device_id, agent_id, device_name, kind, summary, opened_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [x.device.customer_id, x.device.id, x.agent ? x.agent.id : null, x.device.name, o.kind, o.summary, currentUser(req)])).rows[0];
    } catch (err) {
      if (err.code === "23505") {
        const open = (await pool.query(`SELECT id FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open'`, [x.device.id])).rows[0];
        return res.status(409).json({ error: "Für dieses Gerät ist schon ein Vorfall offen.", id: open ? open.id : null });
      }
      throw err;
    }
    await incidents.addEvent(pool, inc.id, { kind: "opened", title: `Vorfall geöffnet: ${incidents.KINDS[o.kind]}`, detail: o.summary, actor: currentUser(req) });
    await incidents.addEvent(pool, inc.id, { kind: "automation", title: "Automatik für das Gerät angehalten", detail: "Jobs, Patch-Installationen, Prüfskripte, automatische Behebung und Neustart-Fristen reihen nichts mehr ein und werden nicht mehr zugestellt.", actor: currentUser(req) });
    await cancelAutomation(inc, x.device.id);
    // Review (S5): laufende Fernsteuerungs-Rechte am Gerät entziehen — eine neue Sitzung braucht ab
    // jetzt rmm.incident (remote-routes.js sessionRefusal). Im Hintergrund.
    if (revokeRemote) revokeRemote(x.device.id, currentUser(req));
    await logAudit(pool, { customerId: x.device.customer_id, entityType: "rmm_incidents", entityName: x.device.name, action: "incident-opened",
      deviceId: x.device.id, agentId: x.agent ? x.agent.id : undefined, actor: currentUser(req),
      detail: `Vorfall #${inc.id}: ${incidents.KINDS[o.kind]}${o.isolate ? ", isolieren" : ""}${o.snapshot ? ", Beweise sichern" : ""}${o.ticket ? ", Ticket" : ""}${o.summary ? ` — ${o.summary.slice(0, 300)}` : ""}` });

    const notes = [];
    if (caps.haltNote) notes.push(caps.haltNote);
    if (!caps.agent || !caps.scripts) {
      notes.push(caps.reason);
      await incidents.addEvent(pool, inc.id, { kind: "note", title: "Hinweis", detail: caps.reason, actor: "system" });
    }
    if (x.agent && caps.agent && (o.snapshot || o.isolate)) {
      if (o.snapshot) await requestEvidence(inc, x.agent, caps, req);
      if (o.isolate && caps.scripts) {
        const out = await requestIsolation(inc, x.agent, o, req);
        if (out.error) notes.push(`Isolieren: ${out.error}`);
      } else if (o.isolate) {
        await pool.query(`UPDATE rmm_incidents SET isolation = 'failed' WHERE id = $1`, [inc.id]);
      }
    }
    await raiseAlertAndTicket(inc, x.device, o, req).catch(async (err) => {
      notes.push(`Alarm/Ticket: ${err.message}`);
      await incidents.addEvent(pool, inc.id, { kind: "ticket", title: "Kein Ticket angelegt", detail: err.message, status: "failed", actor: "system" });
    });
    // Meldefristen starten (emergency-tiefe E4): Kenntnisnahme = Öffnen, in emergency änderbar.
    // Im Hintergrund und fehlertolerant — die Anzeige meldet notfalls nach.
    dutiesClient.register(x.device.central_id, dutyRef(inc, x.device.name), currentUser(req));
    res.status(201).json({ id: inc.id, notes });
  });

  async function openIncidentFor(req, res) {
    if (!requirePermission(req, res, PERM)) return null;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) { res.status(404).json({ error: "Vorfall nicht gefunden." }); return null; }
    if (inc.status !== "open") { res.status(409).json({ error: "Der Vorfall ist abgeschlossen." }); return null; }
    return inc;
  }
  async function agentOf(inc) {
    // Der Vorfall ist schon geprüft (Riegel + loadIncident); sein Gerät gehört zu demselben Kunden.
    if (inc.general_device_id) return (await deviceWithAgent(inc.general_device_id, SYSTEM))?.agent || null;
    // Vorfall eines Agenten ohne Doku-Gerät (Köderdatei, Paket H4): der Agent selbst — sonst ließe sich
    // seine Isolierung nicht vom Server aufheben.
    if (!inc.agent_id) return null;
    return (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1 AND customer_id = $2 AND status IN ('active', 'quarantined')`,
      [inc.agent_id, inc.customer_id])).rows[0] || null;
  }

  app.post("/api/rmm/incidents/:id/isolate", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    if (["requested", "isolated"].includes(inc.isolation)) return res.status(409).json({ error: "Das Gerät ist schon isoliert bzw. die Isolierung ist beauftragt." });
    const agent = await agentOf(inc);
    const caps = await capabilities(agent);
    if (!caps.scripts) return res.status(409).json({ error: caps.reason });
    const deadman = incidents.deadmanHours(req.body?.deadmanHours);
    if (deadman.error) return res.status(400).json({ error: deadman.error });
    const out = await requestIsolation(inc, agent, {
      stopShares: req.body?.stopShares !== false, extraHosts: String(req.body?.extraHosts || "").slice(0, 500), deadmanHours: deadman.value,
    }, req);
    if (out.error) return res.status(409).json({ error: out.error });
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-isolate",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}: Isolieren beauftragt`, actor: currentUser(req) });
    res.json({ ok: true });
  });

  app.post("/api/rmm/incidents/:id/release", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    if (!["isolated", "requested", "failed"].includes(inc.isolation)) return res.status(409).json({ error: "Das Gerät ist nicht isoliert." });
    const agent = await agentOf(inc);
    const caps = await capabilities(agent);
    if (!caps.scripts) return res.status(409).json({ error: caps.reason });
    const out = await runLibrary(inc, agent, "release", "unisolate-device", { Apply: true }, req);
    if (out.error) return res.status(409).json({ error: out.error });
    await pool.query(`UPDATE rmm_incidents SET isolation = 'release-requested' WHERE id = $1`, [inc.id]);
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-release",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}: Aufheben der Isolierung beauftragt`, actor: currentUser(req) });
    res.json({ ok: true });
  });

  // Stand am Gerät lesen (unisolate-device ohne Apply, ändert nichts). Hat der Totmannschalter die
  // Isolierung aufgehoben, führt das Ergebnis Zeitleiste und Stand nach (Re-Audit R1).
  app.post("/api/rmm/incidents/:id/verify", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    const agent = await agentOf(inc);
    const caps = await capabilities(agent);
    if (!caps.scripts) return res.status(409).json({ error: caps.reason });
    const out = await runLibrary(inc, agent, "verify", "unisolate-device", { Apply: false }, req);
    if (out.error) return res.status(409).json({ error: out.error });
    res.json({ ok: true });
  });

  app.post("/api/rmm/incidents/:id/evidence", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    const agent = await agentOf(inc);
    const caps = await capabilities(agent);
    if (!caps.agent || !agent) return res.status(409).json({ error: caps.reason });
    const out = await requestEvidence(inc, agent, caps, req);
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-evidence",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}: Beweise erneut angefordert`, actor: currentUser(req) });
    res.json({ ok: true, queued: out.filter((o) => !o.error).length, refused: out.filter((o) => o.error).map((o) => o.error) });
  });

  app.post("/api/rmm/incidents/:id/note", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    const text = String(req.body?.text || "").trim().slice(0, 4000);
    if (!text) return res.status(400).json({ error: "Notiz ist leer." });
    await incidents.addEvent(pool, inc.id, { kind: "note", title: "Notiz", detail: text, actor: currentUser(req) });
    res.json({ ok: true });
  });

  app.post("/api/rmm/incidents/:id/automation", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    const paused = req.body?.paused === true;
    await pool.query(`UPDATE rmm_incidents SET automation_paused = $2 WHERE id = $1`, [inc.id, paused]);
    await incidents.addEvent(pool, inc.id, { kind: "automation", title: paused ? "Automatik für das Gerät angehalten" : "Automatik für das Gerät wieder an", actor: currentUser(req) });
    if (paused) await cancelAutomation(inc, inc.general_device_id);
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: paused ? "incident-automation-paused" : "incident-automation-resumed",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}`, actor: currentUser(req) });
    res.json({ ok: true });
  });

  // --- Meldepflichten (emergency-tiefe E4) ---------------------------------------------------------
  // Fristen-Uhr und Meldeprotokoll aus emergency. Lesen: rmm.view; ändern: rmm.incident — auch nach
  // dem Abschluss, denn Meldefristen laufen über das technische Ende hinaus (NIS2-Abschlussmeldung
  // einen Monat nach der Meldung). Feinschliff A (E11): Lesen meldet nur OFFENE Vorfälle nach und
  // nur mit rmm.incident; ein abgeschlossener Altfall zeigt „nicht erfasst“.
  function dutiesError(res, err) {
    const status = err.status === 400 || err.status === 409 ? err.status : 503;
    res.status(status).json({ error: err.message || "Das Notfallhandbuch (emergency) ist gerade nicht erreichbar." });
  }

  app.get("/api/rmm/incidents/:id/duties", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) return res.status(404).json({ error: "Vorfall nicht gefunden." });
    try {
      const may = hasPermission(req, PERM);
      const data = await dutiesClient.load(inc.central_id, dutyRef(inc), currentUser(req), { mayRegister: may });
      res.json({ ...data, may });
    } catch (err) {
      dutiesError(res, err);
    }
  });

  app.put("/api/rmm/incidents/:id/duties", async (req, res) => {
    if (!requirePermission(req, res, PERM)) return;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) return res.status(404).json({ error: "Vorfall nicht gefunden." });
    const b = req.body || {};
    const body = {};
    for (const k of ["awareAt", "personalData", "significant"]) if (k in b) body[k] = b[k];
    let data;
    try {
      data = await dutiesClient.update(inc.central_id, inc.id, body, currentUser(req));
    } catch (err) {
      return dutiesError(res, err);
    }
    const parts = [];
    if ("awareAt" in b) parts.push(`Kenntnisnahme ${new Date(data.incident.awareAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`);
    if ("personalData" in b) parts.push(`personenbezogene Daten: ${(data.labels && data.labels.personalData[data.incident.personalData]) || data.incident.personalData}`);
    if ("significant" in b) parts.push(`erheblicher Sicherheitsvorfall: ${(data.labels && data.labels.significant[data.incident.significant]) || data.incident.significant}`);
    await incidents.addEvent(pool, inc.id, { kind: "note", title: "Meldepflichten: Einschätzung", detail: parts.join(", "), actor: currentUser(req) });
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-duties-assessed",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}: ${parts.join(", ")}`, actor: currentUser(req) });
    res.json({ ...data, may: true });
  });

  app.post("/api/rmm/incidents/:id/duties/notifications", async (req, res) => {
    if (!requirePermission(req, res, PERM)) return;
    const inc = await loadIncident(intId(req.params.id), scopeOf(req));
    if (!inc) return res.status(404).json({ error: "Vorfall nicht gefunden." });
    const b = req.body || {};
    const body = {};
    for (const k of ["dutyKey", "outcome", "recipient", "channel", "reference", "note", "reportedAt", "reportedBy"]) if (k in b) body[k] = b[k];
    let data;
    try {
      data = await dutiesClient.log(inc.central_id, inc.id, body, currentUser(req));
    } catch (err) {
      return dutiesError(res, err);
    }
    const row = (data.clock && data.clock.rows || []).find((r) => r.key === b.dutyKey);
    const label = row ? row.label : String(b.dutyKey || "");
    const detail = b.outcome === "nicht_erforderlich"
      ? `${label}: nicht erforderlich — ${String(b.note || "").slice(0, 500)}`
      : `${label} an ${String(b.recipient || "").slice(0, 200)}${b.reference ? ` (Az. ${String(b.reference).slice(0, 100)})` : ""}`;
    await incidents.addEvent(pool, inc.id, { kind: "note", title: "Meldung protokolliert", detail, actor: currentUser(req) });
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-duty-logged",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id}: ${detail}`, actor: currentUser(req) });
    res.status(201).json({ ...data, may: true });
  });

  app.post("/api/rmm/incidents/:id/close", async (req, res) => {
    const inc = await openIncidentFor(req, res);
    if (!inc) return;
    const note = String(req.body?.note || "").trim().slice(0, 4000);
    if (!note) return res.status(400).json({ error: "Bitte kurz festhalten, wie der Vorfall ausging." });
    // Ein isoliertes Gerät bleibt beim Abschluss nicht still isoliert: erst aufheben oder
    // ausdrücklich isoliert lassen (z. B. Gerät wird neu aufgesetzt).
    if (["isolated", "requested", "release-requested"].includes(inc.isolation) && req.body?.keepIsolated !== true) {
      return res.status(409).json({ error: "Das Gerät ist (noch) isoliert. Erst die Isolierung aufheben — oder bestätigen, dass es isoliert bleiben soll." });
    }
    // Feinschliff A (E11): offene Meldefristen vor dem Abschluss zeigen. Weiter nur mit Einschätzung
    // (die Pflicht entfällt) oder der Bestätigung „Fristen laufen weiter“ (dutiesConfirmed) — dann
    // bleiben sie in „Heute“. Ist emergency nicht erreichbar, blockiert das den Abschluss nicht.
    const dutyCheck = await dutiesClient.openDuties(inc.central_id, inc.id);
    const openDuties = dutyCheck.checked ? dutyCheck.rows : [];
    if (openDuties.length && req.body?.dutiesConfirmed !== true) {
      return res.status(409).json({
        code: "open-duties",
        error: "Für diesen Vorfall sind noch Meldefristen offen. Erst einschätzen (personenbezogene Daten / erheblicher Sicherheitsvorfall) oder bestätigen, dass die Fristen weiterlaufen.",
        openDuties,
      });
    }
    await pool.query(
      `UPDATE rmm_incidents SET status = 'closed', closed_at = now(), closed_by = $2, close_note = $3, automation_paused = false WHERE id = $1`,
      [inc.id, currentUser(req), note]);
    await incidents.addEvent(pool, inc.id, { kind: "closed", title: "Vorfall abgeschlossen", detail: note, actor: currentUser(req) });
    if (openDuties.length) {
      await incidents.addEvent(pool, inc.id, { kind: "note", title: "Meldefristen laufen weiter", detail: openDuties.map((d) => `${d.label} (${d.deadlineText})`).join(", "), actor: currentUser(req) });
    }
    if (dutyCheck.checked && dutyCheck.known) {
      await dutiesClient.close(inc.central_id, inc.id, { closedAt: Date.now(), continueDuties: openDuties.length > 0 }, currentUser(req));
    }
    if (inc.alert_id) {
      const closed = await pool.query(
        `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = $2 WHERE id = $1 AND status IN ('open', 'acknowledged', 'suppressed')`,
        [inc.alert_id, currentUser(req)]);
      // Re-Audit R1 (N9): das Ticket des Vorfalls erfährt den Abschluss (interne Notiz mit dem
      // Ausgang; lösen nur nach der Einstellung „automatisch lösen" in tickets).
      if (closed.rowCount) {
        await alertTickets.flush(pool, [{ alertId: inc.alert_id, state: "resolved", note: `Vorfall abgeschlossen von ${currentUser(req)}: ${note.slice(0, 300)}` }], { logAudit })
          .catch((err) => console.error("Vorfall-Ticket:", err.message));
      }
    }
    // Köder-Alarme, die an diesem Vorfall hängen, ohne sein eigener Alarm zu sein (Köderdatei während eines
    // schon offenen Vorfalls, Paket H4): schließen mit ihm — von Hand lassen sie sich nicht auflösen.
    const canaryClosed = (await pool.query(
      `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = $2
        WHERE id IN (SELECT DISTINCT h.alert_id FROM rmm_canary_hits h WHERE h.incident_id = $1 AND h.alert_id IS NOT NULL)
          AND id <> COALESCE($3::int, 0) AND status IN ('open', 'acknowledged', 'suppressed')
        RETURNING id`, [inc.id, currentUser(req), inc.alert_id || null])).rows;
    if (canaryClosed.length) {
      await alertTickets.flush(pool, canaryClosed.map((a) => ({ alertId: a.id, state: "resolved", note: `Vorfall abgeschlossen von ${currentUser(req)}: ${note.slice(0, 300)}` })), { logAudit })
        .catch((err) => console.error("Köder-Alarm-Ticket:", err.message));
    }
    await logAudit(pool, { customerId: inc.customer_id, entityType: "rmm_incidents", entityName: inc.device_name, action: "incident-closed",
      deviceId: inc.general_device_id || undefined, detail: `Vorfall #${inc.id} abgeschlossen${req.body?.keepIsolated === true ? " (Gerät bleibt isoliert)" : ""}${openDuties.length ? ` — Meldefristen laufen weiter: ${openDuties.map((d) => d.label).join(", ")}` : ""}: ${note.slice(0, 300)}`, actor: currentUser(req) });
    res.json({ ok: true, dutiesUnchecked: dutiesClient.enabled && !!inc.central_id && !dutyCheck.checked });
  });

  // Feinschliff A (E11): Abschlüsse, die emergency nicht kennt (vor dem Deploy abgeschlossen oder
  // emergency war beim Abschluss nicht erreichbar), nachtragen. emergency entscheidet selbst:
  // angemeldet erst nach dem Abschluss (Lesezugriff auf einen Altfall) → nicht mehr in „Heute“;
  // sonst laufen offene Fristen vorsichtshalber weiter. Unbekannte Vorfälle legt close nie an.
  // Aufruf beim Start von doku (server.js), idempotent.
  async function syncClosedIncidents({ days = 400 } = {}) {
    if (!dutiesClient.enabled) return { checked: 0, closed: 0 };
    const rows = (await pool.query(
      `SELECT i.id, i.closed_at, c.central_id FROM rmm_incidents i JOIN customers c ON c.id = i.customer_id
        WHERE i.status = 'closed' AND i.closed_at IS NOT NULL AND c.central_id IS NOT NULL
          AND i.closed_at > now() - ($1 || ' days')::interval
        ORDER BY i.closed_at DESC LIMIT 2000`, [String(days)])).rows;
    let closed = 0;
    for (const r of rows) {
      const out = await dutiesClient.close(r.central_id, r.id, { closedAt: r.closed_at }, "system");
      if (out && !out.unknown && !out.alreadyClosed) closed += 1;
    }
    return { checked: rows.length, closed };
  }
  return { syncClosedIncidents };
}

// Meldet sich ein Agent nach längerer Stille zurück, während sein Gerät laut Vorfall isoliert ist,
// kann der Totmannschalter die Isolierung inzwischen aufgehoben haben (Server war nicht erreichbar).
// Dann einmal den Stand am Gerät lesen lassen (unisolate-device ohne Apply, ändert nichts); das
// Ergebnis führt Zeitleiste und Stand nach (lib/incidents.js, Rolle verify). Aufruf aus dem
// Heartbeat (agent-api.js), im Hintergrund, wirft nie.
const SILENCE_MINUTES = 60;
async function verifyAfterSilence(pool, agent, previousHeartbeat, { logAudit = null } = {}) {
  try {
    if (!agent || !agent.general_device_id || !previousHeartbeat) return null;
    if (Date.now() - new Date(previousHeartbeat).getTime() < SILENCE_MINUTES * 60000) return null;
    if (!commandGuard.incidentReachable(agent)) return null;
    const inc = (await pool.query(
      `SELECT * FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' AND isolation = 'isolated' LIMIT 1`, [agent.general_device_id])).rows[0];
    if (!inc) return null;
    // Atomar je Vorfall (Nahtstellen R3, B5): zwei Heartbeats kurz nacheinander (Wiederverbindung,
    // Wiederholung) sähen sonst beide „kein Prüfbefehl offen" und reihten zwei ein. Wer die Sperre
    // nicht bekommt, lässt es — der andere reiht gerade ein.
    const client = await pool.connect();
    try {
      const got = (await client.query(`SELECT pg_try_advisory_lock($1, $2) AS ok`, [VERIFY_LOCK, inc.id])).rows[0].ok;
      if (!got) return null;
      try {
        return await enqueueVerify(pool, agent, inc, { logAudit });
      } finally {
        await client.query(`SELECT pg_advisory_unlock($1, $2)`, [VERIFY_LOCK, inc.id]).catch(() => {});
      }
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Vorfall-Prüfung nach Stille:", err.message);
    return null;
  }
}

// Zwei-Schlüssel-Sperre (Klasse, Vorfall-ID) — getrennt vom Ein-Schlüssel-Raum der Takt-Sperren.
const VERIFY_LOCK = 7761;

async function enqueueVerify(pool, agent, inc, { logAudit = null } = {}) {
  const pending = (await pool.query(
    `SELECT 1 FROM rmm_incident_events e JOIN rmm_commands c ON c.id = e.command_id
      WHERE e.incident_id = $1 AND e.role = 'verify' AND c.status IN ('queued', 'delivered', 'running') LIMIT 1`, [inc.id])).rows.length > 0;
  if (pending) return null;
  const v = await ensureLibraryVersion(pool, "unisolate-device", { actor: "system", logAudit });
  if (v.error) return null;
  const out = await commandQueue.enqueue(pool, {
    agent, type: "RUN_SCRIPT", params: { versionId: v.versionId, sha256: v.sha256, args: { Apply: false } },
    createdBy: "Vorfall (nach Stille)", source: "incident", scriptVersionId: v.versionId, logAudit,
    auditDetail: `Vorfall #${inc.id}: Stand der Isolierung vor Ort prüfen (Agent meldet sich nach Stille zurück)`,
  });
  await incidents.addEvent(pool, inc.id, {
    kind: "command", role: "verify", title: incidents.COMMAND_ROLES.verify,
    detail: out.error ? `Nicht beauftragt: ${out.error}` : "Agent meldet sich nach Stille zurück — der Totmannschalter könnte aufgehoben haben.",
    commandId: out.error ? null : out.id, status: out.error ? "failed" : "queued", actor: "system",
  });
  return out;
}

module.exports = { register, emergencyUrl, verifyAfterSilence, SILENCE_MINUTES };
