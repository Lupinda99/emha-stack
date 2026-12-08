// Offboarding (Tiefe-Audit A8, Paket P1-4, Szenarien 7 und 8).
//
// Szenario 7 — Techniker scheidet aus („Ausscheiden", #/verwaltung/ausscheiden):
//   - Authentik-Konto: nur anzeigen (aktiv/deaktiviert, aus settings); deaktiviert wird in settings
//     (Benutzer & Rechte), nicht hier — doku hat kein Authentik-Recht.
//   - Fernsteuerung: laufende Rechte entziehen, offene Desktop-Sitzungen trennen, MeshCentral-Konto
//     löschen (lib/mesh-users.js).
//   - Übergeben: Jobs mit Zeitplan (neuer Verantwortlicher oder pausieren), Alarmregeln (abschalten
//     oder seine Adresse ersetzen), zugewiesene Alarme (umhängen). Wartungsfenster und Ausnahmen
//     nur als Liste. Tickets und Runbook-Durchläufe als Liste mit Link in die jeweilige App, wo die
//     vorhandene Sammelaktion umhängt (nur lesende interne Schnittstellen, keine fremden Schreibwege).
//   - Aufgedeckte Kennwörter der letzten 90 Tage (Verlauf secret-revealed/-copied): „rotieren
//     empfohlen" markieren; LAPS-Geräte bekommen auf Knopfdruck LAPS_ROTATE.
// Szenario 8 — Kunde kündigt („Kunde abbauen", #/kunden/<id>/abbau):
//   - Checkliste (customer_offboarding) mit Export, Übergabe, Abrechnung, Agenten, Profilen, Papierkorb.
//   - Massenaktion Agenten: Fernsteuerung entfernen (REMOTE_UNINSTALL) und Agent deinstallieren —
//     derselbe Weg wie am einzelnen Gerät (agent-lifecycle.js requestUninstall, Befehl
//     UNINSTALL_AGENT {hostname}, ab Agent 2.7.0; ältere Agenten: die Antwort sagt je Gerät, warum
//     nicht). Nur mit Eingabe des Kundennamens; der Rechnername je Gerät ist damit bestätigt.
//
// Regeln in Verantwortung (Kundenkreis-Entscheidungen A4): Alarm- und Automatik-Regeln tragen einen Verantwortlichen
// (responsible_by/responsible_uid, bei Altregeln gilt created_by). Fällt das Konto weg, überspringt der Hintergrund
// die Regel. Deshalb zeigt das Offboarding diese Regeln, „Abschließen“ geht erst, wenn jede übergeben oder gelöscht
// ist (der Server prüft das selbst), und eine Übergabe an ein beschränktes Konto geht nur, wenn die Regel ganz in
// dessen Kreis liegt. Übergabe und Löschen stehen im Protokoll.
//
// Alles hier nur für Admins (Gruppe admins): es greift in fremde Zuständigkeiten ein.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const commandQueue = require("./rmm/command-queue");
const commandState = require("./rmm/command-state");
const agentLifecycle = require("./rmm/agent-lifecycle");
const { meshUserFor, shareUserFor } = require("./lib/mesh-control");
// Paket P13 on-offboarding: Export-Schritt ↔ Export-Paket der Kundenakte, Ereignis customer.offboarded.
const decommissionExport = require("./lib/decommission-export");
const maintenanceSeries = require("./lib/maintenance-series");
const { unrestricted } = require("./lib/rmm-scope");

const SECRET_DAYS = 90;
const MAX_IDS = 500;
const DECOMMISSION_STEPS = [
  { key: "export", label: "Export-Paket für den Kunden erstellt (alle Apps, in der Kundenakte)" },
  { key: "handover", label: "Zugangsdaten und Schlüssel übergeben (Übergabeprotokoll)" },
  { key: "billing", label: "Abrechnung abgeschlossen (letzter Monat, Geräte gezählt)" },
  { key: "agents", label: "Agenten und Fernsteuerung entfernt" },
  { key: "profiles", label: "Registrierungs-Profile widerrufen" },
  { key: "trash", label: "Kunde in den Papierkorb gelegt" },
];

function lowerSet(...values) {
  return [...new Set(values.map((v) => String(v || "").trim().toLowerCase()).filter(Boolean))];
}
function intIds(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
}
function cleanName(v, max = 120) {
  return String(v || "").trim().slice(0, max);
}
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function register(app, {
  pool, isAdminReq, logAudit, currentUser, mesh, meshUsers,
  secretKinds = new Map(), fetchUsers = async () => null, fetchExternal = async () => null,
  exportPackage = (centralId) => decommissionExport.latestExportPackage(centralId),
  emitEvent = (event) => decommissionExport.sendEvent(event),
  // Sitzung aus lib/owner-scope.js (Kreis des Übergabeziels); null = Kundenkreis nicht verdrahtet.
  ownerSession = () => null,
}) {
  function adminOnly(req, res) {
    if (isAdminReq(req)) return true;
    logAudit(pool, {
      entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
      detail: "Offboarding nur für Admins", actor: currentUser(req), result: "denied",
    }).catch(() => {});
    res.status(403).json({ error: "Nur Admins." });
    return false;
  }

  // Person aus settings (Authentik) auflösen; ohne settings bleibt es beim Anmeldenamen (+ Mail).
  async function resolvePerson(query) {
    const username = cleanName(query.user, 150);
    const emailHint = cleanName(query.email, 200);
    if (!username && !emailHint) return null;
    const directory = await fetchUsers();
    const hit = directory
      ? directory.find((u) => (username && u.username.toLowerCase() === username.toLowerCase()) || (emailHint && u.email.toLowerCase() === emailHint.toLowerCase()))
      : null;
    // Ohne settings: die Mail aus dem MeshCentral-Konto nehmen, falls er je ferngesteuert hat —
    // doku speichert created_by/actor als Mail, der Link aus settings nennt den Anmeldenamen.
    let fallbackEmail = emailHint;
    if (!hit && !fallbackEmail && username) {
      const known = await meshUsers.usersFor(pool, { username });
      fallbackEmail = (known.find((u) => u.email) || {}).email || "";
    }
    const person = {
      username: hit ? hit.username : username,
      email: hit ? hit.email : fallbackEmail,
      name: hit ? hit.name : "",
      uid: hit ? hit.uid : "",
      active: hit ? hit.active : null,
      known: Boolean(hit),
      directoryAvailable: Boolean(directory),
    };
    person.keys = lowerSet(person.username, person.email);
    person.label = person.name || person.username || person.email;
    return person;
  }

  async function personOr400(req, res, source) {
    const p = await resolvePerson(source);
    if (!p || !p.keys.length) {
      res.status(400).json({ error: "Nutzer fehlt (Anmeldename oder Mail)." });
      return null;
    }
    return p;
  }

  // --- Sammeln -----------------------------------------------------------------------------------

  async function scheduledJobs(p) {
    return (await pool.query(
      `SELECT j.id, j.name, j.enabled, j.owner, j.created_by, j.next_run_at, j.schedule->>'kind' AS schedule_kind,
              COALESCE(c.name, 'alle Kunden') AS customer
         FROM rmm_jobs j LEFT JOIN customers c ON c.id = j.customer_id
        WHERE COALESCE(j.schedule->>'kind', 'manual') <> 'manual'
          AND lower(COALESCE(NULLIF(j.owner, ''), j.created_by)) = ANY($1)
        ORDER BY j.enabled DESC, j.name`, [p.keys])).rows;
  }

  async function notificationRules(p) {
    const rows = (await pool.query(
      `SELECT r.id, r.name, r.channel, r.recipients, r.enabled, r.created_by, COALESCE(c.name, 'alle Kunden') AS customer
         FROM rmm_notification_rules r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE lower(r.created_by) = ANY($1) OR ($2 <> '' AND strpos(lower(r.recipients), $2) > 0)
        ORDER BY r.enabled DESC, r.name`, [p.keys, (p.email || "").toLowerCase()])).rows;
    return rows.map((r) => ({
      ...r,
      matchesRecipient: Boolean(p.email) && r.recipients.toLowerCase().split(/[\s,;]+/).includes(p.email.toLowerCase()),
      // ntfy-Thema, Webhook oder fremde Adresse, die ER angelegt hat: kann auf sein privates Gerät
      // zeigen — prüfen lassen, nicht raten.
      reviewRecipient: lowerSet(r.created_by).some((k) => p.keys.includes(k)) && r.channel !== "teams",
    }));
  }

  // Laufende Einzelfenster und Wochenserien der Person. Von einer Serie zählt die Serienzeile (eine Zeile je Serie, mit
  // Klartext des Rhythmus), nicht ihre Termine — die laufen mit der Serie von selbst aus bzw. werden mit ihr beendet.
  async function activeMaintenance(p) {
    const rows = (await pool.query(
      `SELECT m.id, m.scope, m.ends_at, m.reason, m.recurrence, c.name AS customer, COALESCE(g.name, l.name, '') AS target
         FROM rmm_maintenance m JOIN customers c ON c.id = m.customer_id
         LEFT JOIN general_devices g ON g.id = m.general_device_id LEFT JOIN locations l ON l.id = m.location_id
        WHERE m.ended_at IS NULL AND lower(m.created_by) = ANY($1)
          AND ((m.recurrence IS NULL AND m.series_id IS NULL AND m.ends_at > now())
               OR (m.recurrence IS NOT NULL
                   AND COALESCE(m.recurrence->>'until', '9999-12-31') >= to_char(now() AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD')))
        ORDER BY m.ends_at, m.id`, [p.keys])).rows;
    return rows.map(({ recurrence, ...m }) => ({ ...m, series: recurrence ? maintenanceSeries.describeRecurrence(recurrence) : "" }));
  }

  // Alarm- und Automatik-Regeln, für die das Konto verantwortlich ist: Uid (falls bekannt) ODER der gespeicherte
  // Name/die Mail des Verantwortlichen, bei Altregeln ohne Verantwortlichen created_by. Die Suche über den Namen
  // hängt nicht davon ab, dass die Person noch im Verzeichnis steht (Review Nr. 2: beim Ausscheiden ist das Konto
  // oft schon gelöscht, dann ist die Uid unbekannt). u/k: Platzhalter für Uid und Namensliste.
  const MINE = (t, u = "$1", k = "$2") => `((COALESCE(${t}.responsible_uid, '') <> '' AND ${t}.responsible_uid = ${u})
               OR lower(COALESCE(NULLIF(${t}.responsible_by, ''), ${t}.created_by)) = ANY(${k}::text[]))`;
  async function responsibleRules(p, db = pool) {
    const args = [p.uid || "", p.keys];
    const [alerts, autos] = await Promise.all([
      db.query(
        `SELECT r.id, r.name, r.enabled, r.customer_id, COALESCE(c.name, 'alle Kunden') AS customer
           FROM rmm_notification_rules r LEFT JOIN customers c ON c.id = r.customer_id
          WHERE ${MINE("r")} ORDER BY lower(r.name), r.id`, args),
      db.query(
        `SELECT r.id, r.name, r.enabled, r.customer_id, r.hold_id, COALESCE(c.name, 'alle Kunden') AS customer
           FROM rmm_automation_rules r LEFT JOIN customers c ON c.id = r.customer_id
          WHERE ${MINE("r")} ORDER BY lower(r.name), r.id`, args),
    ]);
    return [
      ...alerts.rows.map((r) => ({ kind: "alert", kindLabel: "Alarmregel", id: r.id, name: r.name, enabled: r.enabled, customer_id: r.customer_id, customer: r.customer })),
      ...autos.rows.map((r) => ({ kind: "automation", kindLabel: "Automatik", id: r.id, name: r.name, enabled: r.enabled, customer_id: r.customer_id, customer: r.customer, hold_id: r.hold_id || null })),
    ];
  }
  const publicRuleRow = ({ hold_id, ...r }) => r; // eslint-disable-line no-unused-vars

  async function checkOverrides(p) {
    return (await pool.query(
      `SELECT o.check_id, ch.name AS check_name, o.general_device_id, g.name AS device, o.mode, o.note, c.name AS customer
         FROM rmm_check_overrides o JOIN rmm_checks ch ON ch.id = o.check_id
         JOIN general_devices g ON g.id = o.general_device_id JOIN customers c ON c.id = g.customer_id
        WHERE lower(o.created_by) = ANY($1) ORDER BY c.name, g.name`, [p.keys])).rows;
  }

  async function assignedAlerts(p) {
    const keys = lowerSet(p.username, p.email, p.name);
    return (await pool.query(
      `SELECT a.id, a.title, a.severity, a.status, a.device_name, c.name AS customer, a.assignee
         FROM rmm_alerts a JOIN customers c ON c.id = a.customer_id
        WHERE a.status IN ('open', 'acknowledged') AND lower(a.assignee) = ANY($1)
        ORDER BY a.opened_at DESC LIMIT 500`, [keys])).rows;
  }

  async function remoteState(p) {
    const users = await meshUsers.usersFor(pool, { uid: p.uid, username: p.username, email: p.email });
    const names = users.map((u) => u.mesh_user);
    // Technikerbenutzer und Freigabe-Benutzer (Kundenkreis) derselben Person.
    for (const derived of [meshUserFor(p.uid), shareUserFor(p.uid)]) if (derived && !names.includes(derived)) names.push(derived);
    const grants = names.length ? (await pool.query(
      `SELECT g.id, g.mode, g.granted_at, g.expires_at, g.mesh_user, a.hostname, c.name AS customer,
              (g.revoked_at IS NOT NULL) AS revoke_pending
         FROM rmm_remote_grants g LEFT JOIN rmm_agents a ON a.id = g.agent_id LEFT JOIN customers c ON c.id = a.customer_id
        WHERE g.mesh_user = ANY($1) AND ${meshUsers.LIVE_SQL || "(g.revoked_at IS NULL AND g.expires_at > now())"}
        ORDER BY g.granted_at DESC`, [names])).rows : [];
    const openSessions = (await pool.query(
      `SELECT count(*)::int AS n FROM rmm_remote_sessions WHERE closed_at IS NULL AND (lower(opened_by) = ANY($1) OR mesh_user = ANY($2))`,
      [p.keys, names])).rows[0].n;
    return {
      meshUsers: users.map((u) => ({ meshUser: u.mesh_user, createdAt: u.created_at, lastUsedAt: u.last_used_at, deletedAt: u.deleted_at, deletedReason: u.deleted_reason })),
      grants, openSessions,
    };
  }

  async function revealedSecrets(p) {
    const { rows } = await pool.query(
      `SELECT record_table, record_id, agent_id, entity_type, entity_name, customer_id, customer_name, detail,
              count(*)::int AS n, max(created_at) AS last_at
         FROM audit_log
        WHERE action IN ('secret-revealed', 'secret-copied') AND lower(actor) = ANY($1)
          AND created_at > now() - make_interval(days => $2)
        GROUP BY record_table, record_id, agent_id, entity_type, entity_name, customer_id, customer_name, detail
        ORDER BY max(created_at) DESC`, [p.keys, SECRET_DAYS]);
    const records = new Map();
    const devices = new Map();
    const unmatched = [];
    for (const r of rows) {
      if (r.entity_type === "rmm_device_secrets" && r.agent_id) {
        const d = devices.get(r.agent_id) || { agentId: r.agent_id, hostname: r.entity_name, customer: r.customer_name, kinds: new Set(), count: 0, lastAt: r.last_at };
        d.kinds.add(/^BitLocker/.test(r.detail) ? "bitlocker" : "laps");
        d.count += r.n;
        if (r.last_at > d.lastAt) d.lastAt = r.last_at;
        devices.set(r.agent_id, d);
        continue;
      }
      const kind = r.record_table ? secretKinds.get(r.record_table) : null;
      if (kind && Number.isInteger(r.record_id)) {
        const key = `${r.record_table}:${r.record_id}`;
        const rec = records.get(key) || { table: r.record_table, recordId: r.record_id, field: kind.field, label: kind.entityLabel, name: r.entity_name, customer: r.customer_name, customerId: r.customer_id, count: 0, lastAt: r.last_at };
        rec.count += r.n;
        if (r.last_at > rec.lastAt) rec.lastAt = r.last_at;
        records.set(key, rec);
      } else {
        unmatched.push({ entity: r.entity_name, customer: r.customer_name, count: r.n, lastAt: r.last_at });
      }
    }
    const recList = [...records.values()];
    if (recList.length) {
      const flags = (await pool.query(
        `SELECT table_name, record_id FROM secret_rotation_flags WHERE cleared_at IS NULL
           AND (table_name, record_id) IN (SELECT * FROM unnest($1::text[], $2::int[]))`,
        [recList.map((r) => r.table), recList.map((r) => r.recordId)])).rows;
      for (const r of recList) r.flagged = flags.some((f) => f.table_name === r.table && f.record_id === r.recordId);
    }
    const devList = [];
    for (const d of devices.values()) {
      const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [d.agentId])).rows[0];
      const why = agent ? await commandQueue.refusal(pool, agent, "LAPS_ROTATE") : "Agent nicht mehr vorhanden.";
      devList.push({ ...d, kinds: [...d.kinds], lapsRotatable: d.kinds.has("laps") && !why, lapsReason: why || "" });
    }
    return { days: SECRET_DAYS, records: recList, devices: devList, unmatched: unmatched.slice(0, 50), unmatchedCount: unmatched.length };
  }

  // --- Techniker ---------------------------------------------------------------------------------

  app.get("/api/offboarding/people", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const directory = await fetchUsers();
    res.json({
      directoryAvailable: Boolean(directory),
      people: (directory || []).map((u) => ({ username: u.username, name: u.name, email: u.email, active: u.active })),
    });
  });

  app.get("/api/offboarding/person", async (req, res) => {
    if (!adminOnly(req, res)) return;
    res.set("Cache-Control", "no-store");
    const p = await personOr400(req, res, req.query);
    if (!p) return;
    const [remote, jobs, rules, maintenance, overrides, alerts, secrets, tickets, runbooks, responsible, completedRow] = await Promise.all([
      remoteState(p), scheduledJobs(p), notificationRules(p), activeMaintenance(p), checkOverrides(p), assignedAlerts(p),
      revealedSecrets(p),
      p.username ? fetchExternal("tickets", p.username) : null,
      p.username ? fetchExternal("runbooks", p.username) : null,
      responsibleRules(p),
      // Gesucht wird über die Kennung im Vermerk, nie über den Anzeigenamen (zwei gleichnamige Personen).
      pool.query(
        `SELECT created_at, actor FROM audit_log WHERE entity_type = 'offboarding' AND action = 'offboarding-complete'
            AND position($1 in lower(detail)) > 0 ORDER BY created_at DESC LIMIT 1`, [completionMarker(p)]),
    ]);
    const { keys, ...person } = p;
    const done = completedRow.rows[0];
    res.json({
      person, remote, jobs, rules, maintenance, overrides, alerts, secrets,
      responsible: responsible.map(publicRuleRow),
      // „nicht prüfbar“, solange das Konto nicht im Verzeichnis steht (Einstellungen aus oder Konto schon gelöscht).
      responsible_check: p.known ? "ok" : p.directoryAvailable ? "unknown-account" : "unavailable",
      completed: done ? { at: done.created_at, by: done.actor } : null,
      external: { tickets: tickets || { available: false }, runbooks: runbooks || { available: false } },
    });
  });

  // Kennung im Abschlussvermerk (Anmeldename, sonst Mail), klein geschrieben — damit „zuletzt abgeschlossen“ nicht
  // über den Anzeigenamen sucht.
  const completionMarker = (p) => `[konto:${String(p.username || p.email).toLowerCase()}]`;

  // Eine Transaktion mit Sperre je Person: Übergabe, Löschen und Abschluss laufen nacheinander (Review Nr. 5).
  async function withPersonLock(p, fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`offboarding:${p.username || p.email}`.toLowerCase()]);
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  class Changed extends Error {}

  async function audit(req, p, action, detail) {
    await logAudit(pool, { entityType: "offboarding", entityName: p.label, action, detail, actor: currentUser(req) });
  }

  app.post("/api/offboarding/revoke-remote", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const p = await personOr400(req, res, req.body || {});
    if (!p) return;
    const remote = await remoteState(p);
    const targets = remote.meshUsers.filter((u) => !u.deletedAt).map((u) => u.meshUser);
    const results = [];
    for (const meshUser of targets) {
      const r = await meshUsers.deleteMeshUser(pool, mesh, { meshUser, reason: "offboarding", actor: currentUser(req) });
      results.push({ meshUser, deleted: r.deleted, revoked: r.revoked, error: r.error || (r.errors || []).join("; ") });
    }
    // Sitzungen ohne eigenes Mesh-Konto (Altbestand vor diesem Paket) nur noch schließen.
    const closed = (await pool.query(
      `UPDATE rmm_remote_sessions SET closed_at = now() WHERE closed_at IS NULL AND lower(opened_by) = ANY($1) RETURNING id`, [p.keys])).rowCount;
    await audit(req, p, "offboarding-remote",
      `Fernsteuerung entzogen: ${results.filter((r) => r.deleted).length} von ${results.length} MeshCentral-Konten gelöscht, ${closed} weitere Sitzungen geschlossen`);
    res.json({ results, closedSessions: closed });
  });

  app.post("/api/offboarding/jobs", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    if (!["transfer", "pause"].includes(b.action)) return res.status(400).json({ error: "Aktion: transfer oder pause." });
    const to = cleanName(b.to);
    if (b.action === "transfer" && !to) return res.status(400).json({ error: "An wen übergeben?" });
    const allowed = new Set((await scheduledJobs(p)).map((j) => j.id));
    const ids = intIds(b.ids).filter((id) => allowed.has(id));
    if (!ids.length) return res.status(400).json({ error: "Keine passenden Jobs ausgewählt." });
    const actor = currentUser(req);
    const { rows } = b.action === "transfer"
      ? await pool.query(`UPDATE rmm_jobs SET owner = $2, updated_by = $3, updated_at = now() WHERE id = ANY($1) RETURNING id, name, customer_id`, [ids, to, actor])
      : await pool.query(`UPDATE rmm_jobs SET enabled = false, updated_by = $2, updated_at = now() WHERE id = ANY($1) RETURNING id, name, customer_id`, [ids, actor]);
    for (const j of rows) {
      await logAudit(pool, {
        customerId: j.customer_id || undefined, entityType: "rmm_jobs", entityName: j.name, action: b.action === "transfer" ? "job-owner" : "job-paused",
        detail: b.action === "transfer" ? `Offboarding ${p.label}: Job an ${to} übergeben` : `Offboarding ${p.label}: Job pausiert`, actor,
      });
    }
    res.json({ updated: rows.length });
  });

  app.post("/api/offboarding/rules", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    if (!["disable", "replace"].includes(b.action)) return res.status(400).json({ error: "Aktion: disable oder replace." });
    const rules = await notificationRules(p);
    const ids = intIds(b.ids).filter((id) => rules.some((r) => r.id === id));
    if (!ids.length) return res.status(400).json({ error: "Keine passenden Regeln ausgewählt." });
    const actor = currentUser(req);
    let updated = 0;
    if (b.action === "disable") {
      updated = (await pool.query(`UPDATE rmm_notification_rules SET enabled = false, updated_at = now() WHERE id = ANY($1)`, [ids])).rowCount;
    } else {
      const to = cleanName(b.to, 200);
      if (!EMAIL_RE.test(to)) return res.status(400).json({ error: "Neue Adresse ist keine gültige Mailadresse." });
      if (!p.email) return res.status(400).json({ error: "Die Mailadresse des Nutzers ist unbekannt — bitte die Regeln von Hand anpassen." });
      for (const r of rules.filter((x) => ids.includes(x.id) && x.matchesRecipient)) {
        const parts = r.recipients.split(/[\s,;]+/).filter(Boolean);
        const next = [...new Set(parts.map((x) => (x.toLowerCase() === p.email.toLowerCase() ? to : x)))].join(", ");
        await pool.query(`UPDATE rmm_notification_rules SET recipients = $2, updated_at = now() WHERE id = $1`, [r.id, next]);
        updated++;
      }
    }
    await audit(req, p, "offboarding-rules",
      b.action === "disable" ? `${updated} Alarmregel(n) abgeschaltet` : `Adresse in ${updated} Alarmregel(n) ersetzt`);
    res.json({ updated });
  });

  app.post("/api/offboarding/alerts", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    const allowed = new Set((await assignedAlerts(p)).map((a) => a.id));
    const ids = intIds(b.ids).filter((id) => allowed.has(id));
    if (!ids.length) return res.status(400).json({ error: "Keine passenden Alarme ausgewählt." });
    const to = cleanName(b.to);
    const updated = (await pool.query(`UPDATE rmm_alerts SET assignee = $2 WHERE id = ANY($1)`, [ids, to])).rowCount;
    await audit(req, p, "offboarding-alerts", `${updated} Alarm(e) ${to ? `an ${to} übergeben` : "ohne Zuständigen"}`);
    res.json({ updated });
  });

  // --- Regeln in Verantwortung: übergeben, löschen, abschließen (A4) ---------------------------------------

  // Übergabeziel aus dem Verzeichnis: { account } | { status, error }.
  async function resolveTarget(to, p) {
    const raw = cleanName(to, 200);
    if (!raw) return { status: 400, error: "An wen übergeben? (Anmeldename oder Mail)" };
    const sess = ownerSession();
    let acc;
    if (sess) acc = await sess.account(raw);
    else {
      const dir = await fetchUsers();
      acc = dir ? dir.find((u) => [u.username, u.email].some((v) => String(v || "").toLowerCase() === raw.toLowerCase())) || {} : undefined;
    }
    if (acc === undefined) return { status: 503, error: "Das Übergabeziel ist nicht prüfbar (Einstellungen nicht erreichbar). Bitte später noch einmal versuchen." };
    if (acc.ambiguous) return { status: 400, error: `„${raw}“ ist nicht eindeutig (mehrere Konten mit dieser Mail) — bitte den Anmeldenamen nehmen.` };
    if (!acc.username) return { status: 400, error: `Konto „${raw}“ nicht gefunden.` };
    if ((acc.uid && acc.uid === p.uid) || acc.username.toLowerCase() === String(p.username || "").toLowerCase()) {
      return { status: 400, error: "Die Regeln können nicht an das ausscheidende Konto selbst übergeben werden." };
    }
    if (acc.active === false) return { status: 400, error: `Konto „${acc.username}“ ist deaktiviert.` };
    return { account: acc, session: sess };
  }

  // Regeln, die nicht ganz im Kreis des Ziels liegen: Regel für alle Kunden (nur Unbeschränkte) oder Kunde außerhalb.
  async function outsideCircle(target, rules) {
    if (!target.session) return [];
    const sc = await target.session.scopeOf(target.account.username, { uid: target.account.uid || undefined });
    if (!sc) return []; // off: kein Kundenkreis
    return rules.filter((r) => (r.customer_id == null ? !unrestricted(sc, "uebergabe-regel") : !sc.has(r.customer_id)));
  }

  app.post("/api/offboarding/responsible", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    if (!["transfer", "delete"].includes(b.action)) return res.status(400).json({ error: "Aktion: transfer oder delete." });
    const open = await responsibleRules(p);
    let picked;
    if (b.all === true) picked = open;
    else {
      const items = Array.isArray(b.items) ? b.items.slice(0, MAX_IDS) : [];
      picked = items.map((i) => open.find((r) => i && r.kind === i.kind && r.id === Number(i.id)));
      if (picked.includes(undefined)) return res.status(400).json({ error: "Die Auswahl enthält Regeln, für die dieses Konto nicht verantwortlich ist." });
    }
    picked = [...new Set(picked)];
    if (!picked.length) return res.status(400).json({ error: "Keine passenden Regeln ausgewählt." });
    const actor = currentUser(req);
    const byKind = (kind) => picked.filter((r) => r.kind === kind);
    const ids = (kind) => byKind(kind).map((r) => r.id);
    const logRule = (r, action, detail) => logAudit(pool, {
      customerId: r.customer_id || undefined, entityType: r.kind === "alert" ? "rmm_notification_rules" : "rmm_automation_rules", entityName: r.name,
      action, detail, actor,
    });

    if (b.action === "transfer") {
      const target = await resolveTarget(b.to, p);
      if (!target.account) return res.status(target.status).json({ error: target.error });
      let outside;
      try {
        outside = await outsideCircle(target, picked);
      } catch {
        return res.status(503).json({ error: "Der Kundenkreis des Übergabeziels ist nicht prüfbar (Einstellungen nicht erreichbar). Bitte später noch einmal versuchen." });
      }
      if (outside.length) {
        return res.status(400).json({
          error: `Übergabe an „${target.account.username}“ nicht möglich: ${outside.length} Regel(n) liegen nicht ganz im Kreis dieses Kontos (${outside.slice(0, 5).map((r) => `„${r.name}“`).join(", ")}${outside.length > 5 ? " …" : ""}). Wähle ein Konto ohne Kundenbeschränkung oder lösche die Regel.`,
          outside: outside.map(({ kind, id, name }) => ({ kind, id, name })),
        });
      }
      // Verantwortlicher = eindeutiger Anmeldename (nicht die Mail: eine doppelte Mail wäre im Takt mehrdeutig).
      const who = target.account.username;
      const newUid = target.account.uid || null;
      const rmmHold = require("./lib/rmm-hold");
      // Eine eingeschaltete Automatik wird mit der Übergabe ausgeschaltet: das Ziel verantwortet ihre Aktionen erst,
      // wenn er sie selbst einschaltet (dort wird sein Recht je Aktion geprüft) — Review Nr. 6.
      const wasOn = byKind("automation").filter((x) => x.enabled);
      for (const r of byKind("automation").filter((x) => x.hold_id)) {
        await rmmHold.cancelHold(pool, r.hold_id, { user: actor, reason: "Regel übergeben (Offboarding)", logAudit });
      }
      try {
        await withPersonLock(p, async (db) => {
          // Verantwortung und Kunde werden beim Schreiben erneut geprüft: hat sich eine Regel inzwischen geändert
          // (anderer Kunde, neuer Verantwortlicher), bricht alles ab (Review Nr. 5).
          const guard = `FROM unnest($1::int[], $4::int[]) AS t(id, cid) WHERE r.id = t.id AND r.customer_id IS NOT DISTINCT FROM t.cid AND ${MINE("r", "$5", "$6")}`;
          const cust = (kind) => byKind(kind).map((r) => r.customer_id ?? null);
          if (ids("alert").length) {
            const w = await db.query(
              `UPDATE rmm_notification_rules r SET responsible_by = $2, responsible_uid = $3, updated_at = now() ${guard}`,
              [ids("alert"), who, newUid, cust("alert"), p.uid || "", p.keys]);
            if (w.rowCount !== ids("alert").length) throw new Changed();
          }
          if (ids("automation").length) {
            const w = await db.query(
              `UPDATE rmm_automation_rules r SET responsible_by = $2, responsible_uid = $3, enabled = false, hold_id = NULL, updated_by = $7, updated_at = now() ${guard}`,
              [ids("automation"), who, newUid, cust("automation"), p.uid || "", p.keys, actor]);
            if (w.rowCount !== ids("automation").length) throw new Changed();
          }
        });
      } catch (err) {
        if (err instanceof Changed) return res.status(409).json({ error: "Mindestens eine Regel hat sich inzwischen geändert (anderer Kunde oder Verantwortlicher). Nichts wurde übergeben — bitte die Liste neu laden." });
        throw err;
      }
      for (const r of picked) {
        const off = r.kind === "automation" && wasOn.includes(r) ? " — eingeschaltete Automatik ausgeschaltet, der Übernehmende schaltet sie nach Prüfung ein" : "";
        await logRule(r, "responsible-transferred", `Offboarding ${p.label}: Verantwortung für ${r.kindLabel} an ${who} übergeben${off}`);
      }
      await audit(req, p, "offboarding-responsible", `${picked.length} Regel(n) an ${who} übergeben${wasOn.length ? `, ${wasOn.length} Automatik ausgeschaltet` : ""}`);
      return res.json({ transferred: picked.length, deleted: 0, disabled: wasOn.length });
    }

    // Löschen: wie die Löschwege der Regeln (Automatik: eine wartende Bedenkzeit wird zuvor abgebrochen).
    const rmmHold = require("./lib/rmm-hold");
    for (const r of byKind("automation").filter((x) => x.hold_id)) {
      await rmmHold.cancelHold(pool, r.hold_id, { user: actor, reason: "Regel gelöscht (Offboarding)", logAudit });
    }
    try {
      await withPersonLock(p, async (db) => {
        const guard = `USING unnest($1::int[], $2::int[]) AS t(id, cid) WHERE r.id = t.id AND r.customer_id IS NOT DISTINCT FROM t.cid AND ${MINE("r", "$3", "$4")}`;
        const cust = (kind) => byKind(kind).map((r) => r.customer_id ?? null);
        if (ids("automation").length) {
          const w = await db.query(`DELETE FROM rmm_automation_rules r ${guard}`, [ids("automation"), cust("automation"), p.uid || "", p.keys]);
          if (w.rowCount !== ids("automation").length) throw new Changed();
        }
        if (ids("alert").length) {
          const w = await db.query(`DELETE FROM rmm_notification_rules r ${guard}`, [ids("alert"), cust("alert"), p.uid || "", p.keys]);
          if (w.rowCount !== ids("alert").length) throw new Changed();
        }
      });
    } catch (err) {
      if (err instanceof Changed) return res.status(409).json({ error: "Mindestens eine Regel hat sich inzwischen geändert (anderer Kunde oder Verantwortlicher). Nichts wurde gelöscht — bitte die Liste neu laden." });
      throw err;
    }
    for (const r of picked) await logRule(r, "responsible-deleted", `Offboarding ${p.label}: ${r.kindLabel} gelöscht (Verantwortlicher scheidet aus)`);
    await audit(req, p, "offboarding-responsible", `${picked.length} Regel(n) gelöscht`);
    res.json({ transferred: 0, deleted: picked.length, disabled: 0 });
  });

  // Abschluss des Offboardings: erst, wenn keine Regel mehr in Verantwortung des Kontos liegt. Der Server prüft das
  // selbst (die Oberfläche blendet den Knopf nur aus), unter derselben Sperre wie Übergabe und Löschen; der Abschluss
  // steht im Protokoll. Ist die Person nicht eindeutig zu einem Konto aufzulösen (Einstellungen nicht erreichbar oder
  // Konto nicht im Verzeichnis), gilt „nicht prüfbar“ — nie „keine Regel mehr“ (Review Nr. 2).
  app.post("/api/offboarding/complete", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const p = await personOr400(req, res, req.body || {});
    if (!p) return;
    if (!p.known) {
      return res.status(503).json({
        error: p.directoryAvailable
          ? `„${p.label}“ ist nicht im Verzeichnis: die Regeln sind nicht prüfbar. Das Ausscheiden bitte abschließen, solange das Konto noch besteht (erst abschließen, dann deaktivieren).`
          : "Die Regeln sind nicht prüfbar (Einstellungen nicht erreichbar). Bitte später noch einmal versuchen.",
      });
    }
    // Prüfen und Protokollieren unter derselben Sperre: eine gleichzeitige Übergabe/Löschung kann nicht dazwischen kommen.
    const outcome = await withPersonLock(p, async (db) => {
      const open = await responsibleRules(p, db);
      if (open.length) return { open };
      await logAudit(db, {
        entityType: "offboarding", entityName: p.label, action: "offboarding-complete", actor: currentUser(req),
        detail: `Offboarding abgeschlossen: keine Regel mehr in Verantwortung dieses Kontos ${completionMarker(p)}`,
      });
      return { open: [] };
    });
    if (outcome.open.length) {
      return res.status(409).json({
        error: `Noch ${outcome.open.length} Regel(n) in Verantwortung von ${p.label}: erst übergeben oder löschen — sonst laufen sie nach dem Ausscheiden nicht mehr.`,
        open: outcome.open.map(publicRuleRow),
      });
    }
    res.json({ ok: true });
  });

  app.post("/api/offboarding/flag-secrets", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    const seen = (await revealedSecrets(p)).records;
    const wanted = Array.isArray(b.records) ? b.records.slice(0, MAX_IDS) : [];
    const picks = seen.filter((r) => wanted.some((w) => w && w.table === r.table && Number(w.recordId) === r.recordId));
    if (!picks.length) return res.status(400).json({ error: "Keine passenden Kennwörter ausgewählt." });
    const actor = currentUser(req);
    let flagged = 0;
    for (const r of picks) {
      const reason = `${p.label} hat es ${r.count}× aufgedeckt (zuletzt ${new Date(r.lastAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}) und ist ausgeschieden`;
      const ins = await pool.query(
        `INSERT INTO secret_rotation_flags (table_name, record_id, field, customer_id, reason, flagged_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (table_name, record_id, field) WHERE cleared_at IS NULL DO NOTHING`,
        [r.table, r.recordId, r.field, r.customerId || null, reason, actor]);
      if (ins.rowCount) {
        flagged++;
        await logAudit(pool, {
          customerId: r.customerId || undefined, customerName: r.customer, entityType: "secret_rotation_flags", entityName: r.name,
          action: "rotation-flagged", detail: `${r.label} „${r.name}“: rotieren empfohlen — ${reason}`, actor,
          recordTable: r.table, recordId: r.recordId,
        });
      }
    }
    res.json({ flagged });
  });

  app.post("/api/offboarding/laps-rotate", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const b = req.body || {};
    const p = await personOr400(req, res, b);
    if (!p) return;
    const devices = (await revealedSecrets(p)).devices.filter((d) => d.kinds.includes("laps"));
    const ids = intIds(b.agentIds).filter((id) => devices.some((d) => d.agentId === id));
    if (!ids.length) return res.status(400).json({ error: "Keine passenden Geräte ausgewählt." });
    const results = [];
    for (const id of ids) {
      const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0];
      const out = await commandQueue.enqueue(pool, {
        agent, type: "LAPS_ROTATE", createdBy: currentUser(req), source: "offboarding", logAudit,
        auditDetail: `Offboarding ${p.label}: LAPS-Kennwort neu setzen (war aufgedeckt)`,
      });
      results.push({ agentId: id, hostname: agent ? agent.hostname : "", ok: !out.error, error: out.error || "", commandId: out.id || null });
    }
    res.json({ results });
  });

  // --- Kunde abbauen -----------------------------------------------------------------------------

  async function customerOr404(req, res) {
    const id = Number(req.params.id);
    const c = Number.isInteger(id) ? (await pool.query(`SELECT id, name, deleted_at, central_id FROM customers WHERE id = $1`, [id])).rows[0] : null;
    if (!c) res.status(404).json({ error: "Kunde nicht gefunden." });
    return c || null;
  }

  // Checkliste mit dem Export-Paket-Zustand aus dem Kundenstamm (P13): ein Paket < 7 Tage hakt
  // „export" ab. `pkg` ist { available:false } wenn der Kundenstamm fehlt — dann gilt nur das Häkchen.
  async function checklist(c) {
    const done = (await pool.query(`SELECT step, done_at, done_by, note FROM customer_offboarding WHERE customer_id = $1`, [c.id])).rows;
    const pkg = await exportPackage(c.central_id).catch(() => ({ available: false, reason: "Kundenstamm nicht erreichbar" }));
    const steps = DECOMMISSION_STEPS.map((s) => {
      const merged = { ...s, ...(done.find((d) => d.step === s.key) || {}) };
      return s.key === "export" ? decommissionExport.withExportPackage(merged, pkg, c.central_id) : merged;
    });
    return { steps, pkg, completed: done.some((d) => d.step === decommissionExport.DONE_MARKER) };
  }

  // Alle Schritte erledigt → EINMAL customer.offboarded (Merker-Zeile, nie doppelt).
  async function maybeComplete(c, steps, actor) {
    if (!c.central_id || !decommissionExport.allDone(steps)) return false;
    const ins = await pool.query(
      `INSERT INTO customer_offboarding (customer_id, step, done_by, note) VALUES ($1, $2, $3, 'Checkliste vollständig')
       ON CONFLICT (customer_id, step) DO NOTHING`,
      [c.id, decommissionExport.DONE_MARKER, actor]);
    if (!ins.rowCount) return false;
    await logAudit(pool, {
      customerId: c.id, customerName: c.name, entityType: "customer_offboarding", entityName: c.name, action: "decommission-completed",
      detail: "Kunde abbauen: Checkliste vollständig — Ereignis „Abbau abgeschlossen“ an den Kundenstamm", actor,
    });
    try {
      await emitEvent(decommissionExport.offboardedEvent({ centralId: c.central_id, name: c.name, actor, steps }));
    } catch { /* best effort, siehe lib/decommission-export.js */ }
    return true;
  }

  app.get("/api/customers/:id/decommission", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const c = await customerOr404(req, res);
    if (!c) return;
    const list = await checklist(c);
    // Ein später erstelltes Export-Paket kann der letzte fehlende Schritt sein — auch das schließt ab.
    if (!list.completed) list.completed = await maybeComplete(c, list.steps, currentUser(req));
    const agents = (await pool.query(
      `SELECT id, hostname, status, agent_version, mesh_node_id, last_seen_at, service_mode, customer_id, location_id, general_device_id
         FROM rmm_agents WHERE customer_id = $1 ORDER BY hostname`, [c.id])).rows;
    const out = [];
    for (const a of agents) {
      const why = a.status !== "active" ? require("./rmm/command-queue").agentStatusSentence(a)
        : !commandState.agentKnows(a.agent_version, "UNINSTALL_AGENT") ? `Agent ${a.agent_version || "?"} kann sich erst ab 2.7.0 selbst deinstallieren.`
        : await commandQueue.refusal(pool, a, "UNINSTALL_AGENT");
      out.push({
        id: a.id, hostname: a.hostname, status: a.status, agentVersion: a.agent_version, lastSeenAt: a.last_seen_at,
        mesh: Boolean(a.mesh_node_id), uninstallReady: !why, uninstallReason: why || "",
      });
    }
    const profiles = (await pool.query(
      `SELECT count(*)::int AS n FROM rmm_enrollment_profiles WHERE customer_id = $1 AND enabled AND revoked_at IS NULL`, [c.id])).rows[0].n;
    const seenThisMonth = (await pool.query(
      `SELECT count(*)::int AS n FROM rmm_agents WHERE customer_id = $1 AND last_seen_at >= date_trunc('month', now())`, [c.id])).rows[0].n;
    const openCommands = (await pool.query(
      `SELECT type, status, count(*)::int AS n FROM rmm_commands WHERE customer_id = $1 AND type IN ('REMOTE_UNINSTALL', 'UNINSTALL_AGENT')
          AND created_at > now() - interval '30 days' GROUP BY type, status`, [c.id])).rows;
    res.json({
      customer: { id: c.id, name: c.name, deleted_at: c.deleted_at, central_id: c.central_id || null },
      steps: list.steps, exportPackage: list.pkg, completed: list.completed,
      agents: out, openProfiles: profiles, agentsSeenThisMonth: seenThisMonth, uninstallCommands: openCommands,
    });
  });

  app.post("/api/customers/:id/decommission/steps/:key", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const c = await customerOr404(req, res);
    if (!c) return;
    const step = DECOMMISSION_STEPS.find((s) => s.key === req.params.key);
    if (!step) return res.status(404).json({ error: "Unbekannter Schritt." });
    const done = req.body && req.body.done === true;
    const note = cleanName(req.body && req.body.note, 500);
    if (done) {
      await pool.query(
        `INSERT INTO customer_offboarding (customer_id, step, done_by, note) VALUES ($1, $2, $3, $4)
         ON CONFLICT (customer_id, step) DO UPDATE SET done_at = now(), done_by = EXCLUDED.done_by, note = EXCLUDED.note`,
        [c.id, step.key, currentUser(req), note]);
    } else {
      await pool.query(`DELETE FROM customer_offboarding WHERE customer_id = $1 AND step = ANY($2::text[])`, [c.id, [step.key, decommissionExport.DONE_MARKER]]);
    }
    await logAudit(pool, {
      customerId: c.id, customerName: c.name, entityType: "customer_offboarding", entityName: c.name, action: done ? "decommission-step" : "decommission-step-undone",
      detail: `Kunde abbauen: „${step.label}“ ${done ? "erledigt" : "wieder offen"}${note ? ` — ${note}` : ""}`, actor: currentUser(req),
    });
    const completed = done ? await maybeComplete(c, (await checklist(c)).steps, currentUser(req)) : false;
    res.json({ ok: true, completed });
  });

  app.post("/api/customers/:id/decommission/uninstall", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const c = await customerOr404(req, res);
    if (!c) return;
    const b = req.body || {};
    if (String(b.confirm || "").trim() !== c.name) return res.status(400).json({ error: "Zur Bestätigung den Kundennamen genau so eintippen." });
    const wantMesh = b.mesh !== false;
    const wantAgent = b.agent === true;
    if (!wantMesh && !wantAgent) return res.status(400).json({ error: "Nichts ausgewählt." });
    const agents = (await pool.query(`SELECT * FROM rmm_agents WHERE customer_id = $1 AND status = 'active' ORDER BY hostname`, [c.id])).rows;
    const actor = currentUser(req);
    const results = [];
    for (const agent of agents) {
      const r = { agentId: agent.id, hostname: agent.hostname, mesh: null, agent: null };
      if (wantMesh && agent.mesh_node_id) {
        const out = await commandQueue.enqueue(pool, { agent, type: "REMOTE_UNINSTALL", createdBy: actor, source: "offboarding", logAudit, auditDetail: "Kunde abbauen: Fernsteuerung entfernen" });
        r.mesh = out.error ? { ok: false, error: out.error } : { ok: true, commandId: out.id };
      }
      if (wantAgent) {
        // Einheitlicher Weg (feat/agent-27): Bestätigung je Gerät mit seinem Rechnernamen.
        const out = await agentLifecycle.requestUninstall(pool, { agent, confirm: agent.hostname, user: actor, logAudit });
        r.agent = out.status === 202 ? { ok: true, commandId: out.body.id } : { ok: false, error: out.body.error };
      }
      results.push(r);
    }
    const count = (k) => results.filter((r) => r[k] && r[k].ok).length;
    await logAudit(pool, {
      customerId: c.id, customerName: c.name, entityType: "customer_offboarding", entityName: c.name, action: "decommission-uninstall",
      detail: `Kunde abbauen: ${count("mesh")} × Fernsteuerung entfernen, ${count("agent")} × Agent deinstallieren angelegt (${agents.length} aktive Agenten)`, actor,
    });
    res.json({ results });
  });

  app.post("/api/customers/:id/decommission/revoke-profiles", async (req, res) => {
    if (!adminOnly(req, res)) return;
    const c = await customerOr404(req, res);
    if (!c) return;
    const { rowCount } = await pool.query(
      `UPDATE rmm_enrollment_profiles SET enabled = false, revoked_at = now() WHERE customer_id = $1 AND revoked_at IS NULL`, [c.id]);
    await logAudit(pool, {
      customerId: c.id, customerName: c.name, entityType: "rmm_enrollment_profiles", entityName: c.name, action: "revoked",
      detail: `Kunde abbauen: ${rowCount} Registrierungs-Profil(e) widerrufen — registrierte Agenten bleiben davon unberührt`, actor: currentUser(req),
    });
    res.json({ revoked: rowCount });
  });
}

// Tickets/Runbooks eines Technikers über deren lesende interne Schnittstelle (Dienst-Token per
// serviceFetch, iss doku). Nie werfen: { available:false } statt Fehler.
function externalFetcher({ fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const urls = {
    tickets: process.env.TICKETS_URL || "http://tickets:3000",
    runbooks: process.env.RUNBOOKS_URL || "http://runbooks:3000",
  };
  return async (app, username) => {
    if (!serviceAuth.canCall(app) || !urls[app] || !fetchImpl) return { available: false };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await serviceFetch(app, `${urls[app].replace(/\/+$/, "")}/api/internal/offboarding?user=${encodeURIComponent(username)}`, {
        fetch: fetchImpl, iss: "doku", headers: { accept: "application/json" }, signal: ctrl.signal,
      });
      if (!res.ok) return { available: false };
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.items)) return { available: false };
      return { available: true, count: Number(data.count) || 0, items: data.items.slice(0, 50), listUrl: typeof data.listUrl === "string" ? data.listUrl : "" };
    } catch {
      return { available: false };
    } finally {
      clearTimeout(timer);
    }
  };
}

module.exports = { register, externalFetcher, DECOMMISSION_STEPS, SECRET_DAYS };
