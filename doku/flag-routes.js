"use strict";
// Feature Flags und Notaus (Kap. 154): GET/PUT /api/rmm/flags, DELETE /api/rmm/flags/:id.
// Eigenes Modul, damit die Rechte (lib/brake-rights.js) ohne Postgres testbar sind
// (flag-routes.test.js). Die Patch-Notbremse je Kunde/Standort/Gerät schreibt nur dieser Weg.
const featureFlags = require("./feature-flags");
const { cancelQueuedInstalls, cancelQueuedSwUpdates, brakeScope } = require("./lib/patch-brake");
const { killSwitchRightsNeeded, missingRight } = require("./lib/brake-rights");
const { unrestricted } = require("./lib/rmm-scope");

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, revokeRemoteForLock }) {
  app.get("/api/rmm/flags", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return; // AP-9
    const { rows } = await pool.query(
      `SELECT f.*, CASE f.scope WHEN 'customer' THEN c.name WHEN 'location' THEN l.name WHEN 'device' THEN g.name ELSE '' END AS scope_name,
              -- Abschluss-Fixrunde D5: Kunde der Ausnahme (für den Link „beim Kunden“ und die Notaus-Karte dort).
              CASE f.scope WHEN 'customer' THEN f.scope_id WHEN 'location' THEN l.customer_id WHEN 'device' THEN g.customer_id END AS owner_customer_id
         FROM rmm_feature_flags f
         LEFT JOIN customers c ON f.scope = 'customer' AND c.id = f.scope_id
         LEFT JOIN locations l ON f.scope = 'location' AND l.id = f.scope_id
         LEFT JOIN general_devices g ON f.scope = 'device' AND g.id = f.scope_id
        ORDER BY f.flag, f.scope, f.scope_id`
    );
    // Kundenkreis (P1): globale Zeilen für alle, Ausnahmen je Kunde/Standort/Gerät nur im Kreis. Review W1
    // Nr. 4: „global" ist nur scope = global — eine Ausnahme, deren Standort/Gerät gelöscht ist (kein
    // Besitzer mehr), bleibt für Beschränkte verborgen.
    const items = unrestricted(req.scope, "flags-alle") ? rows
      : rows.filter((r) => r.scope === "global" || (r.owner_customer_id != null && req.scope.has(r.owner_customer_id)));
    res.json({ flags: featureFlags.FLAGS, scopes: featureFlags.SCOPES, items });
  });

  app.put("/api/rmm/flags", async (req, res) => {
    const flag = String(req.body?.flag || "");
    // Fixrunde 4: Rechte je Schalter (lib/brake-rights.js) — Patch-Notbremse ziehen auch mit
    // rmm.patch.approve, jeden Notaus LÖSEN nur mit rmm.notaus.loesen.
    {
      const def = featureFlags.FLAGS[flag];
      const need = killSwitchRightsNeeded({ flag, killSwitch: !!(def && def.killSwitch), release: req.body?.enabled === true });
      const miss = missingRight(need, (r) => hasPermission(req, r));
      if (miss && !requirePermission(req, res, miss)) return;
    }
    const scope = String(req.body?.scope || "global");
    const scopeId = scope === "global" ? null : Number(req.body?.scope_id);
    const enabled = req.body?.enabled === true;
    if (!featureFlags.FLAGS[flag]) return res.status(400).json({ error: "Unbekanntes Flag." });
    if (featureFlags.FLAGS[flag].planned) return res.status(400).json({ error: "Dieses Flag ist noch geplant und lässt sich nicht schalten." });
    if (!featureFlags.SCOPES.includes(scope)) return res.status(400).json({ error: "Unbekannte Ebene." });
    if (scope !== "global" && !Number.isInteger(scopeId)) return res.status(400).json({ error: "Kennung der Ebene fehlt." });
    if (scope !== "global") {
      const table = { customer: "customers", location: "locations", device: "general_devices" }[scope];
      const exists = (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [scopeId])).rows.length > 0;
      if (!exists) return res.status(404).json({ error: "Diese Kennung gibt es nicht." });
    }
    const { rows } = await pool.query(
      scope === "global"
        ? `INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by) VALUES ($1, 'global', NULL, $2, $3)
           ON CONFLICT (flag) WHERE scope = 'global' DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()
           RETURNING *`
        : `INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by) VALUES ($1, $4, $5, $2, $3)
           ON CONFLICT (flag, scope, scope_id) WHERE scope_id IS NOT NULL DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()
           RETURNING *`,
      scope === "global" ? [flag, enabled, currentUser(req)] : [flag, enabled, currentUser(req), scope, scopeId]
    );
    await logAudit(pool, {
      customerId: scope === "customer" ? scopeId : undefined,
      entityType: "rmm_feature_flags", entityName: flag, action: enabled ? "enabled" : "disabled",
      deviceId: scope === "device" ? scopeId : undefined, locationId: scope === "location" ? scopeId : undefined,
      detail: `${scope}${scopeId ? " " + scopeId : ""}`, actor: currentUser(req),
    });
    // Patch-Notbremse (Abschluss-Fixrunde 3, N1): derselbe Weg wie Windows Update — wartende
    // Installationen des Bereichs werden abgebrochen, egal wo die Bremse gezogen wird.
    if (flag === "patch_rollout" && !enabled) {
      const out = await cancelQueuedInstalls(pool, brakeScope(scope, scopeId));
      rows[0].cancelled = out.cancelled;
      rows[0].running = out.running;
      // Software-Updates (Drittanbieter) hängen an derselben Bremse.
      rows[0].swCancelled = (await cancelQueuedSwUpdates(pool, brakeScope(scope, scopeId))).cancelled;
    }
    // Re-Audit R1 (N12): der Notaus nimmt auch die Fernsteuerung mit — „alles" entzieht alle
    // laufenden Rechte und trennt den Bildschirm, „Skripte und Automatik" Konsole und Dateien.
    if (!enabled && (flag === "agent_commands" || flag === "automation_commands")) {
      revokeRemoteForLock({ scope, id: scopeId, level: flag === "agent_commands" ? "all" : "scripts", reason: "notaus", actor: currentUser(req) },
        { customerId: scope === "customer" ? scopeId : undefined, deviceId: scope === "device" ? scopeId : undefined, entityName: `Notaus ${scope}${scopeId ? " " + scopeId : ""}` });
    }
    res.json(rows[0]);
  });

  app.delete("/api/rmm/flags/:id", async (req, res) => {
    // Eine AUS-Zeile eines Notaus-Schalters zu entfernen löst den Notaus — rmm.notaus.loesen
    // (lib/brake-rights.js, wie PUT).
    const cur = (await pool.query(`SELECT flag, enabled FROM rmm_feature_flags WHERE id = $1`, [Number(req.params.id) || 0])).rows[0];
    {
      const def = cur ? featureFlags.FLAGS[cur.flag] : null;
      const need = killSwitchRightsNeeded({ flag: cur ? cur.flag : "", killSwitch: !!(def && def.killSwitch), release: !!(cur && cur.enabled === false) });
      const miss = missingRight(need, (r) => hasPermission(req, r));
      if (miss && !requirePermission(req, res, miss)) return;
    }
    const { rows } = await pool.query(`DELETE FROM rmm_feature_flags WHERE id = $1 AND scope <> 'global' RETURNING flag, scope, scope_id`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Ausnahme nicht gefunden (globale Einträge werden umgeschaltet, nicht gelöscht)." });
    await logAudit(pool, {
      entityType: "rmm_feature_flags", entityName: rows[0].flag, action: "deleted",
      detail: `Ausnahme ${rows[0].scope} ${rows[0].scope_id} entfernt`, actor: currentUser(req),
    });
    res.status(204).end();
  });
}

module.exports = { register };
