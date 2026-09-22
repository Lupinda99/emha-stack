// Feature Flags (Masterplan Kap. 154): eine Funktion ist global, je Kunde, je Standort oder je
// Gerät ein- oder ausgeschaltet. Die spezifischste Ebene gewinnt; ohne jede Zeile ist ein Flag AUS.
//
// resolve() ist rein und testbar; isEnabled() lädt die Zeilen eines Flags mit einer Abfrage.
//
// planned: true — das Flag ist angekündigt, hat aber noch keine Stelle im Code, die es abfragt.
// Die Verwaltung zeigt es ohne Schalter, PUT /api/rmm/flags lehnt es ab (sonst schaltet jemand
// etwas "ein", das nichts tut, und wundert sich). Sobald Kap. 71 es auswertet, planned entfernen.
//
// defaultEnabled: true — dieses Flag ist AN, solange keine Zeile etwas anderes sagt. Das ist die
// Ausnahme und gilt genau für den Notaus (agent_commands, Sicherheitsbericht 1.18/AP-2): ein
// Schalter, der etwas ABschaltet, darf nicht davon abhängen, dass jemand vorher eine Zeile
// angelegt hat. Verschwindet die Zeile aus Migration 017 — Datenbank neu aufgesetzt, Zeile von
// Hand gelöscht —, soll die Flotte weiterlaufen und nicht stillstehen. Ausgeschaltet wird der
// Notaus ausdrücklich, durch eine Zeile mit enabled = false.
const FLAGS = {
  reboot_command:          { label: "Neustart-Befehl",       description: "REBOOT über die Agentenliste erlauben. Standard aus." },
  service_restart_command: { label: "Dienst-Neustart",       description: "RESTART_SERVICE über die Agentenliste erlauben." },
  auto_remediation:        { label: "Automatische Behebung", description: "Checks dürfen Tasks auslösen (Kap. 71). Geplant, noch ohne Wirkung.", planned: true },
  // Notaus (Sicherheitsbericht 2026-09-22, 1.18 / AP-2). Wird NICHT beim Anlegen eines Befehls
  // ausgewertet, sondern im Auslieferpfad (agent-api.js: GET /commands, Heartbeat). Auf
  // scope='global' auf false gesetzt hält er die gesamte Flotte an, ohne dass ein einzelner Agent
  // angefasst werden muss; je Kunde/Standort/Gerät entsprechend enger.
  agent_commands:          { label: "Befehle ausliefern",    description: "Agenten dürfen Befehle abholen. AUS = Notaus: die Warteschlange bleibt stehen, die Agenten melden weiter. Standard an.", defaultEnabled: true },
};

const SCOPES = ["global", "customer", "location", "device"];
const RANK = { global: 0, customer: 1, location: 2, device: 3 };

// rows: [{scope, scope_id, enabled}] eines Flags; ctx: {customerId, locationId, deviceId}
// fallback: was gilt, wenn KEINE Zeile auf diesen Kontext passt (Standard false, siehe FLAGS oben).
function resolve(rows, ctx, fallback = false) {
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
  return best ? best.enabled === true : fallback === true;
}

async function isEnabled(pool, flag, ctx) {
  const def = FLAGS[flag];
  if (!def) return false;
  const { rows } = await pool.query(`SELECT scope, scope_id, enabled FROM rmm_feature_flags WHERE flag = $1`, [flag]);
  return resolve(rows, ctx, def.defaultEnabled === true);
}

module.exports = { FLAGS, SCOPES, resolve, isEnabled };
