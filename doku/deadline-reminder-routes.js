// Fristen-Erinnerungen — HTTP-Schicht (Welle 3, Paket I). Zwei getrennte Dinge:
//
//   Fristart-Vorgaben   (/api/fristen/einstellungen)  nur Administratoren, wie die Asset-Typen in
//                       assets-routes.js: eine Fristart wirkt bei ALLEN Kunden.
//   Frist-Überschreibung (/api/fristen/override)       jeder mit Schreibrecht, wie das Bearbeiten
//                       jedes anderen Datensatzes — die globale Schreibsperre in server.js hat das
//                       für "doku-readonly" schon entschieden, hier steht deshalb KEINE zweite
//                       Schreibprüfung (gleiche Begründung wie in assets-routes.js).
"use strict";

const {
  DEFAULT_STAGES, normalizeStages, fristartKey, defaultStagesFor,
} = require("./lib/deadline-reminder");
const { OWNER_SQL } = require("./assets-routes");

const FRISTART_RE = /^asset:(\d+)$/;
// m365: Verlängerung eines Microsoft-365-Abonnements (M365-Import, Migration 037).
// warranty: Garantieende eines Geräts (Migration 064, Paket P17 fristen).
// rackcheck: nächste Prüfung eines Schranks vor Ort (Migration 202612251800, lib/rack-check-due.js).
const KNOWN_KINDS = new Set(["asset", "license", "credential", "m365", "warranty", "rackcheck"]);
const KNOWN_FRISTARTEN = new Set(["license", "credential", "m365", "warranty", "rackcheck"]);

function register(app, { pool, logAudit, currentUser, isAdminReq }) {
  // Wie requireAdmin in documents-routes.js: eine Fristart-Vorgabe wirkt bei allen Kunden, deshalb
  // nur Administratoren. Antwortet selbst und schreibt die Ablehnung in den Verlauf.
  function requireAdmin(req, res) {
    if (isAdminReq(req)) return true;
    logAudit(pool, {
      entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
      detail: "Fristen-Vorgaben bearbeiten ist Administratoren vorbehalten", actor: currentUser(req), result: "denied",
    }).catch((e) => console.error("audit:", e.message));
    res.status(403).json({ error: "Fristen-Vorgaben sind Administratoren vorbehalten." });
    return false;
  }

  // Jede Fristart, die es geben kann: license, credential, und jeder Asset-Typ mit mindestens
  // einem Ablauffeld (dieselbe Einschränkung wie expiringAssets in assets-routes.js — ein Typ ohne
  // Ablauffeld hat auch nie eine Frist, für die eine Vorgabe Sinn ergäbe). Eigene Zeile in
  // doku_reminder_settings nur, wenn ein Admin sie schon einmal abweichend von DEFAULT_STAGES
  // eingestellt hat ("custom": true).
  app.get("/api/fristen/einstellungen", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const [types, settings] = await Promise.all([
      pool.query(
        `SELECT id, name, icon FROM asset_types
          WHERE fields_json @> '[{"expires": true}]'::jsonb AND archived = false
          ORDER BY sort_order, name`
      ),
      pool.query(`SELECT fristart, stages_json, enabled, updated_at, updated_by FROM doku_reminder_settings`),
    ]);
    const byFristart = new Map(settings.rows.map((r) => [r.fristart, r]));
    const base = [
      { fristart: "license", label: "Lizenzen", icon: "file-text" },
      { fristart: "credential", label: "Zugänge erneuern", icon: "lock" },
      { fristart: "m365", label: "Microsoft-365-Verlängerungen", icon: "file-text" },
      { fristart: "warranty", label: "Garantie (Geräte)", icon: "shield" },
      { fristart: "rackcheck", label: "Schrankprüfung vor Ort", icon: "server" },
      ...types.rows.map((t) => ({ fristart: fristartKey("asset", t.id), label: t.name, icon: t.icon })),
    ];
    const items = base.map((f) => {
      const s = byFristart.get(f.fristart);
      return {
        ...f,
        stages: s ? s.stages_json : defaultStagesFor(f.fristart),
        enabled: s ? s.enabled : true,
        custom: !!s,
        updatedAt: s ? s.updated_at : null,
        updatedBy: s ? s.updated_by : "",
      };
    });
    res.json({ items, defaultStages: DEFAULT_STAGES });
  });

  app.put("/api/fristen/einstellungen/:fristart", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const fristart = String(req.params.fristart || "");
    if (!KNOWN_FRISTARTEN.has(fristart) && !FRISTART_RE.test(fristart)) {
      return res.status(400).json({ error: "Unbekannte Fristart." });
    }
    const m = FRISTART_RE.exec(fristart);
    if (m) {
      const t = await pool.query(`SELECT 1 FROM asset_types WHERE id = $1`, [Number(m[1])]);
      if (t.rows.length === 0) return res.status(404).json({ error: "Asset-Typ nicht gefunden." });
    }
    let stages;
    try {
      stages = normalizeStages(req.body.stages ?? DEFAULT_STAGES);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const enabled = req.body.enabled !== false;
    const actor = currentUser(req);
    await pool.query(
      `INSERT INTO doku_reminder_settings (fristart, stages_json, enabled, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, $4, now())
       ON CONFLICT (fristart) DO UPDATE
         SET stages_json = $2::jsonb, enabled = $3, updated_by = $4, updated_at = now()`,
      [fristart, JSON.stringify(stages), enabled, actor]
    );
    await logAudit(pool, {
      entityType: "fristen_einstellung", entityName: fristart, action: "updated",
      detail: `Vorlaufstufen ${stages.join("/") || "keine"}, ${enabled ? "aktiv" : "abgeschaltet"}`, actor,
    });
    res.json({ fristart, stages, enabled, custom: true });
  });

  // Zurücksetzen auf DEFAULT_STAGES: die Zeile verschwindet, statt sie mit den Vorgabewerten neu
  // zu schreiben — "custom: false" in der Antwort sagt das der Oberfläche unmittelbar, ohne dass
  // sie zwei Fälle (gelöscht/gleichlautend gespeichert) auseinanderhalten müsste.
  app.delete("/api/fristen/einstellungen/:fristart", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const fristart = String(req.params.fristart || "");
    await pool.query(`DELETE FROM doku_reminder_settings WHERE fristart = $1`, [fristart]);
    await logAudit(pool, { entityType: "fristen_einstellung", entityName: fristart, action: "reset", actor: currentUser(req) });
    res.json({ fristart, stages: defaultStagesFor(fristart), enabled: true, custom: false });
  });

  // Überschreibung/Abschaltung EINER einzelnen Frist. `stages: null` löscht die Überschreibung
  // (die Fristart-Vorgabe gilt wieder), ein leeres Array `[]` heißt "für diese eine Frist nie
  // erinnern", eine nicht-leere Liste sind eigene Vorlaufstufen. OWNER_SQL (dieselbe Tabelle wie
  // in assets-routes.js) prüft, dass es die Frist wirklich gibt — kein Ziel aus dem Nichts.
  app.put("/api/fristen/override", async (req, res) => {
    const kind = String(req.body.kind || "");
    if (!KNOWN_KINDS.has(kind)) return res.status(400).json({ error: "Unbekannte Art." });
    const recordId = Number(req.body.recordId);
    if (!Number.isInteger(recordId) || recordId < 1) return res.status(400).json({ error: "Ungültiger Datensatz." });
    const fieldKey = String(req.body.fieldKey || "").trim().slice(0, 64) ||
      (kind === "license" ? "ablaufdatum" : kind === "credential" ? "rotation" : kind === "m365" ? "verlaengerung" : kind === "warranty" ? "warranty_until" : kind === "rackcheck" ? "rack_check" : "");
    if (!fieldKey) return res.status(400).json({ error: "Feldschlüssel fehlt." });

    const owner = await pool.query(OWNER_SQL[kind], [recordId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden." });

    const actor = currentUser(req);
    if (req.body.stages === null) {
      await pool.query(
        `DELETE FROM doku_reminder_overrides WHERE kind = $1 AND record_id = $2 AND field_key = $3`,
        [kind, recordId, fieldKey]
      );
      await logAudit(pool, {
        customerId: owner.rows[0].customer_id, entityType: "fristen_override", entityName: `${kind}:${recordId}`,
        action: "reset", detail: fieldKey, actor,
      });
      return res.json({ kind, recordId, fieldKey, stages: null });
    }

    let stages;
    try {
      stages = normalizeStages(req.body.stages);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    await pool.query(
      `INSERT INTO doku_reminder_overrides (kind, record_id, field_key, stages_json, updated_by, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, now())
       ON CONFLICT (kind, record_id, field_key) DO UPDATE
         SET stages_json = $4::jsonb, updated_by = $5, updated_at = now()`,
      [kind, recordId, fieldKey, JSON.stringify(stages), actor]
    );
    await logAudit(pool, {
      customerId: owner.rows[0].customer_id, entityType: "fristen_override", entityName: `${kind}:${recordId}`,
      action: "updated", detail: `${fieldKey}: ${stages.join("/") || "nicht erinnern"}`, actor,
    });
    res.json({ kind, recordId, fieldKey, stages });
  });
}

module.exports = { register };
