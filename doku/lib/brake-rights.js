"use strict";
// Rechte der Notaus-Schalter (Navigations-Umbau, Fixrunde 4): Veto-Prinzip. Ziehen darf, wer den
// Schalter bedienen darf; LÖSEN (einschalten bzw. eine AUS-Zeile entfernen) nur mit
// „Notaus lösen" (rmm.notaus.loesen) — überall, auch in Windows Update.
// Die Patch-Notbremse (patch_rollout) ziehen zusätzlich alle, die Updates freigeben dürfen
// (rmm.patch.approve), wie bisher in Windows Update.
// Rein und getestet; die Routen melden bei `missing` 403 über ihr requirePermission.
function killSwitchRightsNeeded({ flag, killSwitch, release }) {
  const pull = flag === "patch_rollout" ? ["rmm.flags.edit", "rmm.patch.approve"] : ["rmm.flags.edit"];
  if (!killSwitch) return { anyOf: pull };
  return release ? { anyOf: pull, also: "rmm.notaus.loesen" } : { anyOf: pull };
}

// Welches Recht fehlt? null = alles da.
function missingRight(need, has) {
  if (!need.anyOf.some((r) => has(r))) return need.anyOf[0];
  if (need.also && !has(need.also)) return need.also;
  return null;
}

module.exports = { killSwitchRightsNeeded, missingRight };
