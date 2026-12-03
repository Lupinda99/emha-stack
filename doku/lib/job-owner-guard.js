// Offboarding-Automatik für Jobs (S1-Audit, Paket S6 / Befund N14). Ein Job mit Zeitplan läuft im
// Namen seines Besitzers (rmm_jobs.owner, sonst created_by). Ist dieser Techniker in Authentik
// deaktiviert, lief der Job bisher einfach weiter — bis jemand im Offboarding-Assistenten
// (offboarding-routes.js) „übergeben" oder „pausieren" drückte.
//
// Jetzt gleicht doku stündlich mit settings GET /api/internal/users ab (lib/settings-users.js) und
// schaltet Jobs mit Zeitplan aus, deren Besitzer dort als DEAKTIVIERT steht. Bewusst NICHT
// ausgeschaltet wird:
//   - bei unbekanntem Verzeichnis (settings nicht erreichbar oder nicht eingerichtet) — lieber zu
//     spät als ein Patch- oder Backup-Job zu früh aus;
//   - bei einem Besitzer, den Authentik gar nicht kennt — created_by kann ein Import, ein
//     Systemkonto oder ein Anzeigename sein; das klärt der Offboarding-Assistent von Hand.
// Der Grund steht in rmm_jobs.paused_reason (Migration 050) und im Protokoll; die Jobliste zeigt
// ihn. Wer den Job wieder einschaltet, ohne ihn zu übergeben, bekommt ihn beim nächsten Abgleich
// erneut ausgeschaltet — übergeben heißt: im Offboarding-Assistenten einem aktiven Techniker geben.
"use strict";

const ACTOR = "Offboarding-Abgleich";
const LOCK = 7762;

function keysOf(user) {
  return [user.username, user.email].map((v) => String(v || "").trim().toLowerCase()).filter(Boolean);
}

// Rein: Menge der Schlüssel (Anmeldename, Mail) deaktivierter Nutzer. Ein Schlüssel, der auch zu
// einem AKTIVEN Konto gehört (umbenannt, Mail weitergegeben), zählt nicht als deaktiviert.
function inactiveKeys(directory) {
  const active = new Set();
  const inactive = new Map();
  for (const u of directory || []) {
    if (!u) continue;
    for (const k of keysOf(u)) {
      if (u.active) active.add(k);
      else inactive.set(k, u);
    }
  }
  for (const k of active) inactive.delete(k);
  return inactive;
}

// directory: Liste {uid, username, name, email, active} oder null (unbekannt → nichts tun).
async function pauseJobsOfInactiveOwners(pool, directory, { logAudit = null } = {}) {
  const out = { paused: [], pausedRules: [], pausedChecks: [] };
  if (!Array.isArray(directory) || !directory.length) return out;
  const inactive = inactiveKeys(directory);
  if (!inactive.size) return out;
  const client = await pool.connect();
  try {
    const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK])).rows[0].ok;
    if (!got) return out;
    try {
      const { rows } = await client.query(
        `UPDATE rmm_jobs SET enabled = false, updated_by = $2, updated_at = now(),
                paused_reason = 'Besitzer ' || COALESCE(NULLIF(owner, ''), created_by) || ' ist deaktiviert — im Offboarding einem aktiven Techniker übergeben'
          WHERE enabled AND COALESCE(schedule->>'kind', 'manual') <> 'manual'
            AND lower(COALESCE(NULLIF(owner, ''), created_by)) = ANY($1::text[])
          RETURNING id, name, customer_id, COALESCE(NULLIF(owner, ''), created_by) AS owner`,
        [[...inactive.keys()], ACTOR]);
      for (const j of rows) {
        out.paused.push({ id: j.id, name: j.name, owner: j.owner });
        if (logAudit) {
          const u = inactive.get(String(j.owner).toLowerCase());
          await logAudit(client, {
            customerId: j.customer_id || undefined, entityType: "rmm_jobs", entityName: j.name, action: "job-paused",
            detail: `Offboarding-Abgleich: Job ausgeschaltet, Besitzer ${(u && (u.name || u.username)) || j.owner} ist in Authentik deaktiviert`,
            actor: ACTOR,
          }).catch(() => {});
        }
      }
      // Automatik-Regeln (Audit C3): sie laufen ebenfalls ohne Menschen weiter — Geräteaktionen,
      // Webhooks an eine gespeicherte Adresse. Verantwortlich ist, wer sie zuletzt geändert hat
      // (updated_by, sonst created_by): schaltet ein aktiver Techniker sie wieder ein, gehört sie ihm
      // und bleibt an.
      const rules = (await client.query(
        `UPDATE rmm_automation_rules SET enabled = false, updated_by = $2, updated_at = now()
          WHERE enabled AND lower(COALESCE(NULLIF(updated_by, ''), created_by)) = ANY($1::text[])
          RETURNING id, name, customer_id`,
        [[...inactive.keys()], ACTOR])).rows;
      for (const r of rules) {
        out.pausedRules.push({ id: r.id, name: r.name });
        if (logAudit) {
          await logAudit(client, {
            customerId: r.customer_id || undefined, entityType: "rmm_automation_rules", entityName: r.name, action: "automation-rule-disabled",
            detail: "Offboarding-Abgleich: Regel ausgeschaltet, ihr Verantwortlicher ist in Authentik deaktiviert",
            actor: ACTOR,
          }).catch(() => {});
        }
      }
      // Checks MIT automatischer Behebung (Nutzerentscheidung 2026-12-03): die Behebung führt ohne
      // Menschen Befehle auf Kundengeräten aus — im Namen dessen, der sie zuletzt gespeichert hat
      // (updated_by, sonst created_by). Ist er deaktiviert, geht der Check aus, bis ein aktiver
      // Techniker ihn wieder einschaltet (dann gehört er ihm). Checks OHNE Behebung bleiben an:
      // sie beobachten nur.
      const checkRows = (await client.query(
        `UPDATE rmm_checks SET enabled = false, updated_by = $2
          WHERE enabled AND remediation IS NOT NULL AND remediation <> 'null'::jsonb
            AND lower(COALESCE(NULLIF(updated_by, ''), created_by)) = ANY($1::text[])
          RETURNING id, name, customer_id`,
        [[...inactive.keys()], ACTOR])).rows;
      for (const c of checkRows) {
        out.pausedChecks.push({ id: c.id, name: c.name });
        if (logAudit) {
          await logAudit(client, {
            customerId: c.customer_id || undefined, entityType: "rmm_checks", entityName: c.name, action: "check-disabled",
            detail: "Offboarding-Abgleich: Check mit automatischer Behebung ausgeschaltet, sein Verantwortlicher ist in Authentik deaktiviert",
            actor: ACTOR,
          }).catch(() => {});
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return out;
}

module.exports = { pauseJobsOfInactiveOwners, inactiveKeys, ACTOR };
