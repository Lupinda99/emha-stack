// Datenbankseite der Richtlinien: Ebenen laden, effektive Richtlinie eines Agenten/Geräts rechnen.
// Die Vererbungslogik selbst steht in policies.js (rein, getestet); hier nur das Laden.
const policies = require("./policies");

// Rolle eines Agenten: ausdrücklich gesetzt → aus dem Inventar abgeleitet → aus den Grunddaten.
function roleOf(agent) {
  if (!agent) return "windows-workstation";
  if (agent.role && policies.ROLES[agent.role]) return agent.role;
  if (agent.detected_role && policies.ROLES[agent.detected_role]) return agent.detected_role;
  return policies.deriveRole({ os: agent.os, deviceType: agent.device_type });
}

function layerLabel(r) {
  if (r.scope === "role") return `Richtlinie Geräterolle ${policies.ROLES[r.role] || r.role}`;
  if (r.scope === "customer") return `Richtlinie Kunde ${r.customer_name || r.customer_id}`;
  if (r.scope === "location") return `Richtlinie Standort ${r.location_name || r.location_id}`;
  if (r.scope === "device") return `Richtlinie Gerät ${r.device_name || r.general_device_id}`;
  return policies.SCOPE_LABELS.global;
}

// ctx: { role, customerId, locationId, deviceId } — fehlende Ebenen werden übersprungen. Der
// Standort des verknüpften Geräts geht vor: rmm_agents.location_id stammt aus dem
// Installationsprofil und wird beim Verknüpfen nicht nachgezogen (2026-09-28).
async function loadLayers(db, ctx) {
  const { rows } = await db.query(
    `SELECT p.*, c.name AS customer_name, l.name AS location_name, d.name AS device_name,
            COALESCE(p.customer_id, l.customer_id, d.customer_id) AS owner_customer_id
       FROM rmm_policies p
       LEFT JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
       LEFT JOIN general_devices d ON d.id = p.general_device_id
      WHERE p.scope = 'global'
         OR (p.scope = 'role' AND p.role = $1)
         OR (p.scope = 'customer' AND p.customer_id = $2)
         OR (p.scope = 'location' AND p.location_id = COALESCE((SELECT location_id FROM general_devices WHERE id = $4), $3))
         OR (p.scope = 'device' AND p.general_device_id = $4)`,
    [ctx.role || "", ctx.customerId || 0, ctx.locationId || 0, ctx.deviceId || 0]
  );
  // label ist die Herkunft, wie sie überall steht („gesetzt durch: …", „geerbt von: …"); die
  // Bezüge (role, customerId …) braucht die Oberfläche für den Link zur Richtlinie.
  return rows.map((r) => ({
    id: r.id,
    scope: r.scope,
    label: layerLabel(r),
    role: r.role || null,
    customerId: r.owner_customer_id || null,
    locationId: r.location_id || null,
    deviceId: r.general_device_id || null,
    settings: r.settings || {},
  }));
}

async function effectiveForAgent(db, agent) {
  const role = roleOf(agent);
  const layers = await loadLayers(db, {
    role, customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id,
  });
  return { role, layers, ...policies.effectivePolicy(layers) };
}

module.exports = { roleOf, loadLayers, effectiveForAgent, layerLabel };
