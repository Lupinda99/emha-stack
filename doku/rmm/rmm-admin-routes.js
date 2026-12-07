// RMM-Verwaltung (Portal, 2026-09-28): der Stand aller Einstellungsbereiche in EINEM Aufruf, für die
// Kacheln der Startseite (global) und die Seite eines Kunden. Nur Zähler und Zustände — bearbeitet
// wird weiter auf den Seiten der Bereiche.
//
// Mit customerId: was für diesen Kunden gilt oder nur ihm gehört (kundeneigene Checks, Skripte,
// Jobs …), dazu seine Richtlinie, Installationsprofile, Notbremse und Bedenkzeit. Ohne: die
// globalen Werte und wie viele Kunden etwas Eigenes haben.
const policies = require("./policies");
const { pendingPatchCountSql } = require("../lib/patch-states");
const maintenanceLib = require("../lib/maintenance");
const { scopeOf, allows, unrestricted } = require("../lib/rmm-scope");

const KILL_SWITCHES = ["agent_commands", "automation_commands", "patch_rollout"];

// Zeile → Zahl; count() kommt aus pg als int, wenn ::int dran steht.
const n = (r, k = "n") => (r && r[k]) || 0;

async function summary(db, customerId) {
  const c = customerId || null;
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0] || {};
  const all = async (sql, params = []) => (await db.query(sql, params)).rows;
  // Kundeneigenes (customer_id = c) bzw. ohne Kunde: global (customer_id IS NULL) und
  // kundeneigen (IS NOT NULL) getrennt.
  // Kunden im Papierkorb zählen nicht mit.
  const owned = (table, extra = "TRUE") => one(
    `SELECT count(*) FILTER (WHERE t.customer_id IS NULL AND ${extra})::int AS global,
            count(*) FILTER (WHERE t.customer_id IS NOT NULL AND ${extra})::int AS customers,
            count(DISTINCT t.customer_id) FILTER (WHERE t.customer_id IS NOT NULL AND ${extra})::int AS customer_count,
            count(*) FILTER (WHERE t.customer_id = $1 AND ${extra})::int AS own
       FROM ${table} t LEFT JOIN customers k ON k.id = t.customer_id
      WHERE t.customer_id IS NULL OR k.deleted_at IS NULL`, [c]);

  const policyRows = await all(
    `SELECT p.scope, p.customer_id, p.location_id, p.general_device_id, p.settings,
            COALESCE(p.customer_id, l.customer_id, d.customer_id) AS owner
       FROM rmm_policies p
       LEFT JOIN locations l ON l.id = p.location_id
       LEFT JOIN general_devices d ON d.id = p.general_device_id
       LEFT JOIN customers k ON k.id = COALESCE(p.customer_id, l.customer_id, d.customer_id)
      WHERE p.scope IN ('global', 'role') OR k.deleted_at IS NULL`);
  const globalRow = policyRows.find((p) => p.scope === "global");
  const layers = [{ scope: "global", label: "Global", settings: globalRow ? globalRow.settings : {} }];
  const custRow = c ? policyRows.find((p) => p.scope === "customer" && p.customer_id === c) : null;
  if (custRow) layers.push({ scope: "customer", label: "Kunde", settings: custRow.settings });
  const eff = policies.effectivePolicy(layers).values;

  const [checks, templates, notify, groups, software, scripts, jobs, maintenance, versions, agents, flags, holds, profiles, bedenkzeit, customerFlags, pendingPatches] = await Promise.all([
    owned("rmm_checks", "enabled"),
    one(`SELECT count(DISTINCT template_key)::int AS n FROM rmm_checks WHERE template_key IS NOT NULL AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1)`, [c]),
    owned("rmm_notification_rules", "enabled"),
    owned("rmm_device_groups"),
    owned("rmm_software_catalog", "archived_at IS NULL"),
    owned("rmm_scripts", "archived_at IS NULL"),
    one(`SELECT count(*) FILTER (WHERE enabled AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1))::int AS enabled,
                count(*) FILTER (WHERE enabled AND schedule IS NOT NULL AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1))::int AS scheduled,
                count(*) FILTER (WHERE paused_reason IS NOT NULL AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1))::int AS paused,
                min(next_run_at) FILTER (WHERE enabled AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1)) AS next_run_at
           FROM rmm_jobs`, [c]),
    // Aktive Fenster nach ACTIVE_SQL (die eine Wahrheit; eine Serienzeile ist kein Fenster) und die laufenden Serien.
    one(`SELECT count(*) FILTER (WHERE ${maintenanceLib.ACTIVE_SQL("m")})::int AS n,
                count(*) FILTER (WHERE m.recurrence IS NOT NULL AND m.ended_at IS NULL
                                  AND COALESCE(m.recurrence->>'until', '9999-12-31') >= to_char(now() AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD'))::int AS series
           FROM rmm_maintenance m JOIN customers k ON k.id = m.customer_id AND k.deleted_at IS NULL
          WHERE ($1::int IS NULL OR m.customer_id = $1)`, [c]),
    one(`SELECT current_version, recommended_version, minimum_version FROM rmm_agent_versions ORDER BY id DESC LIMIT 1`),
    one(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
                count(*) FILTER (WHERE approval_pending_at IS NOT NULL AND status <> 'revoked')::int AS pending,
                count(*) FILTER (WHERE status = 'quarantined')::int AS quarantined
           FROM rmm_agents a WHERE ($1::int IS NULL OR a.customer_id = $1)
            AND EXISTS (SELECT 1 FROM customers k WHERE k.id = a.customer_id AND k.deleted_at IS NULL)`, [c]),
    // Notaus/Notbremse sind ein Veto (feature-flags.js resolve): jedes AUS auf einer passenden
    // Ebene gilt — für einen Kunden also global, seine eigene Zeile und die seiner Standorte/Geräte.
    all(`SELECT f.flag, f.scope, f.scope_id, k.name AS customer_name, l.name AS location_name, d.name AS device_name
           FROM rmm_feature_flags f
           LEFT JOIN locations l ON f.scope = 'location' AND l.id = f.scope_id
           LEFT JOIN general_devices d ON f.scope = 'device' AND d.id = f.scope_id
           LEFT JOIN customers k ON k.id = CASE f.scope WHEN 'customer' THEN f.scope_id WHEN 'location' THEN l.customer_id WHEN 'device' THEN d.customer_id END
          WHERE f.enabled = false AND f.flag = ANY($1::text[]) AND (f.scope = 'global' OR (f.scope_id IS NOT NULL AND k.deleted_at IS NULL))
            AND ($2::int IS NULL OR f.scope = 'global' OR k.id = $2)`, [KILL_SWITCHES, c]),
    one(`SELECT count(*)::int AS n FROM rmm_patch_holds WHERE lifted_at IS NULL AND ($1::int IS NULL OR customer_id IS NULL OR customer_id = $1)`, [c]),
    c ? one(`SELECT count(*) FILTER (WHERE enabled AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()))::int AS active,
                    count(*)::int AS total
               FROM rmm_enrollment_profiles WHERE customer_id = $1`, [c]) : null,
    c ? one(`SELECT enabled FROM rmm_hold_settings WHERE customer_id = $1`, [c]) : null,
    // Kunde › RMM-Einstellungen, Karte „Notaus des Kunden" (Navigations-Umbau Welle 2): die eigene
    // Zeile des Kunden je Notaus-Schalter. Zum Umschalten (PUT/DELETE /api/rmm/flags) braucht die
    // Oberfläche id und Wert GENAU dieser Ebene, nicht nur das Veto-Ergebnis in `stops`.
    c ? all(`SELECT id, flag, enabled FROM rmm_feature_flags WHERE scope = 'customer' AND scope_id = $1 AND flag = ANY($2::text[])`, [c, KILL_SWITCHES]) : null,
    one(`SELECT ${pendingPatchCountSql("($1::int IS NULL OR a.customer_id = $1)")} AS n`, [c]),
  ]);

  const byScope = (scope) => policyRows.filter((p) => p.scope === scope && (!c || Number(p.owner) === c));
  return {
    customerId: c,
    policy: {
      level: eff.remoteLevel,
      globalOverrides: globalRow ? Object.keys(globalRow.settings || {}).length : 0,
      customerOverrides: custRow ? Object.keys(custRow.settings || {}).length : 0,
      customers: byScope("customer").length,
      locations: byScope("location").length,
      devices: byScope("device").length,
      roles: c ? 0 : byScope("role").length,
      patchMode: eff.patchMode,
    },
    checks: { ...checks, templates: n(templates) },
    notifications: notify,
    groups,
    software,
    scripts,
    jobs: { enabled: n(jobs, "enabled"), scheduled: n(jobs, "scheduled"), paused: n(jobs, "paused"), nextRunAt: jobs.next_run_at || null },
    maintenanceActive: n(maintenance),
    maintenanceSeries: n(maintenance, "series"),
    agentVersions: versions.current_version ? {
      current: versions.current_version, recommended: versions.recommended_version, minimum: versions.minimum_version,
    } : null,
    agents: { active: n(agents, "active"), pending: n(agents, "pending"), quarantined: n(agents, "quarantined") },
    stops: flags.map((f) => ({ flag: f.flag, scope: f.scope, customerName: f.customer_name || "", where: f.location_name || f.device_name || "" })),
    patchHolds: n(holds),
    patchPending: n(pendingPatches),
    profiles: profiles ? { active: n(profiles, "active"), total: n(profiles, "total") } : null,
    bedenkzeit: c ? Boolean(bedenkzeit && bedenkzeit.enabled) : null,
    // Je Notaus-Schalter die Kundenzeile: enabled false = beim Kunden ausgelöst, true = ausdrücklich
    // an, null = keine eigene Zeile (es gilt, was darüber steht).
    customerFlags: c ? KILL_SWITCHES.map((flag) => {
      const r = (customerFlags || []).find((x) => x.flag === flag);
      return { flag, id: r ? r.id : null, enabled: r ? r.enabled : null };
    }) : null,
  };
}

// Kundenkreis (Rechte je Kunde): Beschränkte sehen die Übersicht nur für einen sichtbaren Kunden; die
// kundenübergreifenden Zähler (Einträge/Zahl anderer Kunden) werden auf den eigenen Kunden gekürzt.
function scopeSummary(out) {
  for (const k of ["checks", "notifications", "groups", "software", "scripts"]) {
    const o = out[k];
    if (o) { o.customers = o.own || 0; o.customer_count = o.own ? 1 : 0; }
  }
  return out;
}

function register(app, { pool, requirePermission }) {
  app.get("/api/rmm/admin/summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    let customerId = null;
    if (req.query.customerId !== undefined && req.query.customerId !== "") {
      customerId = Number(req.query.customerId);
      if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ error: "Ungültiger Kunde." });
      const k = (await pool.query(`SELECT id FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId])).rows[0];
      if (!k) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    const sc = scopeOf(req);
    if (!allows(sc, customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const out = await summary(pool, customerId);
    res.json(unrestricted(sc, "admin-zaehler") ? out : scopeSummary(out));
  });
}

module.exports = { register, summary, KILL_SWITCHES };
