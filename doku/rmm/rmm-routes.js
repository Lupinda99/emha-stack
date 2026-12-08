// RMM-Routen: Alerts, Checks, Gruppen, globale Übersicht (Masterplan Kap. 63–69, 117–121).
// Eigenes Modul, damit server.js nicht weiter wächst; die Helfer (Rechte, Audit, Nutzer) kommen
// aus server.js herein — es gibt weiterhin genau eine Rechteprüfung und ein Audit.
const checks = require("./checks");
const deviceGroups = require("./device-groups");
const monitor = require("./rmm-monitor");
const { alive, aliveOrGlobal } = require("../lib/alive-customer");
const { scopeOf, requireRows, allows, unrestricted } = require("../lib/rmm-scope");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const fleet = require("../lib/rmm-fleet");
const rmmHealth = require("../lib/rmm-health");
const { PENDING_PATCH_SQL, pendingPatchCountSql } = require("../lib/patch-states");
const commandState = require("./command-state");
const jobEngine = require("./job-engine");
const policies = require("./policies");
const policyStore = require("./policy-store");
const maintenance = require("../lib/maintenance");
const maintenanceSeries = require("../lib/maintenance-series");
// Nur für invalidateWatchCache: eine neue Dienst-/Prozess-Überwachung soll mit dem nächsten
// Heartbeat beim Agenten ankommen, nicht erst nach Ablauf des Caches.
const { invalidateWatchCache, newToken, sha256 } = require("./agent-api");
const agentRecovery = require("../lib/agent-recovery");
const { ensureLibraryVersion } = require("../lib/library-adopt");
const enrollGuard = require("../lib/enroll-guard");
const enrollmentRoutes = require("../lib/enrollment-routes");
const remoteRoutes = require("./remote-routes");
const alertKinds = require("../lib/alert-kinds");
const alertTickets = require("../lib/alert-tickets");
const rmmHold = require("../lib/rmm-hold");
const hardwareAge = require("../lib/hardware-age");

const ALERT_TRANSITIONS = {
  ack:      { from: ["open"], to: "acknowledged" },
  resolve:  { from: ["open", "acknowledged", "suppressed"], to: "resolved" },
  suppress: { from: ["open", "acknowledged"], to: "suppressed" },
  reopen:   { from: ["suppressed"], to: "open" },
};

// Lesen im RMM verlangt rmm.view (Sicherheitsbericht 1.14, AP-9).
//
// Heute ist das WIRKUNGSLOS: permissions.js gibt rmm.view jedem angemeldeten Nutzer bedingungslos.
// Die Prüfungen stehen trotzdem hier, und zwar jetzt — sie sind die Stelle, an der eine künftige
// Einschränkung greift. Wird rmm.view eines Tages über GROUP_GRANTS vergeben (offene
// Eigentümerentscheidung), wirken diese Zeilen ohne weiteres Zutun; ohne sie müsste man in dem
// Moment fünf Routen suchen und hoffen, keine zu übersehen.
//
// Was sie heute schon leisten: jede abgelehnte Prüfung landet im Audit (server.js:619-622), und
// der Unterschied zwischen „ungeschützt" und „geschützt, aber jeder hat das Recht" ist im
// Quelltext sichtbar statt nur in einem Dokument.
function register(app, { pool, requirePermission, logAudit, currentUser, isAdminReq, hasPermission }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  // Eingangslage (Übersicht, Wiederanlauf) für einen Kundenkreis: stille Standorte nur sichtbarer
  // Kunden; die Lücke über alle Kunden ohne Zahlen (sie beschriebe den Bestand fremder Kunden).
  const scopedIntake = (intake, sc) => (unrestricted(sc, "eingangsluecke") ? intake : {
    ...intake,
    gap: intake.gap ? { kind: intake.gap.kind, since: intake.gap.since } : null,
    sitesOffline: sc.filterRows(intake.sitesOffline || [], "customerId"),
  });
  const page = (req, max = 200) => ({
    offset: Math.max(0, parseInt(req.query.offset, 10) || 0),
    limit: Math.min(max, Math.max(1, parseInt(req.query.limit, 10) || 50)),
  });

  // --- Alerts (Kap. 69) --------------------------------------------------------------------------
  const ALERT_SELECT = `SELECT al.*, COALESCE(c.name, '') AS customer_name, COALESCE(ck.type, '') AS check_type
                          FROM rmm_alerts al LEFT JOIN customers c ON c.id = al.customer_id
                          LEFT JOIN rmm_checks ck ON ck.id = al.check_id`;
  const liveOrAll = (status) => (status === "all" ? "TRUE" : status === "resolved" ? "al.status = 'resolved'" : "al.status IN ('open','acknowledged','suppressed')");

  app.get("/api/customers/:id/alerts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { offset, limit } = page(req);
    const { rows } = await pool.query(
      `${ALERT_SELECT} WHERE al.customer_id = $1 AND ${liveOrAll(String(req.query.status || ""))} AND ${alive("al.customer_id", scopeOf(req))}
        ORDER BY al.status = 'resolved', al.opened_at DESC LIMIT $2 OFFSET $3`,
      [req.params.id, limit, offset]
    );
    res.json({ items: rows, hasMore: rows.length === limit });
  });

  // Alarm-Arbeitsliste (Tiefe-Runde R4): kundenübergreifend, gefiltert, seitenweise, mit
  // Gesamtzahl. Ohne Filter verhält sich die Route wie bisher (lebende Alarme, nach Schwere).
  //   status    live (offen/bestätigt/unterdrückt; Vorgabe der API) | active (offen/bestätigt — so zählen Seitenleiste, Reiter und
  //             Karten: ein unterdrückter Alarm ruht und zählt nicht) | open | acknowledged | suppressed | resolved | all
  //   severity  Liste mit Komma (critical,error)       check_type  Check-Art (rmm_checks.type)
  //   customer_id, device_id, age_hours (älter als … Stunden), q (Titel, Gerät, Kunde), id (genau einer)
  const STATUS_SQL = {
    live: "al.status IN ('open','acknowledged','suppressed')", active: "al.status IN ('open','acknowledged')", all: "TRUE",
    open: "al.status = 'open'", acknowledged: "al.status = 'acknowledged'", suppressed: "al.status = 'suppressed'", resolved: "al.status = 'resolved'",
  };
  function alertFilter(query, sc) {
    const where = [alive("al.customer_id", sc)];
    const params = [];
    const add = (v) => { params.push(v); return `$${params.length}`; };
    const status = Object.prototype.hasOwnProperty.call(STATUS_SQL, String(query.status || "")) ? String(query.status) : "live";
    where.push(STATUS_SQL[status]);
    const sev = String(query.severity || "").split(",").filter((s) => checks.SEVERITIES.includes(s));
    if (sev.length) where.push(`al.severity = ANY(${add(sev)}::text[])`);
    if (intId(query.customer_id)) where.push(`al.customer_id = ${add(intId(query.customer_id))}`);
    if (intId(query.device_id)) where.push(`al.general_device_id = ${add(intId(query.device_id))}`);
    if (intId(query.id)) where.push(`al.id = ${add(intId(query.id))}`);
    if (query.check_type && checks.CHECK_TYPES[String(query.check_type)]) where.push(`ck.type = ${add(String(query.check_type))}`);
    const age = Number(query.age_hours);
    if (Number.isFinite(age) && age > 0 && age <= 24 * 366) where.push(`al.opened_at < now() - (${add(String(age))} || ' hours')::interval`);
    const q = String(query.q || "").trim().slice(0, 100);
    if (q) {
      const p = add(`%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`);
      where.push(`(al.title ILIKE ${p} OR al.device_name ILIKE ${p} OR c.name ILIKE ${p} OR al.note ILIKE ${p})`);
    }
    return { where, params, status };
  }

  app.get("/api/rmm/alerts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { offset, limit } = page(req);
    const f = alertFilter({ ...req.query, status: req.query.status === "" || req.query.status === undefined ? "live" : req.query.status }, scopeOf(req));
    const p = f.params.length;
    const { rows } = await pool.query(
      `SELECT al.*, COALESCE(c.name, '') AS customer_name, COALESCE(ck.type, '') AS check_type,
              (gd.id IS NOT NULL AND ${maintenance.DEVICE_IN_MAINTENANCE_SQL("gd")}) AS in_maintenance,
              CASE WHEN al.kind = 'incident' THEN COALESCE((SELECT i.id FROM rmm_incidents i WHERE i.alert_id = al.id LIMIT 1),
                -- Köder-Alarm während eines schon offenen Vorfalls (Paket H4): über seine Treffer verbunden.
                (SELECT h.incident_id FROM rmm_canary_hits h WHERE h.alert_id = al.id AND h.incident_id IS NOT NULL ORDER BY h.id DESC LIMIT 1)) END AS incident_id,
              count(*) OVER ()::int AS total_count
         FROM rmm_alerts al LEFT JOIN customers c ON c.id = al.customer_id
         LEFT JOIN rmm_checks ck ON ck.id = al.check_id
         LEFT JOIN general_devices gd ON gd.id = al.general_device_id
        WHERE ${f.where.join(" AND ")}
        ORDER BY al.status = 'resolved', CASE al.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, al.opened_at DESC, al.id DESC
        LIMIT $${p + 1} OFFSET $${p + 2}`,
      [...f.params, limit, offset]
    );
    const total = rows.length ? rows[0].total_count : 0;
    for (const r of rows) delete r.total_count;
    // meta=1: Check-Arten für den Filter der Arbeitsliste (spart dort den Aufruf von /api/rmm/checks).
    const meta = req.query.meta === "1" ? { types: Object.fromEntries(Object.entries(checks.CHECK_TYPES).map(([k, t]) => [k, t.label])) } : {};
    res.json({ items: rows, total, offset, limit, hasMore: offset + rows.length < total, ...meta });
  });

  // Ein Übergang für einen oder viele Alarme. Nur Alarme, die im passenden Zustand sind, werden
  // geändert; der Rest zählt als "übersprungen". until (ISO) oder hours bestimmen das Ende einer
  // Unterdrückung (1 h bis 30 Tage). note: Notiz, die zusammen mit dem Übergang gespeichert wird
  // ("quittieren mit Notiz").
  function suppressInterval(body) {
    if (body && body.until) {
      const until = new Date(body.until);
      if (Number.isNaN(until.getTime())) return { error: "Ungültiges Ende der Unterdrückung." };
      const h = (until.getTime() - Date.now()) / 3600000;
      if (h < 0.25 || h > 24 * 30) return { error: "Unterdrücken: 15 Minuten bis 30 Tage." };
      return { seconds: Math.round(h * 3600), label: `bis ${until.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}` };
    }
    const hours = Math.min(24 * 30, Math.max(1, parseInt(body?.hours, 10) || 24));
    return { seconds: hours * 3600, label: `für ${hours} h` };
  }

  // Re-Audit R1 (N9, N10): Sonderalarme (Vorfall, Gesundheits-Tor, Standort offline) lassen sich
  // nicht von Hand auflösen — sie schließen mit ihrem Zustand (lib/alert-kinds.js); sie zählen als
  // übersprungen (special). Von Hand aufgelöste Alarme mit Ticket melden das an tickets (interne
  // Notiz „von Hand aufgelöst von …"; lösen nur nach der Einstellung „automatisch lösen").
  async function transitionAlerts(ids, action, body, actor, sc) {
    const t = ALERT_TRANSITIONS[action];
    const sup = t.to === "suppressed" ? suppressInterval(body) : { seconds: 0, label: "" };
    if (sup.error) return { error: sup.error };
    const note = body && typeof body.note === "string" ? body.note.trim().slice(0, 1000) : null;
    let special = [];
    if (t.to === "resolved") {
      special = (await pool.query(`SELECT id, kind FROM rmm_alerts WHERE id = ANY($1::int[]) AND kind = ANY($2::text[])`, [ids, alertKinds.SPECIAL_KINDS])).rows;
      if (special.length) ids = ids.filter((id) => !special.some((s) => s.id === id));
      if (!ids.length) return { rows: [], special };
    }
    const { rows } = await pool.query(
      `UPDATE rmm_alerts SET status = $2,
              acknowledged_at = CASE WHEN $2 = 'acknowledged' THEN now() ELSE acknowledged_at END,
              acknowledged_by = CASE WHEN $2 = 'acknowledged' THEN $3 ELSE acknowledged_by END,
              resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE resolved_at END,
              resolved_by = CASE WHEN $2 = 'resolved' THEN $3 ELSE resolved_by END,
              suppressed_until = CASE WHEN $2 = 'suppressed' THEN now() + ($4 || ' seconds')::interval ELSE NULL END,
              note = CASE WHEN $6::text IS NULL OR $6 = '' THEN note ELSE $6 END,
              note_by = CASE WHEN $6::text IS NULL OR $6 = '' THEN note_by ELSE $3 END,
              note_at = CASE WHEN $6::text IS NULL OR $6 = '' THEN note_at ELSE now() END
        WHERE id = ANY($1::int[]) AND status = ANY($5::text[]) AND ${alive("customer_id", sc)} RETURNING *`,
      [ids, t.to, actor, String(sup.seconds), t.from, note]
    );
    for (const a of rows) {
      await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_alerts", entityName: a.device_name, action: `alert-${t.to}`,
        deviceId: a.general_device_id || undefined, actor,
        detail: `${a.title} (Alarm #${a.id})${t.to === "suppressed" ? ` ${sup.label}` : ""}${note ? ` — Notiz: ${note.slice(0, 200)}` : ""}` });
    }
    if (t.to === "resolved") {
      const events = rows.filter((a) => a.ticket_url).map((a) => ({
        alertId: a.id, state: "resolved", note: `Von Hand aufgelöst von ${actor}${note ? `: ${note.slice(0, 300)}` : ""}`,
      }));
      if (events.length) await alertTickets.flush(pool, events, { logAudit }).catch((err) => console.error("Alarm-Ticket (von Hand aufgelöst):", err.message));
    }
    return { rows, special };
  }

  // Sammelaktion (R4): höchstens 500 Alarme je Aufruf.
  app.post("/api/rmm/alerts/bulk", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const action = String(req.body?.action || "");
    if (!Object.prototype.hasOwnProperty.call(ALERT_TRANSITIONS, action)) return res.status(400).json({ error: "Unbekannte Aktion." });
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ error: "Keine Alarme gewählt." });
    if (ids.length > 500) return res.status(400).json({ error: "Höchstens 500 Alarme auf einmal." });
    // Kundenkreis: liegt ein gewählter Alarm außerhalb, wird die ganze Sammelaktion abgelehnt (404).
    const sc = scopeOf(req);
    await requireRows(sc, pool, "rmm_alerts", ids);
    const out = await transitionAlerts(ids, action, req.body, currentUser(req), sc);
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ updated: out.rows.length, skipped: ids.length - out.rows.length, ids: out.rows.map((a) => a.id), special: out.special.length });
  });

  // Notiz und Zuständiger je Alarm (R4). Leerer Text löscht.
  app.patch("/api/alerts/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const id = intId(req.params.id);
    const b = req.body || {};
    const hasNote = typeof b.note === "string";
    const hasAssignee = typeof b.assignee === "string";
    if (!id || (!hasNote && !hasAssignee)) return res.status(400).json({ error: "Notiz oder Zuständiger fehlt." });
    const actor = currentUser(req);
    const { rows } = await pool.query(
      `UPDATE rmm_alerts SET
              note = CASE WHEN $2 THEN $3 ELSE note END,
              note_by = CASE WHEN $2 THEN $6 ELSE note_by END,
              note_at = CASE WHEN $2 THEN now() ELSE note_at END,
              assignee = CASE WHEN $4 THEN $5 ELSE assignee END
        WHERE id = $1 AND ${alive("customer_id", scopeOf(req))} RETURNING *`,
      [id, hasNote, hasNote ? b.note.trim().slice(0, 1000) : "", hasAssignee, hasAssignee ? b.assignee.trim().slice(0, 120) : "", actor]);
    if (!rows[0]) return res.status(404).json({ error: "Alarm nicht gefunden." });
    const a = rows[0];
    await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_alerts", entityName: a.device_name, action: "alert-noted",
      deviceId: a.general_device_id || undefined, actor,
      detail: `${a.title} (Alarm #${a.id})${hasNote ? ` — Notiz: ${a.note.slice(0, 200) || "(gelöscht)"}` : ""}${hasAssignee ? ` — zuständig: ${a.assignee || "niemand"}` : ""}` });
    res.json(a);
  });

  // Verlauf eines Alarms aus dem Audit (R4): alles mit "Alarm #id" im Text, dazu die Einträge der
  // Check-Engine (öffnen, eskalieren, auflösen) für dasselbe Gerät seit dem Öffnen.
  app.get("/api/alerts/:id/history", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const a = id ? (await pool.query(
      `SELECT al.*, COALESCE(c.name, '') AS customer_name, COALESCE(ck.type, '') AS check_type
         FROM rmm_alerts al LEFT JOIN customers c ON c.id = al.customer_id LEFT JOIN rmm_checks ck ON ck.id = al.check_id
        WHERE al.id = $1 AND ${alive("al.customer_id", scopeOf(req))}`, [id])).rows[0] : null;
    if (!a) return res.status(404).json({ error: "Alarm nicht gefunden." });
    const { rows } = await pool.query(
      `SELECT created_at, action, detail, actor FROM audit_log
        WHERE entity_type = 'rmm_alerts'
          AND (detail LIKE $1
               OR (device_id = $2 AND created_at >= $3::timestamptz - interval '1 minute'
                   AND ($4::timestamptz IS NULL OR created_at <= $4::timestamptz + interval '1 minute')
                   AND actor = 'system' AND left(detail, length($5)) = $5))
        ORDER BY created_at, id LIMIT 200`,
      [`%(Alarm #${a.id})%`, a.general_device_id, a.opened_at, a.resolved_at, a.title]);
    // P1-3 (Szenario 4): Bluescreen-Schleife nach einem Update — am Alarm steht, was auf dem Gerät
    // in den 24 Stunden davor installiert wurde.
    const recentPatches = a.general_device_id ? (await pool.query(
      `SELECT p.update_id, p.kb, p.title, p.status, p.installed_at
         FROM rmm_device_patches p JOIN rmm_agents ag ON ag.id = p.agent_id AND ag.general_device_id = $1
        WHERE p.installed_at IS NOT NULL AND p.installed_at <= $2::timestamptz + interval '5 minutes'
          AND p.installed_at > $2::timestamptz - interval '24 hours'
        ORDER BY p.installed_at DESC LIMIT 10`, [a.general_device_id, a.opened_at])).rows : [];
    const incident = a.kind === "incident" ? (await pool.query(
      `SELECT COALESCE((SELECT id FROM rmm_incidents WHERE alert_id = $1 LIMIT 1),
                       (SELECT incident_id FROM rmm_canary_hits WHERE alert_id = $1 AND incident_id IS NOT NULL ORDER BY id DESC LIMIT 1)) AS id`,
      [a.id])).rows.find((r) => r.id) || null : null;
    res.json({ alert: a, items: rows, recentPatches, incidentId: incident ? incident.id : null });
  });

  app.post("/api/alerts/:id/:action", async (req, res) => {
    // hasOwnProperty: "constructor"/"__proto__" als :action trafen sonst den Objekt-Prototyp (Audit 2026-09-23).
    const t = Object.prototype.hasOwnProperty.call(ALERT_TRANSITIONS, req.params.action) ? ALERT_TRANSITIONS[req.params.action] : null;
    if (!t) return res.status(404).json({ error: "Unbekannte Aktion." });
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const id = intId(req.params.id);
    if (!id) return res.status(404).json({ error: "Alarm nicht gefunden." });
    const out = await transitionAlerts([id], req.params.action, req.body, currentUser(req), scopeOf(req));
    if (out.error) return res.status(400).json({ error: out.error });
    if (out.special.length) return res.status(409).json({ error: alertKinds.resolveRefusal(out.special[0]), code: "special-alert" });
    if (out.rows.length === 0) return res.status(409).json({ error: "Dieser Übergang ist im aktuellen Zustand nicht möglich." });
    res.json(out.rows[0]);
  });

  // --- Checks (Kap. 66–68) ----------------------------------------------------------------------
  // Wie viele Geräte trifft ein Check jetzt (R5: "trifft n Geräte")? Ein Schnappschuss für alle
  // Checks, Ausnahmen abgezogen. SNMP-Checks zählen ihre SNMP-Ziele.
  // Der Schnappschuss aller Geräte ist teuer (LATERAL je Gerät) — 60 s zwischengespeichert, die
  // Zahl ist eine Orientierung, keine Buchhaltung.
  let snapCache = { at: 0, items: null };
  // Kundenkreis: ein globaler Check zählt nur Geräte und SNMP-Ziele der sichtbaren Kunden (der
  // Zwischenspeicher hält alle Geräte; gefiltert wird je Anfrage).
  async function matchCounts(items, sc) {
    if (!snapCache.items || snapCache.at < Date.now() - 60000) snapCache = { at: Date.now(), items: await monitor.loadSnapshots(pool, null) };
    const snapshots = sc.filterRows(snapCache.items, "customer_id");
    const groupIds = [...new Set(items.map((c) => c.scope_group_id).filter(Boolean))];
    const groups = new Map(groupIds.length
      ? (await pool.query(`SELECT id, rules FROM rmm_device_groups WHERE id = ANY($1::int[])`, [groupIds])).rows.map((g) => [g.id, g]) : []);
    const now = Date.now();
    const groupMatch = (gid, dev) => { const g = groups.get(gid); return !!g && deviceGroups.matchesGroup(g.rules, dev, now); };
    const excluded = new Set((await pool.query(`SELECT check_id, general_device_id FROM rmm_check_overrides WHERE mode = 'exclude'`)).rows
      .map((o) => `${o.check_id}:${o.general_device_id}`));
    const snmp = (await pool.query(
      `SELECT t.customer_id, count(DISTINCT t.general_device_id)::int AS n,
              count(DISTINCT t.general_device_id) FILTER (WHERE t.oid_profile_id IS NOT NULL)::int AS n_oid FROM rmm_snmp_targets t
         JOIN customers c ON c.id = t.customer_id AND c.deleted_at IS NULL WHERE t.enabled AND ${sc.sql("t.customer_id")} GROUP BY t.customer_id`)).rows;
    const out = new Map();
    for (const c of items) {
      if (checks.SNMP_TYPES.includes(c.type)) {
        // snmp_oid_threshold trifft nur Ziele mit OID-Profil (Agent 2.9, Nr. 16).
        const key = c.type === "snmp_oid_threshold" ? "n_oid" : "n";
        out.set(c.id, snmp.filter((s) => c.customer_id === null || s.customer_id === c.customer_id).reduce((n, s) => n + s[key], 0));
        continue;
      }
      out.set(c.id, snapshots.filter((d) => checks.checkApplies(c, d, { groupMatch }) && !excluded.has(`${c.id}:${d.id}`)).length);
    }
    return out;
  }

  app.get("/api/rmm/checks", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const sc = scopeOf(req);
    // Globale Checks (customer_id NULL) bleiben lesbar; ihre Zähler (offene Alarme, Treffer) zählen
    // nur sichtbare Kunden.
    const { rows } = await pool.query(
      `SELECT ck.*, COALESCE(c.name, '') AS customer_name, g.name AS scope_group_name, l.name AS scope_location_name,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.check_id = ck.id AND al.status IN ('open','acknowledged') AND ${sc.sql("al.customer_id")}) AS open_alerts,
              -- Review W1 Nr. 3: Ausnahmen nur an Geräten sichtbarer Kunden zählen.
              (SELECT count(*)::int FROM rmm_check_overrides o JOIN general_devices ogd ON ogd.id = o.general_device_id
                WHERE o.check_id = ck.id AND ${sc.sql("ogd.customer_id")}) AS override_count
         FROM rmm_checks ck LEFT JOIN customers c ON c.id = ck.customer_id
         LEFT JOIN rmm_device_groups g ON g.id = ck.scope_group_id
         LEFT JOIN locations l ON l.id = ck.scope_location_id
        WHERE ${aliveOrGlobal("ck.customer_id", sc)}
        ORDER BY ck.customer_id NULLS FIRST, ck.name`
    );
    const counts = await matchCounts(rows, sc);
    for (const r of rows) {
      r.matches = counts.get(r.id) ?? 0;
      // Verwaister Bezug (Gruppe/Standort gelöscht): trifft kein Gerät mehr — die Oberfläche sagt das.
      r.scope_broken = (r.scope_group_id && !r.scope_group_name) || (r.scope_location_id && !r.scope_location_name) ? true : false;
    }
    res.json({
      items: rows, types: checks.CHECK_TYPES, severities: checks.SEVERITIES, paramFields: checks.PARAM_FIELDS,
      roles: policies.ROLES, roleGroups: Object.fromEntries(Object.entries(checks.ROLE_GROUPS).map(([k, v]) => [k, v.label])),
      templates: Object.fromEntries(Object.entries(checks.CHECK_TEMPLATES).map(([k, t]) => [k, { label: t.label, description: t.description, count: t.checks.length, names: t.checks.map((c) => c.name) }])),
      overridableParams: checks.OVERRIDABLE_PARAMS,
      remediationTypes: REMEDIATION_TYPES.map((t) => ({ type: t, label: commandState.commandDef(t)?.label || t })),
    });
  });

  // Befehle, die das Formular als Behebung anbietet (R5). Andere gehen weiter über die API.
  const REMEDIATION_TYPES = ["SERVICE_START", "SERVICE_RESTART", "RUN_SCRIPT"].filter((t) => commandState.commandDef(t));

  function checkBody(req) {
    const b = req.body || {};
    const role = String(b.scope_role || "");
    return {
      name: String(b.name || "").trim().slice(0, 120), type: String(b.type || ""),
      params: checks.normalizeParams(String(b.type || ""), b.params && typeof b.params === "object" ? b.params : {}),
      severity: String(b.severity || "warning"),
      // Ohne Angabe 3 Fehlmessungen; Hardware-Checks (Agent 2.9) urteilen je Tagesinventar — dort 1.
      failure_threshold: Number.isInteger(Number(b.failure_threshold)) ? Number(b.failure_threshold)
        : checks.CHECK_TYPES[String(b.type || "")]?.hardware ? 1 : 3,
      enabled: b.enabled !== false,
      customer_id: b.customer_id === null || b.customer_id === undefined || b.customer_id === "" ? null : intId(b.customer_id),
      remediation: b.remediation && typeof b.remediation === "object" ? b.remediation : null,
      scope_role: role,
      scope_group_id: intId(b.scope_group_id),
      scope_location_id: intId(b.scope_location_id),
      // Re-Audit R1, N1: „auch im Wartungsfenster melden". Ohne Angabe beim Anlegen: an für
      // Defender aus / Firewall aus (checks.ALWAYS_REPORT_TYPES), sonst aus.
      ignore_maintenance: b.ignore_maintenance === undefined || b.ignore_maintenance === null
        ? checks.ALWAYS_REPORT_TYPES.has(String(b.type || "")) : b.ignore_maintenance === true,
    };
  }

  // Geltungsbereich gegen die Datenbank: Gruppe vorhanden und für diesen Kunden sichtbar (global
  // oder desselben Kunden), Standort gehört dem Kunden. Fehlertext oder null.
  async function scopeError(c) {
    const pure = checks.validateScope(c, policies.ROLES);
    if (pure) return pure;
    if (c.scope_group_id) {
      const g = (await pool.query(`SELECT customer_id FROM rmm_device_groups WHERE id = $1`, [c.scope_group_id])).rows[0];
      if (!g) return "Gruppe nicht gefunden.";
      if (g.customer_id && g.customer_id !== c.customer_id) return "Die Gruppe gehört zu einem anderen Kunden als der Check.";
    }
    if (c.scope_location_id) {
      const l = (await pool.query(`SELECT customer_id FROM locations WHERE id = $1`, [c.scope_location_id])).rows[0];
      if (!l) return "Standort nicht gefunden.";
      if (l.customer_id !== c.customer_id) return "Der Standort gehört zu einem anderen Kunden.";
    }
    return null;
  }

  // Automatische Behebung (Kap. 71): ein einzelner Schritt wie in einem Job. Braucht das Recht,
  // Automatik zu bearbeiten, UND das Recht des Schritts selbst — die Behebung läuft später ohne
  // Menschen, also zählt die Prüfung jetzt. Geheime Parameter gehen hier nicht: eine Behebung
  // wird bei jedem Alarm neu erzeugt und hätte keinen Ort, an dem der Wert sicher wartet.
  // Prüfskript eines script_check (Review 2026-09-23, Befund 8): dieselben Regeln wie für Skripte
  // in Jobs und Behebungen — Version vorhanden und nicht archiviert, kundeneigenes Skript nur im
  // Check desselben Kunden, Recht zum Ausführen. Pflichtparameter ohne Vorgabe gehen nicht: ein
  // Prüflauf hat niemanden, der sie ausfüllt.
  async function checkScriptCheck(req, c) {
    if (c.type !== "script_check") return null;
    if (!hasPermission(req, "rmm.script.run")) return { error: "Für ein Prüfskript fehlt das Recht rmm.script.run.", status: 403 };
    const v = (await pool.query(
      `SELECT v.parameters, s.customer_id, s.archived_at FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [Number(c.params.versionId)])).rows[0];
    if (!v) return { error: "Skriptversion nicht gefunden." };
    if (v.archived_at) return { error: "Das Skript ist archiviert." };
    if (v.customer_id && v.customer_id !== c.customer_id) return { error: "Ein kundeneigenes Skript geht nur in einem Check desselben Kunden." };
    const missing = (v.parameters || []).filter((p) => p.required && p.default === undefined);
    if (missing.length) return { error: `Das Prüfskript hat Pflichtparameter ohne Vorgabe (${missing.map((p) => p.name).join(", ")}).` };
    return null;
  }

  // Prüfungen vom Gerät aus (Audit K5): Ereignisprotokoll lesen bzw. ins Kunden-Netz greifen ist
  // dasselbe wie die Werkzeuge dafür — also dasselbe Recht wie dort, nicht nur rmm.checks.edit.
  const PROBE_PERMS = { eventlog_match: "rmm.eventlog.read", ping_host: "rmm.network.scan", tcp_port: "rmm.network.scan", http_check: "rmm.network.scan", cert_expiry: "rmm.network.scan",
    local_cert_expiry: "rmm.service.read", dns_resolve: "rmm.network.scan" };
  function probePermError(req, type) {
    const perm = PROBE_PERMS[type];
    if (!perm || hasPermission(req, perm)) return null;
    return { status: 403, error: `Für die Prüfung „${(checks.CHECK_TYPES[type] || {}).label || type}" fehlt das Recht (${perm}).` };
  }

  // Checks für ALLE Kunden (customer_id NULL) laufen auf jedem Gerät jedes Kunden — anlegen und
  // ändern darf sie nur, wer das Massenrecht hat (Audit K5, Nutzerentscheidung 2026-12-03), wie bei
  // Automatik-Regeln (automation-routes.js). Ausschalten bleibt frei.
  const GLOBAL_CHECK_DENIED = "Checks für alle Kunden darf nur anlegen und ändern, wer das Recht „Massen-Neustarts ohne Obergrenze“ (rmm.mass.unlimited) hat — sonst bitte einen Kunden wählen.";
  const globalCheckError = (req, ...customerIds) => (customerIds.some((id) => id === null || id === undefined) && !hasPermission(req, "rmm.mass.unlimited")
    ? { status: 403, error: GLOBAL_CHECK_DENIED } : null);

  async function prepareRemediation(req, raw, customerId) {
    if (!raw) return { remediation: null };
    if (!hasPermission(req, "rmm.automation.edit")) return { error: "Für eine automatische Behebung fehlt das Recht (rmm.automation.edit).", status: 403 };
    const versionLookup = async (id) => (id ? (await pool.query(
      `SELECT v.*, s.customer_id AS script_customer_id, s.archived_at FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [id])).rows[0] || null : null);
    const catalogLookup = async (id) => (Number.isInteger(id) && id > 0 ? (await pool.query(
      `SELECT * FROM rmm_software_catalog WHERE id = $1 AND archived_at IS NULL`, [id])).rows[0] || null : null);
    const prepared = await jobEngine.prepareSteps([raw], versionLookup, commandState, { catalogLookup });
    if (prepared.error) return { error: prepared.error.replace("Schritt 1: ", "Behebung: ") };
    if (Object.keys(prepared.secrets).length) return { error: "Behebung: geheime Parameter sind hier nicht möglich." };
    const step = prepared.steps[0];
    const def = commandState.commandDef(step.type);
    if (!hasPermission(req, def.permission)) return { error: `Für die Behebung „${def.label}" fehlt das Recht.`, status: 403 };
    if (step.type === "RUN_SCRIPT") {
      const v = await versionLookup(step.params.versionId);
      if (v.script_customer_id && v.script_customer_id !== customerId) return { error: "Behebung: kundeneigenes Skript passt nicht zum Check." };
    }
    if (step.catalogCustomerId && step.catalogCustomerId !== customerId) return { error: "Behebung: kundeneigenes Katalogpaket passt nicht zum Check." };
    return { remediation: step };
  }

  // Passt eine GESPEICHERTE Behebung (Schritt aus prepareRemediation) zum Kunden des Checks?
  // Fehlertext oder null. customerId null = Check für alle Kunden.
  async function remediationScopeError(step, customerId) {
    let owner = null, what = "";
    if (step.type === "RUN_SCRIPT") {
      const v = (await pool.query(
        `SELECT s.customer_id, s.name FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
        [Number(step.params?.versionId)])).rows[0];
      if (v && v.customer_id) { owner = v.customer_id; what = `das kundeneigene Skript „${v.name}“`; }
    }
    if (!owner && step.catalogCustomerId) { owner = step.catalogCustomerId; what = "ein kundeneigenes Katalogpaket"; }
    if (!owner || owner === customerId) return null;
    const name = (await pool.query(`SELECT name FROM customers WHERE id = $1`, [owner])).rows[0]?.name || `#${owner}`;
    return `Die Behebung nutzt ${what} von „${name}“. ${customerId === null ? "Für alle Kunden" : "Bei einem anderen Kunden"} ` +
      `liefe es auf fremden Geräten. Entferne zuerst die Behebung oder wähle ein Skript, das allen Kunden gehört.`;
  }

  // --- Bedenkzeit für Checks (Härtung Welle 3, lib/rmm-hold.js) ---------------------------------
  // Prüfskripte (source 'check') und Behebungen (source 'automation') laufen ohne Menschen auf allen
  // Geräten im Geltungsbereich — deshalb wird die ANLAGE bzw. ÄNDERUNG eines Checks gehalten, dessen
  // Skriptversion bei einem Kunden mit Bedenkzeit noch nie erfolgreich lief (wie Jobs, jobs-routes.js).
  // Bis zum Ablauf überspringen Check-Lauf und Agenten-Watchliste den Check (hold_id).
  const scriptVersionsOf = (type, params, remediation) => [
    ...(type === "script_check" && params && params.versionId ? [Number(params.versionId)] : []),
    ...(remediation && remediation.type === "RUN_SCRIPT" && remediation.params ? [Number(remediation.params.versionId)] : []),
  ].filter((n) => Number.isInteger(n) && n > 0);
  async function checkRisk(customerId, versions) {
    if (!versions.length) return null;
    const ids = customerId ? [customerId]
      : (await pool.query(`SELECT customer_id FROM rmm_hold_settings WHERE enabled`)).rows.map((r) => r.customer_id);
    const enabled = [...(await rmmHold.enabledCustomers(pool, ids))];
    if (!enabled.length) return null;
    for (const v of versions) {
      const known = await rmmHold.knownScriptCustomers(pool, v, enabled);
      if (enabled.some((id) => !known.has(id))) return { riskClass: "new-script" };
    }
    return null;
  }
  // write(holdId) schreibt den Check gleich MIT hold_id — kein Moment ohne Bedenkzeit.
  async function holdCheck(req, customerId, name, write) {
    let result;
    const { hold } = await rmmHold.createHold(pool, {
      kind: "check", customerId, riskClass: "check", requestedBy: currentUser(req), summary: `Check „${name}"`,
    }, { logAudit, attach: async (h) => { result = await write(h.id); } });
    return { result, hold };
  }

  app.post("/api/rmm/checks", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const c = checkBody(req);
    // Kundenkreis: Check für einen fremden Kunden → wie ein unbekannter Kunde; für alle Kunden (NULL)
    // nur Unbeschränkte (für sie bleibt alles wie bisher).
    if (!allows(scopeOf(req), c.customer_id)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const err = checks.validateCheck(c) || (await scopeError(c));
    if (err) return res.status(400).json({ error: err });
    const sc = globalCheckError(req, c.customer_id) || (await checkScriptCheck(req, c)) || probePermError(req, c.type);
    if (sc) return res.status(sc.status || 400).json({ error: sc.error });
    const rem = await prepareRemediation(req, c.remediation, c.customer_id);
    if (rem.error) return res.status(rem.status || 400).json({ error: rem.error });
    const risk = c.enabled ? await checkRisk(c.customer_id, scriptVersionsOf(c.type, c.params, rem.remediation)) : null;
    const insert = async (holdId) => (await pool.query(
      `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by, remediation,
                               scope_role, scope_group_id, scope_location_id, ignore_maintenance, hold_id, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$8) RETURNING *`,
      [c.customer_id, c.name, c.type, JSON.stringify(c.params), c.severity, c.failure_threshold, c.enabled, currentUser(req),
       rem.remediation ? JSON.stringify(rem.remediation) : null, c.scope_role, c.scope_group_id, c.scope_location_id, c.ignore_maintenance, holdId]
    )).rows[0];
    const held = risk ? await holdCheck(req, c.customer_id, c.name, insert) : null;
    const row = held ? held.result : await insert(null);
    invalidateWatchCache();
    await logAudit(pool, { customerId: c.customer_id || undefined, entityType: "rmm_checks", entityName: c.name, action: "created", detail: `${c.type} ${JSON.stringify(c.params)}`, actor: currentUser(req) });
    if (held) return res.status(202).json({ ...row, ...rmmHold.heldResponse(held.hold) });
    res.json(row);
  });

  app.patch("/api/rmm/checks/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const cur = (await pool.query(`SELECT * FROM rmm_checks WHERE id = $1`, [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: "Check nicht gefunden." });
    const c = { ...cur, ...checkBody({ body: { ...cur, ...req.body } }) };
    // Kundenkreis: der Riegel prüft den bisherigen Kunden; ein Umzug zu einem fremden Kunden oder
    // auf „alle Kunden" ist für Beschränkte ebenfalls zu (Antwort wie bei einem unbekannten Kunden).
    if (!allows(scopeOf(req), c.customer_id)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const err = checks.validateCheck(c) || (await scopeError(c));
    if (err) return res.status(400).json({ error: err });
    // Ein globaler Check (bisher oder künftig) bleibt nur ohne das Massenrecht änderbar, wenn er
    // danach AUS ist.
    const globalErr = c.enabled ? globalCheckError(req, cur.customer_id, c.customer_id) : null;
    if (globalErr) return res.status(globalErr.status).json({ error: globalErr.error });
    const scChecked = Boolean(req.body && (req.body.params || req.body.type || Object.prototype.hasOwnProperty.call(req.body, "customer_id")));
    if (scChecked) {
      const sc = await checkScriptCheck(req, c);
      if (sc) return res.status(sc.status || 400).json({ error: sc.error });
    }
    // Audit C5: Was die gespeicherte Behebung bzw. das Prüfskript auf mehr oder andere Geräte bringt
    // (Kunde, Geltungsbereich, Art, Parameter, Schwelle, Wiedereinschalten), verlangt dieselben Rechte
    // wie das Anlegen. Ausschalten und reine Namens-/Schweregrad-Änderungen bleiben frei.
    const remInBody = Boolean(req.body && Object.prototype.hasOwnProperty.call(req.body, "remediation"));
    const sortedJson = (o) => JSON.stringify(o && typeof o === "object" ? Object.keys(o).sort().reduce((m, k) => { m[k] = o[k]; return m; }, {}) : o);
    const reachChanged = c.enabled && (
      (cur.customer_id ?? null) !== (c.customer_id ?? null) || String(cur.scope_role || "") !== c.scope_role
      || (cur.scope_group_id ?? null) !== c.scope_group_id || (cur.scope_location_id ?? null) !== c.scope_location_id
      || cur.type !== c.type || sortedJson(checks.normalizeParams(cur.type, cur.params || {})) !== sortedJson(c.params)
      || Number(cur.failure_threshold) !== c.failure_threshold || !cur.enabled);
    if (reachChanged && cur.remediation && !remInBody) {
      const def = commandState.commandDef(cur.remediation.type);
      if (!hasPermission(req, "rmm.automation.edit")) return res.status(403).json({ error: "Der Check hat eine automatische Behebung — diese Änderung braucht das Recht rmm.automation.edit." });
      if (!def || !hasPermission(req, def.permission)) return res.status(403).json({ error: `Für die Behebung „${def ? def.label : cur.remediation.type}" fehlt das Recht.` });
    }
    const probe = reachChanged ? probePermError(req, c.type) : null;
    if (probe) return res.status(probe.status).json({ error: probe.error });
    if (reachChanged && c.type === "script_check" && !scChecked) {
      const sc = await checkScriptCheck(req, c);
      if (sc) return res.status(sc.status || 400).json({ error: sc.error });
    }
    // Die Behebung selbst nur prüfen, wenn sie mitgeschickt wurde — Ausschalten oder Umbenennen soll
    // nicht an einem Recht scheitern, das der Nutzer für die bestehende Behebung nicht hat (Reichweite: oben).
    let remediation = cur.remediation;
    if (remInBody) {
      const rem = await prepareRemediation(req, c.remediation, c.customer_id);
      if (rem.error) return res.status(rem.status || 400).json({ error: rem.error });
      remediation = rem.remediation;
    } else if (remediation && (cur.customer_id ?? null) !== (c.customer_id ?? null)) {
      // Tiefe-Runde R2: der Kunde wechselt (auch auf "alle"), die gespeicherte Behebung bleibt.
      // Ein kundeneigenes Skript oder Katalogpaket liefe danach auf fremden Geräten — ablehnen,
      // nicht still entfernen: der Nutzer soll wissen, dass die Behebung dann fehlt.
      const scopeErr = await remediationScopeError(remediation, c.customer_id);
      if (scopeErr) return res.status(400).json({ error: scopeErr });
    }
    // Bedenkzeit: nur wenn sich am Riskanten etwas ändert — neue Skriptversion (Prüfskript oder
    // Behebung), anderer Kunde oder Wiedereinschalten. Name, Schwelle, Schweregrad halten nicht.
    const oldVersions = scriptVersionsOf(cur.type, cur.params, cur.remediation).join(",");
    const newVersions = scriptVersionsOf(c.type, c.params, remediation);
    const riskyChange = c.enabled && (newVersions.join(",") !== oldVersions || (cur.customer_id ?? null) !== (c.customer_id ?? null) || !cur.enabled);
    const risk = riskyChange ? await checkRisk(c.customer_id, newVersions) : null;
    // Eine noch wartende Bedenkzeit gilt der alten Fassung: mit Audit abbrechen (die Zeile wird unten
    // ohnehin neu geschrieben, samt neuer oder ohne hold_id).
    if (cur.hold_id && (risk || riskyChange || !c.enabled)) {
      await rmmHold.cancelHold(pool, cur.hold_id, { user: currentUser(req), reason: "durch eine neuere Änderung ersetzt", logAudit });
    }
    const keepHold = cur.hold_id && !(risk || riskyChange || !c.enabled) ? cur.hold_id : null;
    const update = async (holdId) => (await pool.query(
      `UPDATE rmm_checks SET customer_id=$2, name=$3, type=$4, params=$5, severity=$6, failure_threshold=$7, enabled=$8, remediation=$9,
              scope_role=$10, scope_group_id=$11, scope_location_id=$12, ignore_maintenance=$13, hold_id=$14, updated_by=$15 WHERE id=$1 RETURNING *`,
      [cur.id, c.customer_id, c.name, c.type, JSON.stringify(c.params), c.severity, c.failure_threshold, c.enabled,
       remediation ? JSON.stringify(remediation) : null, c.scope_role, c.scope_group_id, c.scope_location_id, c.ignore_maintenance, holdId, currentUser(req)]
    )).rows;
    const held = risk ? await holdCheck(req, c.customer_id, c.name, update) : null;
    const rows = held ? held.result : await update(keepHold);
    // Neue Check-Art: eigene Schwellen je Gerät gehörten zur alten Art und passen nicht mehr.
    if (cur.type !== c.type) await pool.query(`DELETE FROM rmm_check_overrides WHERE check_id = $1 AND mode = 'threshold'`, [cur.id]);
    invalidateWatchCache();
    await logAudit(pool, { customerId: c.customer_id || undefined, entityType: "rmm_checks", entityName: c.name, action: "updated", detail: `${c.enabled ? "aktiv" : "deaktiviert"}; ${c.type} ${JSON.stringify(c.params)}${scopeText(c)}${c.ignore_maintenance ? "; meldet auch in Wartung" : ""}`, actor: currentUser(req) });
    if (held) return res.status(202).json({ ...rows[0], ...rmmHold.heldResponse(held.hold) });
    res.json(rows[0]);
  });

  app.delete("/api/rmm/checks/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const { rows } = await pool.query(`DELETE FROM rmm_checks WHERE id = $1 RETURNING name, customer_id`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Check nicht gefunden." });
    invalidateWatchCache();
    await logAudit(pool, { customerId: rows[0].customer_id || undefined, entityType: "rmm_checks", entityName: rows[0].name, action: "deleted", detail: "offene Alerts bleiben, verlieren aber ihren Check", actor: currentUser(req) });
    res.status(204).end();
  });

  function scopeText(c) {
    const parts = [];
    if (c.scope_role) parts.push(`Rolle ${checks.ROLE_GROUPS[c.scope_role]?.label || policies.ROLES[c.scope_role] || c.scope_role}`);
    if (c.scope_group_id) parts.push(`Gruppe #${c.scope_group_id}`);
    if (c.scope_location_id) parts.push(`Standort #${c.scope_location_id}`);
    return parts.length ? `; nur ${parts.join(", ")}` : "";
  }

  // --- Ausnahmen je Gerät (R5) ------------------------------------------------------------------
  app.get("/api/rmm/checks/:id/overrides", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const { rows } = await pool.query(
      `SELECT o.*, gd.name AS device_name, gd.customer_id, c.name AS customer_name
         FROM rmm_check_overrides o JOIN general_devices gd ON gd.id = o.general_device_id
         JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
        WHERE o.check_id = $1 AND ${scopeOf(req).sql("gd.customer_id")} ORDER BY lower(gd.name)`, [id]);
    res.json({ items: rows });
  });

  app.put("/api/rmm/checks/:id/overrides/:deviceId", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const check = (await pool.query(`SELECT * FROM rmm_checks WHERE id = $1`, [intId(req.params.id)])).rows[0];
    if (!check) return res.status(404).json({ error: "Check nicht gefunden." });
    const dev = (await pool.query(
      `SELECT gd.id, gd.name, gd.customer_id FROM general_devices gd JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL WHERE gd.id = $1`,
      [intId(req.params.deviceId)])).rows[0];
    if (!dev || !allows(scopeOf(req), dev.customer_id)) return res.status(404).json({ error: "Gerät nicht gefunden." });
    if (check.customer_id && check.customer_id !== dev.customer_id) return res.status(400).json({ error: "Das Gerät gehört nicht zum Kunden dieses Checks." });
    const v = checks.validateOverride(check, req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const o = v.value;
    await pool.query(
      `INSERT INTO rmm_check_overrides (check_id, general_device_id, mode, params, failure_threshold, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (check_id, general_device_id) DO UPDATE SET mode = EXCLUDED.mode, params = EXCLUDED.params,
         failure_threshold = EXCLUDED.failure_threshold, note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = now()`,
      [check.id, dev.id, o.mode, JSON.stringify(o.params), o.failure_threshold, o.note, currentUser(req)]);
    // Neue Schwelle: der Zähler beginnt neu, damit nicht ein Stand nach der alten Schwelle sofort
    // einen Alarm auslöst oder einen stehenden hält. Ausnehmen schließt einen lebenden Alarm im
    // nächsten Check-Lauf (rmm-monitor.js, resolveOutOfScope).
    await pool.query(`DELETE FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [check.id, dev.id]);
    await logAudit(pool, { customerId: dev.customer_id, entityType: "rmm_checks", entityName: check.name, action: "override-set", deviceId: dev.id,
      detail: `${dev.name}: ${o.mode === "exclude" ? "ausgenommen" : `eigene Schwelle ${JSON.stringify(o.params)}${o.failure_threshold ? `, ${o.failure_threshold}×` : ""}`}${o.note ? ` — ${o.note}` : ""}`,
      actor: currentUser(req) });
    res.json({ ok: true });
  });

  app.delete("/api/rmm/checks/:id/overrides/:deviceId", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const { rows } = await pool.query(
      `DELETE FROM rmm_check_overrides o USING rmm_checks ck, general_devices gd
        WHERE o.check_id = $1 AND o.general_device_id = $2 AND ck.id = o.check_id AND gd.id = o.general_device_id
          AND ${scopeOf(req).sql("gd.customer_id")}
        RETURNING ck.name AS check_name, gd.name AS device_name, gd.customer_id, gd.id AS device_id`,
      [intId(req.params.id), intId(req.params.deviceId)]);
    if (!rows[0]) return res.status(404).json({ error: "Ausnahme nicht gefunden." });
    await pool.query(`DELETE FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [intId(req.params.id), rows[0].device_id]);
    await logAudit(pool, { customerId: rows[0].customer_id, entityType: "rmm_checks", entityName: rows[0].check_name, action: "override-removed",
      deviceId: rows[0].device_id, detail: `${rows[0].device_name}: Ausnahme entfernt`, actor: currentUser(req) });
    res.status(204).end();
  });

  // --- Vorlagen (R5) ----------------------------------------------------------------------------
  // Legt die Checks einer Vorlage an — für einen Kunden oder alle. Idempotent über template_key:
  // was es (für diesen Kunden bzw. global) schon gibt, bleibt unberührt.
  app.post("/api/rmm/check-templates/:key/apply", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const key = String(req.params.key || "");
    const tpl = Object.prototype.hasOwnProperty.call(checks.CHECK_TEMPLATES, key) ? checks.CHECK_TEMPLATES[key] : null;
    if (!tpl) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    const customerId = req.body?.customer_id ? intId(req.body.customer_id) : null;
    if (req.body?.customer_id && !customerId) return res.status(400).json({ error: "Ungültiger Kunde." });
    if (!allows(scopeOf(req), customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const tplGlobal = globalCheckError(req, customerId);
    if (tplGlobal) return res.status(tplGlobal.status).json({ error: tplGlobal.error });
    if (customerId && !(await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId])).rowCount) {
      return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    const existing = new Set((await pool.query(
      `SELECT template_key FROM rmm_checks WHERE template_key <> '' AND customer_id IS NOT DISTINCT FROM $1`, [customerId])).rows.map((r) => r.template_key));
    const created = [];
    // P1-1/P1-6: Prüfskripte der Vorlage kommen aus der Skriptbibliothek — einmal global übernehmen
    // (bzw. auf die Bibliotheksfassung heben) und die Versionsnummer eintragen.
    const libVersions = new Map();
    for (const id of checks.templateLibraryIds(key)) {
      if (tpl.checks.every((t) => t.library !== id || existing.has(t.key))) continue;
      const v = await ensureLibraryVersion(pool, id, { actor: currentUser(req), logAudit });
      if (v.error) return res.status(500).json({ error: v.error });
      libVersions.set(id, v.versionId);
    }
    // Erst alles prüfen, dann Antrag und Checks anlegen — sonst bliebe bei einer fehlerhaften
    // Vorlage ein Antrag ohne Checks zurück (samt Meldung).
    const todo = [];
    for (const t of tpl.checks) {
      if (existing.has(t.key)) continue;
      const params = t.library ? { ...t.params, versionId: libVersions.get(t.library) } : t.params;
      const err = checks.validateCheck({ ...t, params, customer_id: customerId, scope_role: tpl.scope_role, enabled: true });
      if (err) return res.status(500).json({ error: `Vorlage fehlerhaft (${t.name}): ${err}` });
      todo.push({ t, params });
    }
    // Bedenkzeit: Prüfskripte der Vorlage, die bei einem Kunden mit Bedenkzeit noch nie erfolgreich
    // liefen → EIN Antrag für alle neu angelegten Checks dieser Vorlage (rmm_checks.hold_id).
    const insertAll = async (holdId) => {
      for (const { t, params } of todo) {
        await pool.query(
          `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by, scope_role, template_key, ticket_mode, ignore_maintenance, hold_id)
           VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, $9, $10, $11, $12)`,
          [customerId, t.name, t.type, JSON.stringify(checks.normalizeParams(t.type, params)), t.severity, t.failure_threshold, currentUser(req), tpl.scope_role, t.key, t.ticket_mode || "inherit",
           checks.templateAlwaysReports(key, t), t.library && holdId ? holdId : null]);
        created.push(t.name);
      }
    };
    // Mit Antrag über attach: scheitert ein INSERT, wird der Antrag 'failed' statt gemeldet.
    let templateHold = null;
    const risk = todo.some(({ t }) => t.library) ? await checkRisk(customerId, [...libVersions.values()]) : null;
    if (risk) {
      ({ hold: templateHold } = await rmmHold.createHold(pool, {
        kind: "check", customerId, riskClass: "check", requestedBy: currentUser(req), summary: `Check-Vorlage „${tpl.label}"`,
      }, { logAudit, attach: (h) => insertAll(h.id) }));
    } else {
      await insertAll(null);
    }
    if (created.length) invalidateWatchCache();
    await logAudit(pool, { customerId: customerId || undefined, entityType: "rmm_checks", entityName: tpl.label, action: "template-applied",
      detail: created.length ? `${created.length} Checks angelegt: ${created.join(", ")}`.slice(0, 2000) : "nichts angelegt (alles schon vorhanden)", actor: currentUser(req) });
    res.status(templateHold ? 202 : 200).json({ created: created.length, skipped: tpl.checks.length - created.length, ...(templateHold ? rmmHold.heldResponse(templateHold) : {}) });
  });

  // --- Geräterolle für viele Agenten (R3, Mehrfachauswahl in "Alle Geräte") ----------------------
  // Die Rolle entscheidet, welche Rollen-Richtlinie gilt ("Richtlinie zuweisen"). Leer = wieder
  // automatisch ableiten. Dieselbe Prüfung wie PUT /api/agents/:id/role, je Agent ein Audit.
  app.post("/api/rmm/agents/role", async (req, res) => {
    if (!requirePermission(req, res, "rmm.policies.edit")) return;
    const role = String(req.body?.role || "");
    if (role && !policies.ROLES[role]) return res.status(400).json({ error: "Unbekannte Geräterolle." });
    const ids = [...new Set((Array.isArray(req.body?.agentIds) ? req.body.agentIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ error: "Keine Geräte mit Agent gewählt." });
    if (ids.length > 1000) return res.status(400).json({ error: "Höchstens 1000 Geräte auf einmal." });
    const sc = scopeOf(req);
    await requireRows(sc, pool, "rmm_agents", ids);
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET role = $1 WHERE id = ANY($2::int[]) AND status <> 'revoked' AND ${alive("customer_id", sc)}
       RETURNING id, customer_id, hostname, general_device_id`, [role, ids]);
    for (const a of rows) {
      await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "role-set",
        agentId: a.id, deviceId: a.general_device_id || undefined, actor: currentUser(req),
        detail: role ? `Geräterolle ausdrücklich: ${policies.ROLES[role]} (Sammelaktion)` : "Geräterolle wieder automatisch (Sammelaktion)" });
    }
    res.json({ updated: rows.length, skipped: ids.length - rows.length, roles: policies.ROLES });
  });

  // --- Agent-Lebenszyklus (A2) -------------------------------------------------------------------
  // Veraltete Agenten (seit n Tagen still), Dubletten (gleiche MachineGuid oder SMBIOS-UUID, auch
  // über Kunden hinweg — geklonte Images), Enrollment-Profile mit Ablauf und der Papierkorb der
  // außer Betrieb genommenen Agenten (30 Tage wiederherstellbar).
  const SEEN_SQL = "COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)";
  const RETIRE_DAYS = 30;

  app.get("/api/rmm/agents/lifecycle", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const days = [30, 90, 180].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    // Kundenkreis: nur Agenten und Profile sichtbarer Kunden — auch die Dubletten-Suche läuft nur
    // über sie (sonst verriete eine Dublette den Hostnamen eines fremden Kunden).
    const sc = scopeOf(req);
    const base = `SELECT a.id, a.hostname, a.customer_id, c.name AS customer_name, a.general_device_id, a.status, a.agent_version,
                         a.machine_guid, a.smbios_uuid, a.serial, a.enrolled_at, ${SEEN_SQL} AS seen_at,
                         a.link_conflict_device_id, a.link_conflict_at,
                         (SELECT gd.name FROM general_devices gd WHERE gd.id = COALESCE(a.general_device_id, a.link_conflict_device_id)) AS device_name
                    FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL AND ${sc.sql("a.customer_id")}`;
    const [stale, dup, profiles, trash] = await Promise.all([
      pool.query(`${base} WHERE a.status <> 'revoked'
                    AND (${SEEN_SQL} < now() - ($1 || ' days')::interval OR (${SEEN_SQL} IS NULL AND a.enrolled_at < now() - ($1 || ' days')::interval))
                  ORDER BY ${SEEN_SQL} NULLS FIRST LIMIT 1000`, [String(days)]),
      pool.query(`WITH live AS (${base} WHERE a.status <> 'revoked'),
                       keys AS (SELECT 'machine_guid' AS kind, machine_guid AS value FROM live WHERE machine_guid <> '' GROUP BY 2 HAVING count(*) > 1
                                UNION ALL
                                SELECT 'smbios_uuid', smbios_uuid FROM live WHERE smbios_uuid <> '' GROUP BY 2 HAVING count(*) > 1
                                UNION ALL
                                -- P0-4: mehrere Agenten für ein Gerät — verknüpft oder als Konflikt
                                -- abgelegt (Registrierung/Wiederherstellung/Migration 040).
                                SELECT 'device', COALESCE(general_device_id, link_conflict_device_id)::text FROM live
                                 WHERE COALESCE(general_device_id, link_conflict_device_id) IS NOT NULL GROUP BY 2 HAVING count(*) > 1)
                  SELECT k.kind, k.value, l.* FROM keys k
                    JOIN live l ON (k.kind = 'machine_guid' AND l.machine_guid = k.value) OR (k.kind = 'smbios_uuid' AND l.smbios_uuid = k.value)
                                OR (k.kind = 'device' AND COALESCE(l.general_device_id, l.link_conflict_device_id)::text = k.value)
                  ORDER BY k.kind, k.value, l.seen_at DESC NULLS LAST LIMIT 1000`),
      pool.query(`SELECT p.id, p.name, p.customer_id, c.name AS customer_name, p.expires_at, p.use_count, p.max_uses, p.last_used_at,
                         p.auto_approve, p.purpose, p.token_hash
                    FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id AND c.deleted_at IS NULL
                   WHERE p.enabled AND p.revoked_at IS NULL AND ${sc.sql("p.customer_id")}
                   ORDER BY p.expires_at NULLS LAST, c.name LIMIT 500`),
      pool.query(`${base.replace("a.enrolled_at,", "a.enrolled_at, a.retired_at, a.retired_by,")}
                   WHERE a.retired_at IS NOT NULL AND a.retired_at > now() - interval '${RETIRE_DAYS} days' ORDER BY a.retired_at DESC`),
    ]);
    // Dubletten gruppieren: je Schlüssel die Agenten, der zuletzt gesehene zuerst.
    const groups = new Map();
    for (const r of dup.rows) {
      const k = `${r.kind}:${r.value}`;
      if (!groups.has(k)) groups.set(k, { kind: r.kind, value: r.value, agents: [] });
      const { kind: _k, value: _v, ...agent } = r;
      groups.get(k).agents.push(agent);
    }
    // Rollout-Fortschritt je Profil (P0-5): registriert, letzte 24 h, wartend, 429 seit dem Start.
    const stats = await enrollGuard.profileStats(pool, profiles.rows.map((p) => p.id));
    const nowMs = Date.now();
    for (const p of profiles.rows) {
      const st = stats.get(p.id) || { total: 0, last24h: 0, pending: 0 };
      const rej = enrollGuard.rejectedFor(p.token_hash);
      Object.assign(p, { agents_total: st.total, enrolled_24h: st.last24h, pending: st.pending, rejected_429: rej ? rej.n : 0 });
      // Restzeit als Wort (Paket H1), dieselbe Rechnung wie die Liste beim Kunden.
      enrollmentRoutes.withExpiry(p, nowMs);
      delete p.token_hash;
    }
    res.json({ days, stale: stale.rows, duplicates: [...groups.values()], profiles: profiles.rows, trash: trash.rows, retireDays: RETIRE_DAYS,
      pending: await pendingForClient(req, null) });
  });

  // --- Freigabe neuer Agenten (Tiefen-Audit A8, P0-5) -----------------------------------------------
  // Liste „wartet auf Freigabe" mit Hardware- und Netzdaten. Die Seriennummer (Identität) nur mit
  // rmm.agent.link, wie in der Agentenliste (server.js, Befund 5).
  async function pendingForClient(req, customerId) {
    const rows = scopeOf(req).filterRows(await enrollGuard.pendingList(pool, { customerId }), "customer_id");
    if (!hasPermission(req, "rmm.agent.link")) for (const r of rows) delete r.serial;
    return rows;
  }

  app.get("/api/rmm/agents/pending", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    res.json({ items: await pendingForClient(req, intId(req.query.customerId)) });
  });

  // Sammelfreigabe (höchstens 1000 auf einmal). Dasselbe Recht wie „Quarantäne aufheben".
  app.post("/api/rmm/agents/approve", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.quarantine")) return;
    const ids = Array.isArray(req.body?.agentIds) ? req.body.agentIds : [];
    if (!ids.length) return res.status(400).json({ error: "Keine Agenten gewählt." });
    if (ids.length > enrollGuard.APPROVE_MAX) return res.status(400).json({ error: `Höchstens ${enrollGuard.APPROVE_MAX} Agenten auf einmal.` });
    await requireRows(scopeOf(req), pool, "rmm_agents", ids);
    const out = await enrollGuard.approveAgents(pool, ids, { actor: currentUser(req), logAudit });
    res.json({
      approved: out.approved.length, skipped: out.skipped,
      linked: out.approved.filter((a) => a.linked).length, conflicts: out.approved.filter((a) => a.conflict).length,
    });
  });

  // Außer Betrieb nehmen: gesperrt wie POST /api/agents/:id/revoke, wartende Befehle weg, dazu im
  // Papierkorb (retired_at). Die Zeile bleibt; Wiederherstellen geht 30 Tage lang.
  app.post("/api/rmm/agents/retire", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.revoke")) return;
    const ids = [...new Set((Array.isArray(req.body?.agentIds) ? req.body.agentIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ error: "Keine Agenten gewählt." });
    if (ids.length > 1000) return res.status(400).json({ error: "Höchstens 1000 Agenten auf einmal." });
    const reason = String(req.body?.reason || "").trim().slice(0, 300);
    const actor = currentUser(req);
    const sc = scopeOf(req);
    await requireRows(sc, pool, "rmm_agents", ids);
    // Bedenkzeit (lib/rmm-hold.js): Agenten von Kunden mit Bedenkzeit gehen je Kunde in EINEN
    // Sammelantrag (kind agent_retire), die übrigen sofort — dieselbe Weiche wie beim Einzel-Sperren.
    const cand = (await pool.query(
      `SELECT id, customer_id, hostname FROM rmm_agents WHERE id = ANY($1::int[]) AND status <> 'revoked' AND ${alive("customer_id", sc)}`, [ids])).rows;
    const enabled = await rmmHold.enabledCustomers(pool, cand.map((a) => a.customer_id));
    const byCustomer = new Map();
    for (const a of cand.filter((x) => enabled.has(x.customer_id))) {
      if (!byCustomer.has(a.customer_id)) byCustomer.set(a.customer_id, []);
      byCustomer.get(a.customer_id).push(a);
    }
    const holds = [];
    for (const [customerId, list] of byCustomer) {
      const { hold } = await rmmHold.createHold(pool, {
        kind: "agent_retire", customerId, riskClass: "agent-retire", requestedBy: actor,
        summary: list.length === 1 ? `Agent ${list[0].hostname} außer Betrieb nehmen` : `${list.length} Agenten außer Betrieb nehmen`,
        detail: { agentIds: list.map((a) => a.id), hostnames: list.slice(0, 20).map((a) => a.hostname), reason },
      }, { logAudit });
      holds.push(hold);
    }
    const heldIds = new Set([...byCustomer.values()].flat().map((a) => a.id));
    const now = await retireNow(ids.filter((id) => !heldIds.has(id)), actor, reason, sc);
    const heldCount = heldIds.size;
    res.status(holds.length ? 202 : 200).json({
      retired: now, skipped: ids.length - now - heldCount, heldAgents: heldCount,
      ...(holds.length ? { ...rmmHold.heldResponse(holds[0]), holdIds: holds.map((h) => h.id),
        message: `${now ? `${now} sofort außer Betrieb. ` : ""}${heldCount} ${heldCount === 1 ? "Agent wartet" : "Agenten warten"} in der Bedenkzeit bis ${rmmHold.berlinTime(holds[0].hold_until)} Uhr; Admins und doku-Team sind benachrichtigt.` } : {}),
    });
  });

  // Die Außerbetriebnahme selbst (Route und Ablauf der Bedenkzeit). Liefert die Zahl der Agenten.
  async function retireNow(ids, actor, reason, sc) {
    if (!ids.length) return 0;
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET status = 'revoked', revoked_at = now(), retired_at = now(), retired_by = $2
        WHERE id = ANY($1::int[]) AND status <> 'revoked' AND ${alive("customer_id", sc)}
        RETURNING id, customer_id, hostname, general_device_id`, [ids, actor]);
    if (rows.length) {
      await pool.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now() WHERE agent_id = ANY($1::int[]) AND status IN ('held', 'queued', 'delivered')`,
        [rows.map((r) => r.id)]);
    }
    for (const a of rows) {
      await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "retired", agentId: a.id,
        deviceId: a.general_device_id || undefined, actor,
        detail: `Außer Betrieb genommen (Papierkorb, ${RETIRE_DAYS} Tage wiederherstellbar) — das Credential ist ab sofort ungültig${reason ? `; ${reason}` : ""}` });
    }
    return rows.length;
  }
  rmmHold.registerAction("agent_retire", async (hold) => {
    const d = hold.detail || {};
    const n = await retireNow(Array.isArray(d.agentIds) ? d.agentIds.map(Number) : [], hold.requested_by,
      `${d.reason ? `${d.reason} ` : ""}(nach Ablauf der Bedenkzeit)`, SYSTEM);
    return n ? { note: `${n} Agenten außer Betrieb` } : { error: "Alle Agenten fehlen oder sind schon gesperrt." };
  });

  // Wiederherstellen: nur aus dem Papierkorb und nur in Quarantäne — der Agent meldet wieder, holt
  // aber erst nach ausdrücklicher Freigabe Befehle ab.
  app.post("/api/rmm/agents/:id/restore", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.revoke")) return;
    // Ein aktiver Agent je Gerät (Migration 040): hat das Gerät inzwischen einen anderen aktiven
    // Agenten (etwa weil dieser hier beim Ersetzen außer Betrieb ging), kommt der wiederhergestellte
    // ohne Gerät zurück und steht mit ihm als Konflikt in der Dublettenliste.
    const TAKEN = `EXISTS (SELECT 1 FROM rmm_agents o WHERE o.general_device_id = a.general_device_id AND o.id <> a.id
                              AND o.status IN ('active', 'quarantined'))`;
    const { rows } = await pool.query(
      `UPDATE rmm_agents a SET status = 'quarantined', revoked_at = NULL, retired_at = NULL, retired_by = '',
              link_conflict_device_id = CASE WHEN ${TAKEN} THEN a.general_device_id ELSE a.link_conflict_device_id END,
              link_conflict_at = CASE WHEN ${TAKEN} THEN now() ELSE a.link_conflict_at END,
              general_device_id = CASE WHEN ${TAKEN} THEN NULL ELSE a.general_device_id END
        WHERE a.id = $1 AND a.retired_at IS NOT NULL AND a.retired_at > now() - interval '${RETIRE_DAYS} days' AND ${alive("a.customer_id", scopeOf(req))}
        RETURNING a.id, a.customer_id, a.hostname, a.general_device_id, a.link_conflict_device_id`, [intId(req.params.id)]);
    if (!rows[0]) return res.status(409).json({ error: `Nur außer Betrieb genommene Agenten der letzten ${RETIRE_DAYS} Tage lassen sich wiederherstellen.` });
    const a = rows[0];
    const unlinked = !a.general_device_id && a.link_conflict_device_id;
    await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "restored", agentId: a.id,
      deviceId: a.general_device_id || a.link_conflict_device_id || undefined, actor: currentUser(req),
      detail: `Aus dem Papierkorb wiederhergestellt — steht in Quarantäne bis zur Freigabe${unlinked ? "; ohne Gerät, weil dort inzwischen ein anderer aktiver Agent hängt (Dublettenliste)" : ""}` });
    res.json({ ok: true, unlinked: Boolean(unlinked) });
  });

  // --- Leistungsverlauf je Gerät (R8) ----------------------------------------------------------
  // 24h: Rohwerte in 5-Minuten-Eimern. 7d/30d: Stundenwerte (rmm_device_metrics_hourly), für die
  // noch nicht verdichteten letzten Stunden aus den Rohwerten ergänzt. Dazu die Schwellen der
  // Checks, die für dieses Gerät gelten, und eine grobe Prognose "C: voll in ~n Tagen".
  const DISK_C_SQL = `(SELECT CASE WHEN jsonb_typeof(d->'freeGb') = 'number' AND jsonb_typeof(d->'totalGb') = 'number'
                             THEN (d->>'freeGb')::real / NULLIF((d->>'totalGb')::real, 0) * 100 END
                        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(disks) = 'array' THEN disks ELSE '[]'::jsonb END) d
                       WHERE jsonb_typeof(d) = 'object' AND upper(d->>'drive') = 'C:' LIMIT 1)`;
  // 1h (Geräteseite, Ninja-Umbau 2026-09-30): Überblick und Details › Prozessor und Speicher.
  const RANGES = { "1h": 1, "24h": 24, "7d": 24 * 7, "30d": 24 * 30, "1y": 24 * 365 };

  app.get("/api/devices/:id/metrics", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    const range = Object.prototype.hasOwnProperty.call(RANGES, String(req.query.range)) ? String(req.query.range) : "24h";
    const hours = RANGES[range];
    const dev = id ? (await pool.query(
      `SELECT gd.id, gd.customer_id, gd.location_id, gd.os FROM general_devices gd WHERE gd.id = $1 AND ${alive("gd.customer_id", scopeOf(req))}`, [id])).rows[0] : null;
    if (!dev) return res.status(404).json({ error: "Gerät nicht gefunden." });
    let points;
    if (range === "24h" || range === "1h") {
      // 24h in 5-Minuten-Eimern, 1h in Minuten-Eimern (praktisch die Rohwerte). bucket ist eine
      // feste Zahl aus dieser Zeile, keine Eingabe.
      const bucket = range === "1h" ? 60 : 300;
      points = (await pool.query(
        `SELECT to_timestamp(floor(extract(epoch FROM collected_at) / ${bucket}) * ${bucket}) AS t,
                avg(cpu_percent) AS cpu, avg(mem_percent) AS mem, min(${DISK_C_SQL}) AS disk
           FROM rmm_device_metrics WHERE general_device_id = $1 AND collected_at > now() - ($2 || ' hours')::interval
          GROUP BY 1 ORDER BY 1`, [id, String(hours)])).rows;
    } else if (range === "1y") {
      // Tageswerte (Migration 040); Tage, die noch nicht verdichtet sind, aus den Stundenwerten.
      points = (await pool.query(
        `WITH dd AS (SELECT day, cpu_avg AS cpu, mem_avg AS mem, disk_c_free_min AS disk FROM rmm_device_metrics_daily
                      WHERE general_device_id = $1 AND day > (now() - interval '365 days')::date)
         SELECT (day::timestamp AT TIME ZONE 'Europe/Berlin') AS t, cpu, mem, disk FROM dd
         UNION ALL
         SELECT ((hour AT TIME ZONE 'Europe/Berlin')::date::timestamp AT TIME ZONE 'Europe/Berlin'),
                sum(cpu_avg * samples) / NULLIF(sum(samples) FILTER (WHERE cpu_avg IS NOT NULL), 0),
                sum(mem_avg * samples) / NULLIF(sum(samples) FILTER (WHERE mem_avg IS NOT NULL), 0),
                min(disk_c_free_min)
           FROM rmm_device_metrics_hourly
          WHERE general_device_id = $1 AND hour > now() - interval '365 days'
            AND (hour AT TIME ZONE 'Europe/Berlin')::date NOT IN (SELECT day FROM dd)
          GROUP BY 1
         ORDER BY 1`, [id])).rows;
    } else {
      // Lücken je Stunde aus den Rohwerten füllen, nicht nur hinter der neuesten Stundenzeile:
      // nachgereichte Pakete werden erst beim nächsten Aufräumlauf verdichtet (retention.js).
      points = (await pool.query(
        `WITH h AS (SELECT hour AS t, cpu_avg AS cpu, mem_avg AS mem, disk_c_free_min AS disk FROM rmm_device_metrics_hourly
                     WHERE general_device_id = $1 AND hour > now() - ($2 || ' hours')::interval)
         SELECT * FROM h
         UNION ALL
         SELECT date_trunc('hour', collected_at), avg(cpu_percent), avg(mem_percent), min(${DISK_C_SQL})
           FROM rmm_device_metrics
          WHERE general_device_id = $1 AND collected_at > now() - ($2 || ' hours')::interval
            AND date_trunc('hour', collected_at) NOT IN (SELECT t FROM h)
          GROUP BY 1
         ORDER BY 1`, [id, String(hours)])).rows;
    }
    const num = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
    points = points.map((p) => ({ t: p.t, cpu: num(p.cpu), mem: num(p.mem), disk: num(p.disk) }));

    // Schwellen der geltenden Checks (die strengste je Messgröße).
    const agent = (await pool.query(
      `SELECT role, detected_role, os, device_type FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked' ORDER BY id DESC LIMIT 1`, [id])).rows[0];
    const role = policyStore.roleOf(agent ? { ...agent, os: agent.os || dev.os } : { os: dev.os });
    const cks = (await pool.query(
      `SELECT * FROM rmm_checks WHERE enabled AND hold_id IS NULL AND type IN ('cpu_percent', 'mem_percent', 'disk_free_percent')
          AND (customer_id IS NULL OR customer_id = $1)`, [dev.customer_id])).rows;
    const ovr = new Map((await pool.query(`SELECT * FROM rmm_check_overrides WHERE general_device_id = $1`, [id])).rows.map((o) => [o.check_id, o]));
    const thresholds = { cpu: null, mem: null, disk: null };
    // Gruppen-Checks lassen sich hier nur mit dem Schnappschuss prüfen — die Schwellenlinie ist eine
    // Orientierung, deshalb zählen sie nur, wenn die Gruppe das Gerät gerade enthält.
    const snaps = cks.some((c) => c.scope_group_id) ? await monitor.loadSnapshots(pool, dev.customer_id) : [];
    const snap = snaps.find((s) => s.id === id);
    const groupRules = new Map(cks.some((c) => c.scope_group_id)
      ? (await pool.query(`SELECT id, rules FROM rmm_device_groups WHERE id = ANY($1::int[])`, [cks.map((c) => c.scope_group_id).filter(Boolean)])).rows.map((g) => [g.id, g.rules]) : []);
    for (const raw of cks) {
      const applies = checks.checkApplies(raw, { customer_id: dev.customer_id, location_id: dev.location_id, role },
        { groupMatch: (gid) => !!snap && groupRules.has(gid) && deviceGroups.matchesGroup(groupRules.get(gid), snap, Date.now()) });
      const c = applies ? checks.applyOverride(raw, ovr.get(raw.id)) : null;
      if (!c) continue;
      const p = c.params || {};
      if (c.type === "cpu_percent") thresholds.cpu = thresholds.cpu === null ? Number(p.greaterThan) : Math.min(thresholds.cpu, Number(p.greaterThan));
      if (c.type === "mem_percent") thresholds.mem = thresholds.mem === null ? Number(p.greaterThan) : Math.min(thresholds.mem, Number(p.greaterThan));
      const drive = String(p.drive || "C:").toUpperCase();
      if (c.type === "disk_free_percent" && (drive === "C:" || drive === "*") && Number.isFinite(Number(p.lessThan)) && p.lessThan !== "" && p.lessThan !== null) {
        thresholds.disk = thresholds.disk === null ? Number(p.lessThan) : Math.max(thresholds.disk, Number(p.lessThan));
      }
    }
    res.json({ range, points, thresholds, forecast: { diskFullDays: diskForecast(points), drives: await driveForecasts(id) } });
  });

  // P1-6 (Szenario 3): Prognose je Laufwerk, nicht nur C:. Aus den Rohwerten der letzten 14 Tage
  // (Aufbewahrung 30 Tage, retention.js) je Laufwerk das Minimum je 6 Stunden, dann dieselbe
  // Regression wie für C:. Nur Laufwerke mit fallendem Trend erscheinen.
  async function driveForecasts(deviceId) {
    const { rows } = await pool.query(
      `SELECT upper(d->>'drive') AS drive, to_timestamp(floor(extract(epoch FROM m.collected_at) / 21600) * 21600) AS t,
              min((d->>'freeGb')::real / NULLIF((d->>'totalGb')::real, 0) * 100) AS disk,
              (array_agg((d->>'freeGb')::real ORDER BY m.collected_at DESC))[1] AS free_gb
         FROM rmm_device_metrics m,
              jsonb_array_elements(CASE WHEN jsonb_typeof(m.disks) = 'array' THEN m.disks ELSE '[]'::jsonb END) d
        WHERE m.general_device_id = $1 AND m.collected_at > now() - interval '14 days'
          AND jsonb_typeof(d) = 'object' AND jsonb_typeof(d->'freeGb') = 'number' AND jsonb_typeof(d->'totalGb') = 'number'
        GROUP BY 1, 2 ORDER BY 1, 2`, [deviceId]);
    const byDrive = new Map();
    for (const r of rows) {
      if (!r.drive) continue;
      if (!byDrive.has(r.drive)) byDrive.set(r.drive, []);
      byDrive.get(r.drive).push({ t: r.t, disk: r.disk === null ? null : Number(r.disk), freeGb: r.free_gb === null ? null : Number(r.free_gb) });
    }
    const out = [];
    for (const [drive, pts] of byDrive) {
      const days = diskForecast(pts);
      if (days === null) continue;
      const last = pts[pts.length - 1];
      out.push({ drive, days, freePercent: last.disk === null ? null : Math.round(last.disk), freeGb: last.freeGb === null ? null : Math.round(last.freeGb * 10) / 10 });
    }
    return out.sort((a, b) => a.days - b.days);
  }

  // Lineare Regression über den freien Platz auf C: (Prozent über Tage). Nur bei fallendem Trend
  // und mindestens zwei Tagen Daten; sonst null.
  function diskForecast(points) {
    const pts = points.filter((p) => p.disk !== null).map((p) => ({ x: new Date(p.t).getTime() / 86400000, y: p.disk }));
    if (pts.length < 6 || pts[pts.length - 1].x - pts[0].x < 2) return null;
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p.x, 0) / n;
    const my = pts.reduce((s, p) => s + p.y, 0) / n;
    const sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
    if (!sxx) return null;
    const slope = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;   // Prozentpunkte je Tag
    if (slope >= -0.05) return null;
    const days = pts[n - 1].y / -slope;
    return days > 365 ? null : Math.max(0, Math.round(days));
  }

  // --- Wartungsmodus (R6, Wartung-Delta G1) ------------------------------------------------------
  // Liste: aktive, geplante Fenster und Serien (Vorgabe) oder auch vergangene (all=1), optional je Kunde/Gerät.
  // Jede Zeile trägt ihr Zustandswort (state: aktiv · geplant · Serie · beendet, mit Zeichen), eine Serie ihren
  // Klartext (recurrence_text), ein Termin einer Serie die Kennung der Serienzeile (series_master_id).
  app.get("/api/rmm/maintenance", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customer_id);
    const deviceId = intId(req.query.device_id);
    const all = String(req.query.all || "") === "1";
    // Welche 200 Zeilen bleiben, entscheidet `keep_rank`, nicht die Anzeigereihenfolge: zuerst jedes laufende oder geplante
    // Einzelfenster, dann laufende Termine, Serienzeilen, geplante Termine, zuletzt Vergangenes. Vorher (Nachbesserung Welle G) standen
    // Einzelfenster nur vor den Serienterminen, aber hinter den Serienzeilen und allen laufenden Fenstern – eine Serie für viele Geräte
    // auf einmal (je Gerät eine Serienzeile, bis 1000) verdrängte sie weiter (Review Welle G, Rest). Angezeigt wird wie bisher:
    // Laufendes, Serien, Einzelfenster, Termine, Vergangenes.
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT m.*, c.name AS customer_name, l.name AS location_name, gd.name AS device_name,
                sm.id AS series_master_id, (${maintenance.ACTIVE_SQL("m")}) AS active,
                count(*) OVER ()::int AS total_count,
                row_number() OVER (ORDER BY
                  (m.recurrence IS NULL AND m.series_id IS NULL AND m.ended_at IS NULL AND m.ends_at > now()) DESC,
                  (${maintenance.ACTIVE_SQL("m")}) DESC,
                  (m.recurrence IS NOT NULL AND m.ended_at IS NULL) DESC,
                  (m.recurrence IS NULL AND m.ended_at IS NULL AND m.ends_at > now()) DESC,
                  CASE WHEN m.recurrence IS NULL AND m.ended_at IS NULL AND m.ends_at > now() THEN m.starts_at END ASC,
                  m.starts_at DESC, m.id DESC) AS keep_rank
           FROM rmm_maintenance m JOIN customers c ON c.id = m.customer_id AND c.deleted_at IS NULL AND ${scopeOf(req).sql("m.customer_id")}
           LEFT JOIN locations l ON l.id = m.location_id
           LEFT JOIN general_devices gd ON gd.id = m.general_device_id
           LEFT JOIN rmm_maintenance sm ON sm.series_id = m.series_id AND sm.recurrence IS NOT NULL AND m.recurrence IS NULL
          WHERE ($1::int IS NULL OR m.customer_id = $1)
            AND ($2::int IS NULL OR m.scope = 'customer'
                 OR (m.scope = 'device' AND m.general_device_id = $2)
                 OR (m.scope = 'location' AND m.location_id = (SELECT location_id FROM general_devices WHERE id = $2)))
            AND ($2::int IS NULL OR m.customer_id = (SELECT customer_id FROM general_devices WHERE id = $2))
            AND ($3 OR (m.recurrence IS NULL AND m.ended_at IS NULL AND m.ends_at > now())
                    OR (m.recurrence IS NOT NULL AND m.ended_at IS NULL
                        AND COALESCE(m.recurrence->>'until', '9999-12-31') >= to_char(now() AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD')))
       ) w
        WHERE w.keep_rank <= 200
        ORDER BY w.active DESC,
                 (w.recurrence IS NOT NULL AND w.ended_at IS NULL) DESC,
                 (w.recurrence IS NULL AND w.series_id IS NULL AND w.ended_at IS NULL AND w.ends_at > now()) DESC,
                 (w.recurrence IS NULL AND w.ended_at IS NULL AND w.ends_at > now()) DESC,
                 CASE WHEN w.recurrence IS NULL AND w.ended_at IS NULL AND w.ends_at > now() THEN w.starts_at END ASC,
                 w.starts_at DESC`,
      [customerId, deviceId, all]);
    const now = new Date();
    // `total`: wie viele Zeilen es insgesamt gäbe; `truncated` sagt der Oberfläche, dass die Liste gekappt ist (nie stumm).
    const total = rows.length ? rows[0].total_count : 0;
    const items = rows.map(({ total_count: _t, keep_rank: _k, ...m }) => ({
      ...m, state: maintenance.stateOf(m, now), recurrence_text: m.recurrence ? maintenanceSeries.describeRecurrence(m.recurrence) : "",
    }));
    res.json({ items, total, truncated: total > items.length, scopes: maintenance.SCOPE_LABELS, maxDays: maintenance.MAX_DAYS });
  });

  // Anlegen — einzeln oder für viele Geräte auf einmal (deviceIds, aus "Alle Geräte"). Mit `recurrence`
  // ({ weekdays, startTime, durationMin, until? }) entsteht eine Wochenserie statt eines Einzelfensters; mit
  // `preferPatching` bevorzugt die Patch-Engine dieses Fenster bzw. die Termine der Serie für Updates.
  app.post("/api/rmm/maintenance", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const b = req.body || {};
    const deviceIds = Array.isArray(b.deviceIds)
      ? [...new Set(b.deviceIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 1000) : null;
    if (deviceIds && !deviceIds.length) return res.status(400).json({ error: "Keine Geräte gewählt." });
    const targets = deviceIds ? deviceIds.map((id) => ({ ...b, scope: "device", deviceId: id })) : [b];
    const isSeries = b.recurrence !== undefined && b.recurrence !== null;
    const values = [];
    for (const t of targets) {
      const v = isSeries ? maintenanceSeries.validateSeries(t) : maintenance.validateWindow(t);
      if (v.error) return res.status(400).json({ error: v.error });
      values.push(v.value);
    }
    // Bezug gegen die Datenbank: Kunde des Geräts/Standorts; nie ein Kunde im Papierkorb.
    // Kundenkreis: ein Ziel außerhalb sieht aus wie ein unbekanntes (dieselbe Meldung) — bei vielen
    // Geräten scheitert damit die ganze Anfrage, nichts wird teilweise angelegt.
    const sc = scopeOf(req);
    for (const v of values) {
      if (v.scope === "device") {
        const d = (await pool.query(`SELECT gd.customer_id, gd.name FROM general_devices gd JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL WHERE gd.id = $1 AND ${sc.sql("gd.customer_id")}`, [v.deviceId])).rows[0];
        if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
        v.customerId = d.customer_id; v.label = d.name;
      } else if (v.scope === "location") {
        const l = (await pool.query(`SELECT l.customer_id, l.name FROM locations l JOIN customers c ON c.id = l.customer_id AND c.deleted_at IS NULL WHERE l.id = $1 AND ${sc.sql("l.customer_id")}`, [v.locationId])).rows[0];
        if (!l) return res.status(404).json({ error: "Standort nicht gefunden." });
        v.customerId = l.customer_id; v.label = l.name;
      } else {
        const c = (await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${sc.sql("id")}`, [v.customerId])).rows[0];
        if (!c) return res.status(404).json({ error: "Kunde nicht gefunden." });
        v.label = c.name;
      }
    }
    const actor = currentUser(req);
    const ids = [];
    for (const v of values) {
      const where = { deviceId: v.scope === "device" ? v.deviceId : undefined, locationId: v.scope === "location" ? v.locationId : undefined };
      const prefer = v.preferPatching ? ", Patches bevorzugt" : "";
      if (isSeries) {
        const made = await maintenanceSeries.createSeries(pool, v, { actor });
        ids.push(made.id);
        await logAudit(pool, { customerId: v.customerId, entityType: "rmm_maintenance", entityName: v.label, action: "maintenance-series-created", ...where, actor,
          detail: `Wartungsserie (${maintenance.SCOPE_LABELS[v.scope]}): ${maintenanceSeries.describeRecurrence(v.recurrence)}${prefer}${v.reason ? ` — ${v.reason}` : ""}` });
        continue;
      }
      const row = (await pool.query(
        `INSERT INTO rmm_maintenance (scope, customer_id, location_id, general_device_id, starts_at, ends_at, reason, created_by, prefer_patching)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [v.scope, v.customerId, v.scope === "location" ? v.locationId : null, v.scope === "device" ? v.deviceId : null,
         v.startsAt, v.endsAt, v.reason, actor, v.preferPatching])).rows[0];
      ids.push(row.id);
      await logAudit(pool, { customerId: v.customerId, entityType: "rmm_maintenance", entityName: v.label, action: "maintenance-started", ...where, actor,
        detail: `Wartung (${maintenance.SCOPE_LABELS[v.scope]}) bis ${v.endsAt.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}${prefer}${v.reason ? ` — ${v.reason}` : ""}` });
    }
    res.json(isSeries ? { created: ids.length, ids, series: true, text: maintenanceSeries.describeRecurrence(values[0].recurrence) } : { created: ids.length, ids });
  });

  // Name des Ziels einer Zeile (Gerät, Standort oder Kunde) für den Verlauf.
  const maintenanceLabel = async (m) => {
    const r = (await pool.query(
      `SELECT COALESCE(gd.name, l.name, c.name) AS name FROM customers c
         LEFT JOIN general_devices gd ON gd.id = $2 LEFT JOIN locations l ON l.id = $3 WHERE c.id = $1`,
      [m.customer_id, m.general_device_id, m.location_id])).rows[0];
    return (r && r.name) || `Wartung #${m.id}`;
  };
  const seriesAuditBase = async (m, actor) => ({
    customerId: m.customer_id, entityType: "rmm_maintenance", entityName: await maintenanceLabel(m),
    deviceId: m.general_device_id || undefined, locationId: m.location_id || undefined, actor,
  });
  const deDay = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

  app.post("/api/rmm/maintenance/:id/end", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const actor = currentUser(req);
    const id = intId(req.params.id);
    // Eine Serie beendet sich anders als ein Fenster: keine neuen Termine, noch nicht begonnene verschwinden,
    // der laufende bleibt bis zu seinem Ende.
    const found = id ? (await pool.query("SELECT id FROM rmm_maintenance WHERE id = $1 AND recurrence IS NOT NULL", [id])).rows[0] : null;
    if (found) {
      const out = await maintenanceSeries.endSeries(pool, id, { actor });
      if (out.error) return res.status(out.code).json({ error: out.error });
      await logAudit(pool, { ...(await seriesAuditBase(out.series, actor)), action: "maintenance-series-ended",
        detail: `Serie beendet (${maintenanceSeries.describeRecurrence(out.series.recurrence)})${out.removed ? `, ${out.removed} geplante Termine entfernt` : ""}` });
      return res.json({ ...out.series, removed: out.removed });
    }
    const { rows } = await pool.query(
      `UPDATE rmm_maintenance m SET ended_at = now(), ended_by = $2
        WHERE m.id = $1 AND m.ended_at IS NULL AND m.ends_at > now() RETURNING m.*`,
      [id, actor]);
    if (!rows[0]) return res.status(409).json({ error: "Dieses Wartungsfenster ist schon beendet." });
    const m = rows[0];
    await logAudit(pool, { customerId: m.customer_id, entityType: "rmm_maintenance", entityName: `Wartung #${m.id}`, action: "maintenance-ended",
      deviceId: m.general_device_id || undefined, locationId: m.location_id || undefined, actor, detail: "vorzeitig beendet" });
    res.json(m);
  });

  // Serie ändern: Enddatum (null = unbefristet), „Patches bevorzugt", Grund. Der Rhythmus ändert sich nicht
  // (dafür eine neue Serie anlegen und diese beenden) — so bleibt jeder angelegte Termin erklärbar.
  app.patch("/api/rmm/maintenance/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const actor = currentUser(req);
    const id = intId(req.params.id);
    const row = id ? (await pool.query("SELECT * FROM rmm_maintenance WHERE id = $1", [id])).rows[0] : null;
    if (!row) return res.status(404).json({ error: "Wartungsfenster nicht gefunden." });
    if (!row.recurrence) return res.status(409).json({ error: "Nur Wartungsserien lassen sich ändern. Ein einzelnes Fenster beenden und neu anlegen." });
    const v = maintenanceSeries.validateSeriesPatch(req.body, row);
    if (v.error) return res.status(400).json({ error: v.error });
    const out = await maintenanceSeries.updateSeries(pool, id, v.value);
    if (out.error) return res.status(out.code).json({ error: out.error });
    const parts = [];
    if ("until" in v.value) parts.push(v.value.until ? `bis ${deDay(v.value.until)}` : "ohne Enddatum");
    if ("preferPatching" in v.value) parts.push(v.value.preferPatching ? "Patches bevorzugt" : "Patches nicht mehr bevorzugt");
    if ("reason" in v.value) parts.push(`Grund: ${v.value.reason || "–"}`);
    await logAudit(pool, { ...(await seriesAuditBase(out.series, actor)), action: "maintenance-series-updated",
      detail: `Serie geändert (${maintenanceSeries.describeRecurrence(out.series.recurrence)}): ${parts.join(", ")}${out.removed ? `; ${out.removed} geplante Termine entfernt` : ""}` });
    res.json({ ...out.series, removed: out.removed, recurrence_text: maintenanceSeries.describeRecurrence(out.series.recurrence) });
  });

  // Serie löschen: Serienzeile und noch nicht begonnene Termine; laufende und vergangene bleiben als Verlauf.
  app.delete("/api/rmm/maintenance/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.alerts.ack")) return;
    const actor = currentUser(req);
    const id = intId(req.params.id);
    const row = id ? (await pool.query("SELECT * FROM rmm_maintenance WHERE id = $1", [id])).rows[0] : null;
    if (!row) return res.status(404).json({ error: "Wartungsserie nicht gefunden." });
    if (!row.recurrence) return res.status(409).json({ error: "Nur Wartungsserien lassen sich löschen. Ein einzelnes Fenster lässt sich beenden." });
    const base = await seriesAuditBase(row, actor);
    const out = await maintenanceSeries.deleteSeries(pool, id);
    if (out.error) return res.status(out.code).json({ error: out.error });
    await logAudit(pool, { ...base, action: "maintenance-series-deleted",
      detail: `Serie gelöscht (${maintenanceSeries.describeRecurrence(row.recurrence)})${out.removed ? `, ${out.removed} geplante Termine entfernt` : ""}` });
    res.json({ deleted: true, id, removed: out.removed });
  });

  // --- Gruppen (Kap. 63–65) ---------------------------------------------------------------------
  app.get("/api/rmm/groups", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT g.*, COALESCE(c.name, '') AS customer_name FROM rmm_device_groups g LEFT JOIN customers c ON c.id = g.customer_id
        WHERE ${aliveOrGlobal("g.customer_id", scopeOf(req))}
        ORDER BY g.customer_id NULLS FIRST, g.name`
    );
    res.json({ items: rows, fields: deviceGroups.FIELDS, operators: deviceGroups.OPERATORS, booleanOperators: deviceGroups.BOOLEAN_OPERATORS });
  });

  // Nicht im Auftrag genannt (der zählt :29, :39, :75, :136, :207), aber dieselbe Sorte Route:
  // beide liefern Gerätelisten über alle Kunden. Sie hier auszulassen hieße, in einem halben Jahr
  // dieselbe Suche noch einmal zu machen.
  app.get("/api/rmm/groups/:id/devices", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const sc = scopeOf(req);
    const group = (await pool.query(
      `SELECT g.* FROM rmm_device_groups g WHERE g.id = $1 AND ${aliveOrGlobal("g.customer_id", sc)}`,
      [req.params.id]
    )).rows[0];
    if (!group) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    const { offset, limit } = page(req, 500);
    // Eine globale Gruppe trifft Geräte aller Kunden: nur die sichtbaren zeigen und zählen.
    const items = sc.filterRows(await monitor.groupMembers(pool, group, intId(req.query.customer_id)), "customer_id");
    res.json({ total: items.length, items: items.slice(offset, offset + limit).map((d) => ({
      id: d.id, customer_id: d.customer_id, customer_name: d.customer_name, name: d.name, os: d.os, geraetetyp: d.geraetetyp,
      agent_version: d.agent.agent_version, last_heartbeat_at: d.agent.last_heartbeat_at, last_seen_at: d.agent.last_seen_at,
    })) });
  });

  // Vorschau ohne Speichern (Kap. 65: "37 Geräte betroffen" vor dem Ausführen).
  app.post("/api/rmm/groups/preview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const err = deviceGroups.validateRules(req.body?.rules);
    if (err) return res.status(400).json({ error: err });
    const snapshots = scopeOf(req).filterRows(await monitor.loadSnapshots(pool, intId(req.body?.customer_id)), "customer_id");
    const now = Date.now();
    const items = snapshots.filter((d) => deviceGroups.matchesGroup(req.body.rules, d, now));
    res.json({ total: items.length, sample: items.slice(0, 20).map((d) => ({ id: d.id, name: d.name, customer_name: d.customer_name })) });
  });

  app.post("/api/rmm/groups", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const name = String(req.body?.name || "").trim().slice(0, 120);
    const err = name ? deviceGroups.validateRules(req.body?.rules) : "Name fehlt.";
    if (err) return res.status(400).json({ error: err });
    // Kundenkreis: Gruppe eines fremden Kunden → 404; Gruppe für alle Kunden nur Unbeschränkte.
    if (!allows(scopeOf(req), intId(req.body?.customer_id))) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const { rows } = await pool.query(
      `INSERT INTO rmm_device_groups (customer_id, name, rules, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [intId(req.body?.customer_id), name, JSON.stringify(req.body.rules), currentUser(req)]
    );
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: name, action: "created", detail: JSON.stringify(req.body.rules).slice(0, 300), actor: currentUser(req) });
    res.json(rows[0]);
  });

  app.patch("/api/rmm/groups/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const cur = (await pool.query(`SELECT * FROM rmm_device_groups WHERE id = $1`, [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    const name = String(req.body?.name ?? cur.name).trim().slice(0, 120);
    const rules = req.body?.rules ?? cur.rules;
    const err = name ? deviceGroups.validateRules(rules) : "Name fehlt.";
    if (err) return res.status(400).json({ error: err });
    // Audit C6: Jobs mit Zeitplan/Onboarding auf diese Gruppe laufen nach einer Regeländerung auf
    // anderen Geräten — das darf nur, wer diese Jobs auch ändern dürfte (rmm.jobs.edit + Recht jedes
    // Schritts, wie jobs-routes.js readJob). Umbenennen bleibt frei.
    const rulesChanged = JSON.stringify(rules) !== JSON.stringify(cur.rules);
    if (rulesChanged) {
      const jobs = (await pool.query(
        `SELECT name, steps FROM rmm_jobs WHERE enabled AND target->>'groupId' = $1::text
            AND COALESCE(schedule->>'kind', 'manual') <> 'manual'`, [String(cur.id)])).rows;
      for (const j of jobs) {
        if (!hasPermission(req, "rmm.jobs.edit")) return res.status(403).json({ error: `Der Job „${j.name}" läuft per Zeitplan auf dieser Gruppe — ihre Regeln ändert nur, wer Jobs bearbeiten darf (rmm.jobs.edit).` });
        for (const s of (Array.isArray(j.steps) ? j.steps : [])) {
          const def = commandState.commandDef(s && s.type);
          if (!def || !hasPermission(req, def.permission)) return res.status(403).json({ error: `Der Job „${j.name}" läuft per Zeitplan auf dieser Gruppe — für seinen Schritt „${def ? def.label : (s && s.type)}" fehlt das Recht.` });
        }
      }
    }
    // Audit C6 (a), Nutzerentscheidung 2026-12-03: kommen durch die neuen Regeln Geräte dazu, bekommt
    // jeder Zeitplan-/Onboarding-Job auf dieser Gruppe die Bedenkzeit, die sein Speichern mit diesen
    // Zielen ausgelöst hätte (jobs-routes.js jobRisk). Die Gruppe selbst ändert sich sofort; der Job
    // läuft erst nach Ablauf wieder. Gehalten wird VOR dem Speichern der Regeln — kein Moment, in dem
    // der Zeitplan den Job schon mit den neuen Zielen sähe.
    const heldJobs = [];
    if (rulesChanged) {
      const jobs = (await pool.query(
        `SELECT * FROM rmm_jobs WHERE enabled AND hold_id IS NULL AND target->>'groupId' = $1::text
            AND COALESCE(schedule->>'kind', 'manual') <> 'manual'`, [String(cur.id)])).rows;
      for (const j of jobs) {
        const scope = j.customer_id || cur.customer_id || null;
        const agentsFor = async (group) => {
          monitor.invalidateGroupCache();
          const ids = (await monitor.groupMembers(pool, group, scope)).map((m) => m.agent && m.agent.id).filter(Boolean);
          if (!ids.length) return [];
          return (await pool.query(
            `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
              WHERE a.status IN ('active', 'quarantined') AND a.id = ANY($1::int[]) AND ($2::int IS NULL OR a.customer_id = $2)`,
            [ids, j.customer_id || null])).rows;
        };
        const before = new Set((await agentsFor(cur)).map((a) => a.id));
        const after = await agentsFor({ ...cur, rules });
        if (!after.some((a) => !before.has(a.id))) continue;
        const risk = await rmmHold.decideBatch(pool, { steps: Array.isArray(j.steps) ? j.steps : [], agents: after });
        if (!risk) continue;
        const { hold } = await rmmHold.createHold(pool, {
          kind: "job", customerId: j.customer_id, jobId: j.id, riskClass: "job", requestedBy: currentUser(req),
          summary: `Job „${j.name}" — Gruppe „${name}" erweitert (${rmmHold.RISK_LABELS[risk.riskClass] || risk.riskClass})`, detail: { stepRisk: risk.riskClass, groupId: cur.id },
        }, { logAudit, attach: async (h) => { await pool.query(`UPDATE rmm_jobs SET hold_id = $2 WHERE id = $1 AND hold_id IS NULL`, [j.id, h.id]); return { jobId: j.id }; } });
        heldJobs.push({ id: j.id, name: j.name, ...rmmHold.heldResponse(hold) });
      }
    }
    const { rows } = await pool.query(`UPDATE rmm_device_groups SET name = $2, rules = $3 WHERE id = $1 RETURNING *`, [cur.id, name, JSON.stringify(rules)]);
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: name, action: "updated", detail: JSON.stringify(rules).slice(0, 300), actor: currentUser(req) });
    res.json(heldJobs.length ? { ...rows[0], heldJobs } : rows[0]);
  });

  app.delete("/api/rmm/groups/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const { rows } = await pool.query(`DELETE FROM rmm_device_groups WHERE id = $1 RETURNING name`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Gruppe nicht gefunden." });
    monitor.invalidateGroupCache();
    await logAudit(pool, { entityType: "rmm_device_groups", entityName: rows[0].name, action: "deleted", actor: currentUser(req) });
    res.status(204).end();
  });

  // --- Globale Übersicht (Kap. 117) — fertige Zähler, keine Geräteliste ---------------------------
  // Geräte-Lagebild (lib/rmm-fleet.js): jede Zeile mit Zustand und Befunden, Dringendstes zuerst.
  app.get("/api/rmm/fleet", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = Number.parseInt(req.query.customer, 10);
    const scope = Number.isInteger(customerId) && customerId > 0 ? customerId : null;
    // ?flags=1: je Gerät die Merker der Gesundheit (lib/rmm-health.js) — Grundlage der Filter ?filter=… in Kunde › Geräte.
    // Kundenkreis: beide Quellen schneiden ihr (für alle gemeinsames) Lagebild auf req.scope zu.
    const sc = scopeOf(req);
    const items = req.query.flags === "1" ? await rmmHealth.loadFlaggedFleet(pool, { customerId: scope, scope: sc }) : await fleet.loadFleet(pool, { customerId: scope, scope: sc });
    res.json(fleet.pageFleet(items, {
      state: String(req.query.state || ""), q: String(req.query.q || "").slice(0, 100),
      page: req.query.page, pageSize: req.query.pageSize, device: req.query.device,
    }));
  });

  app.get("/api/rmm/overview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const sc = scopeOf(req);
    const [agents, alerts, groups, checksRes, matrix] = await Promise.all([
      pool.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'quarantined')::int AS quarantined,
                count(*) FILTER (WHERE general_device_id IS NULL)::int AS unlinked,
                count(*) FILTER (WHERE COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) > now() - interval '10 minutes')::int AS online,
                count(*) FILTER (WHERE COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) < now() - interval '30 minutes' OR last_seen_at IS NULL)::int AS offline,
                -- Agenten ohne Gerät stehen in keiner Geräteliste; die Kachel nennt sie getrennt,
                -- damit ihre Zahl zur verlinkten Liste "Alle Geräte" passt.
                count(*) FILTER (WHERE general_device_id IS NULL AND (COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) < now() - interval '30 minutes' OR last_seen_at IS NULL))::int AS offline_unlinked,
                count(*) FILTER (WHERE heartbeat_state = 'pending_reboot')::int AS pending_reboot,
                count(*) FILTER (WHERE service_mode)::int AS service_mode,
                -- Lagebild-Kachel „Warten auf Freigabe“ (Navigations-Umbau Welle 2).
                count(*) FILTER (WHERE approval_pending_at IS NOT NULL)::int AS pending_approval,
                array_remove(array_agg(DISTINCT agent_version), NULL) AS versions
           FROM rmm_agents WHERE status NOT IN ('revoked', 'disabled') AND ${alive("customer_id", sc)}`
      ),
      pool.query(
        `SELECT severity, count(*)::int AS n FROM rmm_alerts WHERE status IN ('open','acknowledged') AND ${alive("customer_id", sc)} GROUP BY severity`
      ),
      pool.query(`SELECT * FROM rmm_device_groups WHERE ${aliveOrGlobal("customer_id", sc)} ORDER BY name`),
      pool.query(`SELECT count(*)::int AS n FROM rmm_checks WHERE enabled AND ${aliveOrGlobal("customer_id", sc)}`),
      pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`),
    ]);
    const perCustomer = await pool.query(
      `SELECT c.id, c.name,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status NOT IN ('revoked', 'disabled')) AS agents,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged')) AS open_alerts,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status NOT IN ('revoked', 'disabled') AND a.general_device_id IS NULL) AS unlinked,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.customer_id = c.id AND a.status NOT IN ('revoked', 'disabled')
                 AND (COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at) < now() - interval '30 minutes' OR a.last_seen_at IS NULL)) AS offline,
              -- Lagebild „nach Kunden“ (Navigations-Umbau Welle 2): Hinweise, Warnungen, Fehler/kritisch
              -- und ausstehende Updates (Gerät × Update), „ausstehend“ überall gleich (lib/patch-states.js).
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged') AND al.severity = 'info') AS hints,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged') AND al.severity = 'warning') AS warnings,
              (SELECT count(*)::int FROM rmm_alerts al WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged') AND al.severity IN ('error', 'critical')) AS critical,
              ${pendingPatchCountSql("a.customer_id = c.id")} AS updates_pending,
              -- Hardwarealter (Migration 073): Geräte mit gepflegtem Anschaffungsdatum und davon über fünf Jahre alt
              -- (Dashboard › Kunden, Spalte „> 5 Jahre“; ohne Datum bei keinem Kunden gibt es die Spalte nicht).
              (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id AND ${hardwareAge.datedSql("g.anschaffungsdatum")}) AS hw_dated,
              (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id AND ${hardwareAge.olderThanSql("g.anschaffungsdatum", 5)}) AS hw_old
         FROM customers c WHERE c.deleted_at IS NULL AND ${sc.sql("c.id")} AND EXISTS (SELECT 1 FROM rmm_agents a WHERE a.customer_id = c.id) ORDER BY c.name`
    );
    // Gruppen nacheinander, aber aus dem 60-s-Cache — der Schnappschuss wird je Gruppe höchstens
    // einmal pro Minute geladen.
    const groupCounts = [];
    for (const g of groups.rows) {
      groupCounts.push({ id: g.id, name: g.name, customer_id: g.customer_id, count: sc.filterRows(await monitor.groupMembers(pool, g, null), "customer_id").length });
    }
    res.json({
      agents: agents.rows[0],
      alerts: Object.fromEntries(alerts.rows.map((r) => [r.severity, r.n])),
      groups: groupCounts,
      checks: checksRes.rows[0].n,
      matrix: matrix.rows[0],
      customers: perCustomer.rows,
      // P0-2: Wiederanlauf, Eingangslücke, stille Standorte (für den Hinweis über der Übersicht).
      intake: scopedIntake(monitor.intakeStatus(), sc),
    });
  });

  // --- Wiederanlauf nach Ausfall oder Restore (Tiefen-Audit A8, P1-7) ----------------------------
  //
  // Wer war kurz vor der Unterbrechung noch da und hat sich seitdem nicht mehr gemeldet? Nach einem
  // Restore sind das vor allem Agenten, deren Credential nach dem Backup rotiert wurde (401). Der
  // Stichtag ist das Ende der zuletzt erkannten Unterbrechung (lib/intake-guard.js) oder ein
  // eigener (?since=). Dazu die abgewiesenen Credentials der letzten 24 h (lib/agent-recovery.js).
  const RECOVERY_WINDOW_MS = 2 * 3600000;
  app.get("/api/rmm/recovery", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const sc = scopeOf(req);
    const intake = scopedIntake(monitor.intakeStatus(), sc);
    let since = intake.lastOutage ? new Date(intake.lastOutage.to) : null;
    let from = intake.lastOutage ? new Date(new Date(intake.lastOutage.from).getTime() - RECOVERY_WINDOW_MS) : null;
    if (req.query.since) {
      const t = Date.parse(String(req.query.since));
      if (!Number.isFinite(t) || t > Date.now() || t < Date.now() - 30 * 86400000) {
        return res.status(400).json({ error: "Stichtag: ein Zeitpunkt in den letzten 30 Tagen." });
      }
      since = new Date(t);
      from = new Date(t - 24 * 3600000);
    }
    let agents = [];
    if (since) {
      agents = (await pool.query(
        `SELECT a.id, a.hostname, a.customer_id, c.name AS customer_name, a.general_device_id, a.agent_version,
                COALESCE(l.name, '') AS location_name, ${SEEN_SQL} AS seen_at, (a.mesh_node_id <> '') AS mesh_ready
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
           LEFT JOIN locations l ON l.id = a.location_id
          WHERE a.status = 'active' AND ${SEEN_SQL} < $1 AND ${SEEN_SQL} >= $2 AND ${sc.sql("a.customer_id")}
          ORDER BY c.name, lower(a.hostname) LIMIT 2000`, [since, from])).rows;
    }
    // Abgewiesene Credentials: Beschränkte sehen nur Einträge, deren Quelle ausschließlich zu
    // sichtbaren Kunden gehört (eine Quell-IP mit fremden Kunden verriete deren Lage).
    const failures = unrestricted(sc, "abgewiesene-credentials") ? agentRecovery.listFailures()
      : agentRecovery.listFailures().filter((f) => f.customerIds.length && f.customerIds.every((id) => sc.has(id)));
    const custIds = [...new Set(failures.flatMap((f) => f.customerIds))];
    const names = new Map(custIds.length
      ? (await pool.query(`SELECT id, name FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`, [custIds])).rows.map((c) => [c.id, c.name])
      : []);
    res.json({
      since: since ? since.toISOString() : null, from: from ? from.toISOString() : null, intake, agents,
      failures: failures.slice(0, 200).map((f) => ({ ...f, customers: f.customerIds.map((id) => names.get(id)).filter(Boolean) })),
      failureTotal: failures.length,
      meshConfigured: remoteRoutes.configured(),
    });
  });

  // Neu registrieren über MeshCentral: je Kunde ein Einmal-Profil (so viele Nutzungen wie
  // gewählte Agenten, 4 h) samt PowerShell-Skript. Der Token steht nur in dieser Antwort; der
  // Server behält den Hash, keine verschlüsselte Kopie (kein erneuter Download). Die Bindung an
  // genau diese Agenten (purpose 'recovery', recovery_agent_ids, Migration 041) erlaubt die
  // Wiederanmeldung ohne Freigabe — und nur für sie (agent-api.js).
  app.post("/api/rmm/recovery/reenroll", async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
    const ids = [...new Set((Array.isArray(req.body?.agentIds) ? req.body.agentIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ error: "Keine Agenten gewählt." });
    if (ids.length > 1000) return res.status(400).json({ error: "Höchstens 1000 Agenten auf einmal." });
    await requireRows(scopeOf(req), pool, "rmm_agents", ids);
    const { rows } = await pool.query(
      `SELECT a.id, a.hostname, a.customer_id, c.name AS customer_name, a.general_device_id, a.mesh_node_id
         FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.id = ANY($1::int[]) AND a.status = 'active' ORDER BY c.name, lower(a.hostname)`, [ids]);
    if (!rows.length) return res.status(400).json({ error: "Keiner der gewählten Agenten ist aktiv." });
    const byCustomer = new Map();
    for (const a of rows) {
      if (!byCustomer.has(a.customer_id)) byCustomer.set(a.customer_id, { customerId: a.customer_id, customerName: a.customer_name, agents: [] });
      byCustomer.get(a.customer_id).agents.push(a);
    }
    const actor = currentUser(req);
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + agentRecovery.RECOVERY_TOKEN_MS);
    const stamp = createdAt.toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const groups = [];
    for (const g of byCustomer.values()) {
      const token = newToken();
      const name = `Wiederanlauf ${stamp}`;
      const profile = (await pool.query(
        `INSERT INTO rmm_enrollment_profiles (customer_id, location_id, name, token_hash, token_enc, expires_at, max_uses, created_by,
                                              purpose, recovery_agent_ids)
         VALUES ($1, NULL, $2, $3, '', $4, $5, $6, 'recovery', $7::int[]) RETURNING id, created_at`,
        [g.customerId, name, sha256(token), expiresAt, g.agents.length, actor, g.agents.map((a) => a.id)])).rows[0];
      await logAudit(pool, { customerId: g.customerId, customerName: g.customerName, entityType: "rmm_enrollment_profiles", entityName: name,
        action: "created", actor,
        detail: `Wiederanlauf-Token für ${g.agents.length} ${g.agents.length === 1 ? "Agent" : "Agenten"} (${g.agents.slice(0, 10).map((a) => a.hostname).join(", ")}${g.agents.length > 10 ? " …" : ""}), einmalig je Agent, gültig 4 h` });
      groups.push({
        customerId: g.customerId, customerName: g.customerName, profileId: profile.id, expiresAt: expiresAt.toISOString(), token,
        script: agentRecovery.reenrollScript({ token, expiresAt, label: g.customerName }),
        agents: g.agents.map((a) => ({ id: a.id, hostname: a.hostname, generalDeviceId: a.general_device_id, meshReady: Boolean(a.mesh_node_id) })),
      });
    }
    res.set("Cache-Control", "no-store");
    res.json({ groups, skipped: ids.length - rows.length });
  });
}

module.exports = { register };
