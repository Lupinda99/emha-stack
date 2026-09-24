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
//   rmm-operator     darf Agenten zuordnen und Inventar/Messwerte/Dienst-Neustart anstoßen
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
];
const GROUP_GRANTS = {
  "rmm-operator": ["rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.agent.link", ...OPERATOR_TOOLS],
  "rmm-admin": [
    "rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.command.reboot",
    "rmm.agent.link", "rmm.agent.revoke", "rmm.agent.quarantine", "rmm.enrollment.manage",
    "rmm.versions.edit", "rmm.flags.edit", "rmm.checks.edit", "rmm.alerts.ack",
    ...ADMIN_TOOLS,
  ],
};

const ALL = new Set([...Object.values(GROUP_GRANTS).flat(), "doku.write", "doku.secrets"]);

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
  return set;
}

module.exports = { permissionsFor, GROUP_GRANTS, ALL_PERMISSIONS: [...ALL].sort() };
