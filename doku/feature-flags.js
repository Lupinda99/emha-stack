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
// Ausnahme und gilt genau für die Notaus-Schalter (agent_commands, Sicherheitsbericht 1.18/AP-2,
// und seit P1-2 die Stufe automation_commands): ein
// Schalter, der etwas ABschaltet, darf nicht davon abhängen, dass jemand vorher eine Zeile
// angelegt hat. Verschwindet die Zeile aus Migration 017 — Datenbank neu aufgesetzt, Zeile von
// Hand gelöscht —, soll die Flotte weiterlaufen und nicht stillstehen. Ausgeschaltet wird der
// Notaus ausdrücklich, durch eine Zeile mit enabled = false.
const FLAGS = {
  reboot_command:          { label: "Neustart-Befehl",       description: "REBOOT über die Agentenliste erlauben. Standard aus." },
  service_restart_command: { label: "Dienste steuern",       description: "Dienste neu starten, starten, anhalten und ihren Starttyp ändern (Agentenliste und Werkzeuge am Gerät)." },
  auto_remediation:        { label: "Automatische Behebung", description: "Checks mit hinterlegter Behebung dürfen beim Öffnen eines Alerts selbst einen Befehl auslösen (Kap. 71). Standard aus." },
  // Alarm → Ticket (Paket alarm-ticket): ausgewertet in agent-extras.js (POST /api/agent/v1/help).
  help_request_ticket:     { label: "Hilfe-Anfrage als Ticket", description: "„Hilfe anfordern“ im Taskleistensymbol legt zusätzlich zum Alarm ein Ticket im Service Desk an (braucht die Ticket-Anbindung per Dienst-Schlüssel). Standard aus." },
  // Notaus (Sicherheitsbericht 2026-09-22, 1.18 / AP-2). Wird NICHT beim Anlegen eines Befehls
  // ausgewertet, sondern im Auslieferpfad (agent-api.js: GET /commands, Heartbeat). Auf
  // scope='global' auf false gesetzt hält er die gesamte Flotte an, ohne dass ein einzelner Agent
  // angefasst werden muss; je Kunde/Standort/Gerät entsprechend enger.
  agent_commands:          { label: "Befehle ausliefern",    description: "Agenten dürfen Befehle abholen. AUS = Notaus: die Warteschlange bleibt stehen, die Agenten melden weiter. Prozesse anzeigen und beenden gehen weiter durch, damit sich ein laufendes Skript stoppen lässt. Standard an; ein AUS auf einer beliebigen Ebene gewinnt.", defaultEnabled: true, killSwitch: true },
  // Notaus-Stufe „nur Skripte und Automatik" (Tiefen-Audit A8, P1-2): ausgewertet in
  // lib/command-guard.js — im Auslieferpfad und beim Anlegen von Automatik-Befehlen.
  automation_commands:     { label: "Skripte und Automatik ausliefern", description: "Skripte (Bibliothek, PowerShell, cmd) und alles, was Jobs, Checks, Automatik, Patchverwaltung, Onboarding und die Neustart-Steuerung anlegen. AUS = Notaus-Stufe „nur Skripte“: Werkzeuge am Gerät bleiben nutzbar, Zeitpläne legen keine neuen Befehle an. Standard an; ein AUS auf einer beliebigen Ebene gewinnt.", defaultEnabled: true, killSwitch: true },
  // Patch-Notbremse (Tiefen-Audit A8, P1-3, Szenario 4). Ausgewertet beim Einreihen jeder
  // Update-Installation (command-state.js: PATCH_INSTALL flag) — automatisch wie von Hand. Der
  // Knopf „Notbremse" in Windows Update schaltet dieses Flag und bricht zusätzlich die noch
  // wartenden Installationen ab (patch-routes.js). Wie der Notaus ein Veto: ein AUS gewinnt.
  patch_rollout:           { label: "Patch-Ausrollung",      description: "Windows-Updates und Software-Updates (WinGet) dürfen installiert werden. AUS = Patch-Notbremse: keine neuen Installationen und Aktualisierungen (auch nicht von Hand), Suchen laufen weiter. Standard an; ein AUS auf einer beliebigen Ebene gewinnt.", defaultEnabled: true, killSwitch: true,
                             offText: "Patch-Ausrollung ist angehalten (Notbremse)." },
};

const SCOPES = ["global", "customer", "location", "device"];
const RANK = { global: 0, customer: 1, location: 2, device: 3 };

// Eine Zeile passt auf diesen Kontext? Die Null-Prüfung ist der Kern (Befund A8, Review 1):
// Number(null) === Number(null) ist 0 === 0, also true. Eine Zeile ('customer', NULL, true) —
// vom Schema nicht verboten, scope_id ist nullable und der eindeutige Index gilt nur WHERE
// scope_id IS NOT NULL — passte damit auf JEDEN Kontext ohne Kunden und schlug wegen ihres
// höheren Rangs die globale Zeile. Beim Notaus hätte eine versehentlich mit NULL angelegte
// Kundenzeile den globalen Schalter überstimmt. Deshalb: eine Ebenen-Zeile ohne scope_id passt
// auf nichts, und ein Kontext ohne Kunde/Standort/Gerät passt auf keine Ebenen-Zeile.
function matchesScope(r, ctx) {
  if (r.scope === "global") return true;
  if (r.scope_id == null) return false;
  if (r.scope === "customer") return ctx?.customerId != null && Number(r.scope_id) === Number(ctx.customerId);
  if (r.scope === "location") return ctx?.locationId != null && Number(r.scope_id) === Number(ctx.locationId);
  if (r.scope === "device") return ctx?.deviceId != null && Number(r.scope_id) === Number(ctx.deviceId);
  return false;
}

// rows: [{scope, scope_id, enabled}] eines Flags; ctx: {customerId, locationId, deviceId}
// opts.fallback: was gilt, wenn KEINE Zeile auf diesen Kontext passt (Standard false).
// opts.veto:     Sonderregel für Notaus-Flags (FLAGS[...].killSwitch) — siehe unten.
function resolve(rows, ctx, { fallback = false, veto = false } = {}) {
  let best = null;
  for (const r of rows || []) {
    const rank = RANK[r.scope];
    if (rank === undefined) continue;
    if (!matchesScope(r, ctx)) continue;
    // Befund A5 (Review 1): „die spezifischste Ebene gewinnt" ist für eine FREISCHALTUNG richtig
    // und für eine NOT-ABSCHALTUNG falsch. Stand irgendwo noch ein ('customer', 42, true) — etwa
    // weil jemand einen früheren Notaus kundenweise aufgehoben hat —, lieferte ein globales
    // enabled=false für Kunde 42 weiterhin Befehle aus. Ein Notaus ist ein Veto, kein Vorrang:
    // ein AUS auf irgendeiner passenden Ebene gewinnt gegen jedes AN. Anschalten geht dann nur
    // noch, indem man die abschaltende Zeile entfernt oder umlegt — genau das ist gewollt, denn
    // ein Notaus soll nicht versehentlich von einer alten Ausnahme unterlaufen werden.
    if (veto && r.enabled === false) return false;
    if (best === null || rank > RANK[best.scope]) best = r;
  }
  return best ? best.enabled === true : fallback === true;
}

async function isEnabled(pool, flag, ctx) {
  const def = FLAGS[flag];
  if (!def) return false;
  const { rows } = await pool.query(`SELECT scope, scope_id, enabled FROM rmm_feature_flags WHERE flag = $1`, [flag]);
  return resolve(rows, ctx, { fallback: def.defaultEnabled === true, veto: def.killSwitch === true });
}

// Warum ein Befehl nicht geht, wenn sein Funktionsschalter aus ist — als Satz für Menüs und Hinweise,
// nie der interne Schlüssel (Live-Check Welle 1, B10: „Funktion reboot_command ist … nicht freigeschaltet").
function offSentence(flag) {
  const def = FLAGS[flag];
  if (def && def.offText) return def.offText;
  const what = def ? `„${def.label}“` : "Diese Funktion";
  return `${what} ist für dieses Gerät nicht freigeschaltet (RMM › RMM-Einstellungen › Erweitert › Funktionsschalter und Notaus).`;
}

module.exports = { FLAGS, SCOPES, resolve, isEnabled, offSentence };
