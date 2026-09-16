// Feature Flags (Masterplan Kap. 154): eine Funktion ist global, je Kunde, je Standort oder je
// Gerät ein- oder ausgeschaltet. Die spezifischste Ebene gewinnt; ohne jede Zeile ist ein Flag AUS.
//
// resolve() ist rein und testbar; isEnabled() lädt die Zeilen eines Flags mit einer Abfrage.
const FLAGS = {
  reboot_command:          { label: "Neustart-Befehl",       description: "REBOOT über die Agentenliste erlauben. Standard aus." },
  service_restart_command: { label: "Dienst-Neustart",       description: "RESTART_SERVICE über die Agentenliste erlauben." },
  auto_remediation:        { label: "Automatische Behebung", description: "Checks dürfen Tasks auslösen (Kap. 71). Noch ohne Wirkung." },
};

const SCOPES = ["global", "customer", "location", "device"];
const RANK = { global: 0, customer: 1, location: 2, device: 3 };

// rows: [{scope, scope_id, enabled}] eines Flags; ctx: {customerId, locationId, deviceId}
function resolve(rows, ctx) {
  let best = null;
  for (const r of rows || []) {
    const rank = RANK[r.scope];
    if (rank === undefined) continue;
    const matches =
      r.scope === "global" ||
      (r.scope === "customer" && Number(r.scope_id) === Number(ctx?.customerId)) ||
      (r.scope === "location" && ctx?.locationId != null && Number(r.scope_id) === Number(ctx.locationId)) ||
      (r.scope === "device" && ctx?.deviceId != null && Number(r.scope_id) === Number(ctx.deviceId));
    if (!matches) continue;
    if (best === null || rank > RANK[best.scope]) best = r;
  }
  return best ? best.enabled === true : false;
}

async function isEnabled(pool, flag, ctx) {
  if (!FLAGS[flag]) return false;
  const { rows } = await pool.query(`SELECT scope, scope_id, enabled FROM rmm_feature_flags WHERE flag = $1`, [flag]);
  return resolve(rows, ctx);
}

module.exports = { FLAGS, SCOPES, resolve, isEnabled };
