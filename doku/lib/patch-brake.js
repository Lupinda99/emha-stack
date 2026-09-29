"use strict";
// Patch-Notbremse: EIN Serverweg (Navigations-Umbau, Abschluss-Fixrunde 3, Inventar 2 N1). Wer die
// Bremse zieht — global in Konfiguration › Windows Update (POST /api/rmm/patches/brake) oder je
// Kunde/Standort/Gerät in Kunde › RMM-Einstellungen (PUT /api/rmm/flags, flag patch_rollout) —,
// bricht damit auch die wartenden Installationen des Bereichs ab.
//
// Wartende Installationen (status queued) werden abgebrochen und die Updates auf dem Gerät wieder
// auf „ausstehend" gesetzt; der Versuch zählt nicht. Schon zugestellte oder laufende Installationen
// kann der Server nicht zurückholen — die laufen zu Ende (die Antwort sagt, wie viele das sind).
async function cancelQueuedInstalls(db, { customerId = null, locationId = null, deviceId = null, updateId = null } = {}) {
  const scopeSql = `($1::int IS NULL OR customer_id = $1)
          AND ($2::text IS NULL OR params->'updateIds' ? $2)
          AND ($3::int IS NULL OR agent_id IN (SELECT id FROM rmm_agents WHERE location_id = $3))
          AND ($4::int IS NULL OR agent_id IN (SELECT id FROM rmm_agents WHERE general_device_id = $4))`;
  const params = [customerId, updateId, locationId, deviceId];
  const { rows } = await db.query(
    `UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = 'Abgebrochen: Patch-Notbremse bzw. Rückzug'
      WHERE type = 'PATCH_INSTALL' AND status = 'queued' AND ${scopeSql}
      RETURNING id, agent_id, params`, params);
  for (const c of rows) {
    const ids = Array.isArray(c.params && c.params.updateIds) ? c.params.updateIds.map((x) => String(x).toLowerCase()) : [];
    if (!ids.length) continue;
    await db.query(
      `UPDATE rmm_device_patches SET status = 'detected', attempts = GREATEST(attempts - 1, 0)
        WHERE agent_id = $1 AND update_id = ANY($2::text[]) AND status = 'installing'`, [c.agent_id, ids]);
  }
  const running = (await db.query(
    `SELECT count(*)::int AS n FROM rmm_commands WHERE type = 'PATCH_INSTALL' AND status IN ('delivered', 'running') AND ${scopeSql}`,
    params)).rows[0].n;
  return { cancelled: rows.length, running };
}

// Dasselbe für Software-Updates (Drittanbieter, swupdate-engine.js): wartende WINGET_UPGRADE der
// Richtlinie (source 'patch') abbrechen, die Pakete stehen wieder aus, der Versuch zählt nicht.
// Von Hand eingereihte Aktualisierungen bleiben — die hält die Bremse beim Anlegen auf.
async function cancelQueuedSwUpdates(db, { customerId = null, locationId = null, deviceId = null } = {}) {
  const scopeSql = `($1::int IS NULL OR customer_id = $1)
          AND ($2::int IS NULL OR agent_id IN (SELECT id FROM rmm_agents WHERE location_id = $2))
          AND ($3::int IS NULL OR agent_id IN (SELECT id FROM rmm_agents WHERE general_device_id = $3))`;
  const params = [customerId, locationId, deviceId];
  const { rows } = await db.query(
    `UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = 'Abgebrochen: Patch-Notbremse'
      WHERE type = 'WINGET_UPGRADE' AND source = 'patch' AND status = 'queued' AND ${scopeSql}
      RETURNING id, agent_id, params`, params);
  for (const c of rows) {
    const pkg = c.params && c.params.packageId;
    if (!pkg) continue;
    await db.query(
      `UPDATE rmm_swupdate_state SET status = 'detected', attempts = GREATEST(attempts - 1, 0), last_result = 'abgebrochen (Patch-Notbremse)'
        WHERE agent_id = $1 AND lower(package_id) = lower($2) AND status = 'installing'`, [c.agent_id, String(pkg)]);
  }
  return { cancelled: rows.length };
}

// Ebene einer Flag-Zeile → Bereich für cancelQueuedInstalls.
function brakeScope(scope, scopeId) {
  const id = scopeId == null ? null : Number(scopeId);
  if (scope === "customer") return { customerId: id };
  if (scope === "location") return { locationId: id };
  if (scope === "device") return { deviceId: id };
  return {};
}

module.exports = { cancelQueuedInstalls, cancelQueuedSwUpdates, brakeScope };
