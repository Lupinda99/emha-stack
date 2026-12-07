// Rechte-Matrix (Masterplan Kap. 28, 78, 123, 124).
//
// Gruppen kommen aus Authentik (Header X-Authentik-Groups, von Caddy nach forward_auth gesetzt,
// vom Client nicht setzbar — strip_client_identity). Die Auswertung passiert ausschließlich hier
// und serverseitig; das Frontend blendet damit nur Knöpfe aus, entscheiden tut der Server.
//
// "admins" ist Superuser und bekommt alles — Standing Rule: jede Policy hat einen Superuser-Bypass,
// damit für den Admin nie ein manueller Gruppenschritt nötig wird.
//
// Bestehende Gruppen behalten ihre Bedeutung:
//   doku-readonly    nimmt jedes Schreibrecht weg, auch die rmm.*-Aktionen
//   doku-no-secrets  nimmt das Recht, Passwörter zu sehen
// Neu für RMM (D2, 2026-09-16):
//   rmm-operator     darf Agenten zuordnen, Inventar/Messwerte/Dienst-Neustart anstoßen und Alarme quittieren
//                    (auch „Ticket anlegen“ am Alarm; Entscheidung 2026-09-30, wie die Rollenvorlage Techniker)
//   rmm-admin        zusätzlich Neustart, Sperren, Quarantäne, Versionsmatrix, Feature Flags,
//                    Checks und Alerts
// Agent-Ausbau (2026-09-23, Kap. 78 "Remote-Funktionen fein berechtigen"): jedes Werkzeug hat sein
// eigenes Recht. Der Operator darf ANSEHEN (Dienste, Prozesse, Ereignisse, Dateien, Registry,
// Updates) und Dienste steuern; alles, was Code ausführt, Daten verändert oder löscht, bleibt beim
// Admin. Ob ein Werkzeug auf einem Gerät überhaupt geht, entscheidet zusätzlich dessen Richtlinie
// (policies.js) — Nutzerrecht und Geräterichtlinie sind zwei unabhängige Ebenen (Kap. 109).
const OPERATOR_TOOLS = [
  "rmm.service.read", "rmm.service.control", "rmm.process.read", "rmm.eventlog.read",
  "rmm.files.read", "rmm.registry.read", "rmm.patch.scan", "rmm.software.read", "rmm.power.wake", "rmm.user.message",
];
const ADMIN_TOOLS = [
  ...OPERATOR_TOOLS,
  "rmm.process.kill", "rmm.files.write", "rmm.files.delete", "rmm.registry.write",
  "rmm.terminal.powershell", "rmm.terminal.cmd", "rmm.script.run", "rmm.scripts.edit",
  "rmm.policies.edit", "rmm.patch.approve", "rmm.patch.install", "rmm.jobs.edit",
  "rmm.software.install", "rmm.remote.desktop", "rmm.agent.update", "rmm.automation.edit",
  "rmm.software.catalog", "rmm.network.scan", "rmm.notifications.edit", "rmm.secrets.backup",
  // Vorfall-Modus (Tiefen-Audit A8, P1-1): Gerät isolieren, Beweise sichern, Vorfall führen.
  "rmm.incident",
];
const GROUP_GRANTS = {
  "rmm-operator": ["rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.agent.link", "rmm.alerts.ack", ...OPERATOR_TOOLS],
  "rmm-admin": [
    "rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.command.reboot",
    "rmm.agent.link", "rmm.agent.revoke", "rmm.agent.quarantine", "rmm.enrollment.manage",
    // Agent 2.7: Deinstallation per Befehl — eigenes Recht, nicht an "Sperren" gekoppelt.
    "rmm.agent.uninstall",
    "rmm.versions.edit", "rmm.flags.edit", "rmm.checks.edit", "rmm.alerts.ack",
    ...ADMIN_TOOLS,
  ],
};

// Seit den Rollen (2026-09-25) gibt es drei feinere doku-Rechte. Im Gruppenmodell hängen sie am
// Schreibrecht (bzw. Passwörter ändern zusätzlich am Passwort-Sehen) — also wie bisher.
// doku.m365 (M365-Import, 2026-09-26): Abgleich starten und Vorschläge übernehmen/ignorieren —
// ebenfalls am Schreibrecht. Bewusst NICHT in BASE_KEYS unten: die gespeicherte Standard-Rolle
// stammt aus der Zeit vor diesem Recht und würde es sonst allen ohne Rolle still wegnehmen.
const WRITE_DERIVED = ["doku.delete", "doku.export", "doku.m365"];
// rmm.mass.unlimited (Tiefen-Audit A8, P1-2): Massen-Neustarts über 100 Ziele, auf Servern/DCs und
// über die Neustart-Bremse hinaus. Bewusst in keiner rmm-*-Gruppe: nur Admins oder eine Rolle.
// rmm.notaus.loesen (Review M2): einen Notaus wieder aufheben — auslösen darf jeder mit
// rmm.flags.edit, lösen standardmäßig nur ein Admin.
// rmm.localusers.manage (Agent 2.9, Abgleich Nr. 32): lokale Konten auf Geräten anlegen/sperren/Kennwort
// setzen — Vorgabe nur Admins, deshalb ebenfalls in keiner rmm-*-Gruppe.
const ROLE_ONLY = ["rmm.mass.unlimited", "rmm.notaus.loesen", "rmm.localusers.manage"];
const ALL = new Set([...Object.values(GROUP_GRANTS).flat(), "doku.write", "doku.secrets", "doku.secrets-edit", ...WRITE_DERIVED, ...ROLE_ONLY]);

// Alles außer reinem Ansehen zählt als Schreibrecht und fällt mit doku-readonly weg.
const READ_ONLY_SAFE = new Set(["rmm.view", "doku.secrets"]);

function permissionsFor(groups) {
  const list = Array.isArray(groups) ? groups : [];
  if (list.includes("admins")) return new Set(ALL);

  const set = new Set(["rmm.view"]);
  for (const g of list) for (const p of GROUP_GRANTS[g] || []) set.add(p);
  if (!list.includes("doku-readonly")) set.add("doku.write");
  else for (const p of [...set]) if (!READ_ONLY_SAFE.has(p)) set.delete(p);
  if (!list.includes("doku-no-secrets")) set.add("doku.secrets");
  // Passwörter ändern durfte bisher jeder mit Schreibrecht, auch in doku-no-secrets (leer =
  // unverändert) — das bleibt so (Review 2026-09-25).
  if (set.has("doku.write")) for (const p of [...WRITE_DERIVED, "doku.secrets-edit"]) set.add(p);
  return set;
}

// Rechte aus Rollen (Einstellungen → „Rollen“): nur die doku-/RMM-Schlüssel zählen. Ohne
// Schreibrecht fallen alle ändernden Rechte weg — wie bei doku-readonly —, damit eine Rolle nicht
// „nur lesen“ und zugleich „Dateien löschen“ sein kann.
function permissionsFromRoles(keys) {
  // lib/stack-perms.js liefert die Rollenrechte als Set, ältere Aufrufer als Array: beides annehmen.
  // (Bis 2026-09-30 warf ein Set hier „filter is not a function“ → doku antwortete 500 für jeden
  // Nutzer mit zugewiesener Rolle.)
  const set = new Set([...(keys || [])].filter((k) => ALL.has(k)));
  if (!set.has("doku.write")) for (const p of [...set]) if (!READ_ONLY_SAFE.has(p)) set.delete(p);
  return set;
}

// Standard-Rolle (Einstellungen, „alle ohne Rolle“): nimmt doku-Grundrechte weg, die dort aus sind.
// RMM-Rechte aus den rmm-*-Gruppen bleiben — die Standard-Rolle kennt nur „RMM ansehen“.
const BASE_KEYS = ["doku.write", "doku.secrets", "doku.secrets-edit", "doku.delete", "doku.export", "rmm.view"];
function restrictByStandardRole(set, standardKeys) {
  const allowed = new Set(standardKeys || []);
  const out = new Set(set);
  for (const k of BASE_KEYS) if (!allowed.has(k)) out.delete(k);
  if (!out.has("doku.write")) for (const p of [...out]) if (!READ_ONLY_SAFE.has(p)) out.delete(p);
  return out;
}

// Wirksame doku-Rechte einer Anfrage — aus server.js getPermissions() hierher gezogen (Paket H1
// „Härtung klein“ 2026-10-02), damit die Prüfstellen (z. B. rmm.view) ohne den ganzen Server testbar
// sind. `groups`: Authentik-Gruppen; `rolePerms`: Antwort von lib/stack-perms.js permissionsFor()
// (source rollen | standard | gesperrt) oder nichts (Agent-API, interne Pfade).
//   - mit Rolle(n): nur deren doku-/RMM-Schlüssel,
//   - ohne Rolle: Gruppenlogik, die Standard-Rolle der Einstellungen nimmt doku-Grundrechte weg
//     (nur mit echter Antwort, nicht im Rückfall ohne Geheimnis — dann bleibt es bei den Gruppen),
//   - gesperrt (settings nicht erreichbar, keine zuletzt bekannte Rolle): nur lesen, ohne Passwörter,
//     ohne RMM.
// Seit H1 ist „RMM ansehen“ kein Standardrecht mehr: eine neue Standard-Rolle hat es nicht. Wer es
// über eine rmm-*-Gruppe ausdrücklich hat, behält es trotzdem — sonst hätte ein rmm-operator ohne
// Rolle Befehlsrechte, aber keine Sicht.
function resolvePermissions(groups, rolePerms) {
  const list = Array.isArray(groups) ? groups : [];
  const admin = list.includes("admins");
  let set = rolePerms && rolePerms.source === "rollen" && !admin
    ? permissionsFromRoles(rolePerms.permissions)
    : permissionsFor(list);
  if (rolePerms && rolePerms.source === "standard" && !rolePerms.reason && !admin) {
    set = restrictByStandardRole(set, rolePerms.permissions);
    if (list.some((g) => (GROUP_GRANTS[g] || []).includes("rmm.view"))) set.add("rmm.view");
  }
  if (rolePerms && rolePerms.source === "gesperrt" && !admin) set = restrictByStandardRole(set, []);
  return set;
}

module.exports = { permissionsFor, permissionsFromRoles, restrictByStandardRole, resolvePermissions, GROUP_GRANTS, ALL_PERMISSIONS: [...ALL].sort() };
