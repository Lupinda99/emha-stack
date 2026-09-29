// Richtlinien-Routen (Masterplan Kap. 58–62). Rechte, Audit und Nutzer kommen aus server.js herein —
// es gibt weiterhin genau eine Rechteprüfung und ein Audit.
const policies = require("./policies");
const policyStore = require("./policy-store");

function register(app, { pool, requirePermission, logAudit, currentUser, onPolicyChanged = null }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // Katalog für die Oberfläche: Einstellungen mit Typ, Grenzen, Standard, Gruppen.
  function catalog() {
    return {
      settings: policies.SETTINGS, roles: policies.ROLES, scopes: policies.SCOPES, scopeLabels: policies.SCOPE_LABELS,
      templates: policies.POLICY_TEMPLATES,
    };
  }

  // Aus dem Request die Ebene lesen und prüfen. Liefert {scope, ref, where, values} oder {error}.
  function layerRef(body) {
    const scope = String(body?.scope || "");
    if (!policies.SCOPES.includes(scope)) return { error: "Unbekannte Ebene." };
    if (scope === "global") return { scope, col: null, value: null };
    if (scope === "role") {
      const role = String(body.role || "");
      if (!policies.ROLES[role]) return { error: "Unbekannte Geräterolle." };
      return { scope, col: "role", value: role };
    }
    const map = { customer: ["customer_id", "customerId"], location: ["location_id", "locationId"], device: ["general_device_id", "deviceId"] };
    const [col, key] = map[scope];
    const id = intId(body[key]);
    if (!id) return { error: `${key} fehlt.` };
    return { scope, col, value: id };
  }

  function whereFor(ref) {
    if (!ref.col) return { sql: "scope = 'global'", params: [] };
    return { sql: `scope = $1 AND ${ref.col} = $2`, params: [ref.scope, ref.value] };
  }

  // Kunde einer Ebene — fürs Audit (damit die Änderung im Kundenprotokoll auftaucht) und für die
  // Prüfung, dass es den Bezug überhaupt gibt.
  async function customerOf(ref) {
    if (ref.scope === "customer") {
      const r = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Kunde ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "location") {
      const r = await pool.query(
        `SELECT l.customer_id AS id, l.name FROM locations l JOIN customers c ON c.id = l.customer_id AND c.deleted_at IS NULL WHERE l.id = $1`,
        [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Standort ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "device") {
      const r = await pool.query(
        `SELECT d.customer_id AS id, d.name FROM general_devices d JOIN customers c ON c.id = d.customer_id AND c.deleted_at IS NULL WHERE d.id = $1`,
        [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Gerät ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "role") return { id: undefined, label: `Geräterolle ${policies.ROLES[ref.value]}` };
    return { id: undefined, label: policies.SCOPE_LABELS.global };
  }

  app.get("/api/rmm/policies", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Optional auf einen Kunden eingeschränkt: seine Ebene, die seiner Standorte und Geräte, dazu
    // Global und alle Rollen (die gelten für ihn mit).
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, l.name AS location_name, d.name AS device_name,
              COALESCE(p.customer_id, l.customer_id, d.customer_id) AS owner_customer_id
         FROM rmm_policies p
         LEFT JOIN customers c ON c.id = p.customer_id
         LEFT JOIN locations l ON l.id = p.location_id
         LEFT JOIN general_devices d ON d.id = p.general_device_id
        WHERE ($1::int IS NULL OR p.scope IN ('global', 'role') OR COALESCE(p.customer_id, l.customer_id, d.customer_id) = $1)
        ORDER BY array_position(ARRAY['global','role','customer','location','device'], p.scope), p.role, c.name, l.name, d.name`,
      [customerId]
    );
    res.json({ items: rows, ...catalog() });
  });

  app.put("/api/rmm/policies", async (req, res) => {
    if (!requirePermission(req, res, "rmm.policies.edit")) return;
    const ref = layerRef(req.body);
    if (ref.error) return res.status(400).json({ error: ref.error });
    const checked = policies.validateLayer(req.body?.settings);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const owner = await customerOf(ref);
    if (!owner) return res.status(404).json({ error: "Bezug nicht gefunden." });

    const w = whereFor(ref);
    const prev = (await pool.query(`SELECT settings FROM rmm_policies WHERE ${w.sql}`, w.params)).rows[0];
    const before = prev ? prev.settings : {};
    const after = checked.settings;

    // Leere Ebene (außer Global) = Zeile weg. Sonst stünden in der Übersicht Ebenen, die nichts tun.
    if (ref.scope !== "global" && Object.keys(after).length === 0) {
      await pool.query(`DELETE FROM rmm_policies WHERE ${w.sql}`, w.params);
    } else if (prev) {
      await pool.query(
        `UPDATE rmm_policies SET settings = $${w.params.length + 1}::jsonb, updated_by = $${w.params.length + 2}, updated_at = now() WHERE ${w.sql}`,
        [...w.params, JSON.stringify(after), currentUser(req)]
      );
    } else {
      const cols = ["scope", "settings", "updated_by"];
      const vals = [ref.scope, JSON.stringify(after), currentUser(req)];
      if (ref.col) { cols.push(ref.col); vals.push(ref.value); }
      await pool.query(
        `INSERT INTO rmm_policies (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
        vals
      );
    }

    // Audit: nur was sich geändert hat, lesbar.
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    const changes = keys
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((k) => `${policies.SETTINGS[k]?.label || k}: ${before[k] === undefined ? "geerbt" : JSON.stringify(before[k])} → ${after[k] === undefined ? "geerbt" : JSON.stringify(after[k])}`);
    if (changes.length) {
      await logAudit(pool, {
        customerId: owner.id, entityType: "rmm_policies", entityName: owner.label, action: "updated",
        detail: changes.join("; ").slice(0, 2000), actor: currentUser(req),
      });
    }
    // Verschärfte Richtlinie entzieht laufende Fernsteuerungs-Rechte (remote-routes.js revokeByPolicy).
    if (changes.length && onPolicyChanged) onPolicyChanged(currentUser(req));
    res.json({ ok: true, changed: changes.length });
  });

  // Effektive Richtlinie eines Geräts oder Agenten, mit Herkunft je Einstellung (Kap. 60:
  // "Inherited" / "Overridden").
  app.get("/api/rmm/policies/effective", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agentId = intId(req.query.agentId);
    const deviceId = intId(req.query.deviceId);
    let agent = null;
    if (agentId) {
      agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [agentId])).rows[0];
    } else if (deviceId) {
      agent = (await pool.query(
        `SELECT * FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked' ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
        [deviceId])).rows[0];
      if (!agent) {
        // Gerät ohne Agent: trotzdem rechnen (was würde gelten, wenn hier einer installiert wird).
        const d = (await pool.query(`SELECT id, customer_id, location_id, os, geraetetyp FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
        if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
        agent = { customer_id: d.customer_id, location_id: d.location_id, general_device_id: d.id, os: d.os, device_type: d.geraetetyp };
      }
    }
    if (!agent) return res.status(404).json({ error: "Agent oder Gerät nicht gefunden." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    res.json({
      role: eff.role, explicitRole: agent.role || "", detectedRole: agent.detected_role || "",
      values: eff.values, sources: eff.sources, layers: eff.layers,
      agentId: agent.id || null, customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id,
      ...catalog(),
    });
  });

  // Rolle eines Agenten ausdrücklich setzen (leer = wieder ableiten).
  app.put("/api/agents/:id/role", async (req, res) => {
    if (!requirePermission(req, res, "rmm.policies.edit")) return;
    const agentId = intId(req.params.id);
    if (!agentId) return res.status(404).json({ error: "Agent nicht gefunden." });
    const role = String(req.body?.role || "");
    if (role && !policies.ROLES[role]) return res.status(400).json({ error: "Unbekannte Geräterolle." });
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET role = $1 WHERE id = $2 RETURNING customer_id, hostname, general_device_id`,
      [role, agentId]
    );
    if (!rows[0]) return res.status(404).json({ error: "Agent nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_agents", entityName: rows[0].hostname, action: "role-set",
      agentId, deviceId: rows[0].general_device_id || undefined,
      detail: role ? `Geräterolle ausdrücklich: ${policies.ROLES[role]}` : "Geräterolle wieder automatisch",
      actor: currentUser(req),
    });
    res.json({ ok: true });
  });
}

module.exports = { register };
