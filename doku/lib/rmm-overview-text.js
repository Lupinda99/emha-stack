"use strict";
// Texte, Zuordnungen und Zeilenbau der Übersichts-APIs (Patching, Software, Aktivitäten) — rein
// und datenbankfrei, deshalb ohne Datenbank testbar. Alles, was ein Mensch liest, entsteht hier auf
// Deutsch und in ganzen Sätzen: keine Befehlstypen, Statuscodes oder Tabellennamen in der
// Oberfläche (Vorbild: der Reiter „Verlauf" der Geräteakte).
const commandState = require("../rmm/command-state");
const { explainWuError } = require("./wu-errors");
const { relabelColumns, columnLabel, fieldLabel } = require("./column-labels");

const TZ = "Europe/Berlin";
// Installierte Updates zählen im Reiter Patching nur für diesen Zeitraum (Größe des Bestands: alle
// je installierten Updates aller Geräte blieben sonst für immer in jeder Abfrage).
const INSTALLED_WINDOW_DAYS = 90;

function clean(value, max = 300) {
  // eslint-disable-next-line no-control-regex
  const s = String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…` : s;
}

function dateDe(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("de-DE", { timeZone: TZ });
}

function iso(value) {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// --- Geräteverweis -------------------------------------------------------------------------------

// Schlüssel wie in der Route #/kunden/:id/geraete/:dev: Doku-Gerät = Zahl, Agent ohne Doku-Gerät =
// agent-<id> (so heißt er in der Oberfläche heute; a<id> nimmt die Parameterprüfung ebenfalls an).
function deviceKey({ generalDeviceId, agentId }) {
  if (generalDeviceId) return String(generalDeviceId);
  if (agentId) return `agent-${agentId}`;
  return null;
}

function deviceHref(customerId, key) {
  if (!customerId) return null;
  return key ? `#/kunden/${customerId}/geraete/${key}` : `#/kunden/${customerId}`;
}

// --- Windows-Updates ------------------------------------------------------------------------------

// Kategorien der Windows Update API kommen in der Sprache des Systems; angezeigt wird Deutsch.
const CATEGORY_LABELS = {
  "security updates": "Sicherheitsupdates", "sicherheitsupdates": "Sicherheitsupdates",
  "critical updates": "Kritische Updates", "kritische updates": "Kritische Updates",
  "definition updates": "Definitionsupdates", "definitionsupdates": "Definitionsupdates",
  "update rollups": "Update-Rollups", "updaterollups": "Update-Rollups", "update-rollups": "Update-Rollups",
  "updates": "Updates",
  "drivers": "Treiber", "treiber": "Treiber",
  "feature packs": "Funktionspakete", "funktionspakete": "Funktionspakete",
  "upgrades": "Funktionsupdates", "funktionsupdates": "Funktionsupdates",
  "service packs": "Service Packs",
  "tools": "Tools",
};

function categoryLabel(raw) {
  return CATEGORY_LABELS[String(raw || "").trim().toLowerCase()] || "";
}

// Eine Zeile hat mehrere Kategorien (Klasse + Produkt): angezeigt wird die Klasse, sonst die erste.
function primaryCategory(categories) {
  const list = (Array.isArray(categories) ? categories : []).map((c) => String(c || "").trim()).filter(Boolean);
  for (const c of list) { const l = categoryLabel(c); if (l) return l; }
  return list[0] || "";
}

// Alle Rohnamen (klein), die zu einer angezeigten Kategorie gehören — für den Filter.
function categoryAliases(label) {
  const want = String(label || "").trim().toLowerCase();
  if (!want) return [];
  const out = new Set([want]);
  for (const [raw, shown] of Object.entries(CATEGORY_LABELS)) if (shown.toLowerCase() === want) out.add(raw);
  return [...out];
}

const SEVERITY_LABELS = { Critical: "kritisch", Important: "wichtig", Moderate: "mittel", Low: "gering" };
function severityLabel(sev) { return SEVERITY_LABELS[sev] || ""; }

function kbLabel(kb) {
  const s = String(kb || "").trim();
  if (!s) return "";
  return /^\d+$/.test(s) ? `KB${s}` : s;
}

// Freigabe-Spalte. decision/source kommen aus patches.decide (source: customer | global | rule | none).
const APPROVAL_LABELS = { approved: "Genehmigt", declined: "Abgelehnt", deferred: "Zurückgestellt", pending: "Wartet auf Genehmigung" };
function approvalLabel(decision, source) {
  if (decision === "approved" && source === "rule") return "Automatisch";
  return APPROVAL_LABELS[decision] || APPROVAL_LABELS.pending;
}

// Derselbe Zustand wie im SQL von rmm-overview-data.js (CASE … AS status) — hier als reine
// Funktion, damit ein Test beide gegeneinander hält.
//   installed  installiert (auch mit ausstehendem Neustart)
//   rejected   Freigabe abgelehnt und nicht installiert
//   failed     Installation fehlgeschlagen
//   pending    erkannt oder in Installation
function patchStatus(rawStatus, decision) {
  if (rawStatus === "installed" || rawStatus === "reboot_required") return "installed";
  if (decision === "declined") return "rejected";
  if (rawStatus === "failed") return "failed";
  return "pending";
}

// Was zur Zeile in der Spalte „Hinweis" steht. d = Ergebnis von patches.decide, values = wirksame
// Richtlinie (patchMode …), p = die Zeile aus der Abfrage.
function patchDetail(p, d, values) {
  const status = p.status;
  if (status === "installed") return p.raw_status === "reboot_required" ? "Neustart ausstehend" : "";
  if (status === "rejected") {
    const who = clean(p.ap_decided_by, 80);
    const scope = p.ap_scope === "customer" ? "für diesen Kunden" : "für alle Kunden";
    return `abgelehnt ${scope}${who ? ` von ${who}` : ""}`;
  }
  if (status === "failed") {
    const tries = Number(p.attempts) > 0 ? `Versuch ${p.attempts}` : "";
    const err = clean(p.last_result, 240);
    const plain = explainWuError(err);
    const parts = [plain || err || "Installation fehlgeschlagen", tries].filter(Boolean);
    return parts.join(" — ");
  }
  if (p.raw_status === "installing") return "wird gerade installiert";
  const mode = values && values.patchMode;
  if (d.decision === "approved") {
    if (mode === "off" || mode === "scan") return "freigegeben — die Richtlinie installiert nicht automatisch";
    return "freigegeben — Installation im Wartungsfenster";
  }
  if (d.decision === "deferred") {
    const until = p.ap_defer_until ? dateDe(p.ap_defer_until) : "";
    return until ? `zurückgestellt bis ${until}` : "zurückgestellt";
  }
  if (mode === "off") return "wartet auf Freigabe — Windows Update ist für dieses Gerät nicht verwaltet";
  return "wartet auf Freigabe";
}

// --- Software --------------------------------------------------------------------------------------

// Installationsdatum aus der Registry: JJJJMMTT oder leer.
function installDateIso(text) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(text || "").trim());
  if (!m) return null;
  const mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || Number(m[1]) < 1990) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// Versionsvergleich über alle Abschnitte (Chrome hat vier), Buchstaben als Text.
function compareVersions(a, b) {
  const pa = String(a || "").split(/[.\-+_ ]/);
  const pb = String(b || "").split(/[.\-+_ ]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] === undefined ? "" : pa[i];
    const y = pb[i] === undefined ? "" : pb[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { const d = Number(x) - Number(y); if (d) return d < 0 ? -1 : 1; continue; }
    if (x === "") return -1;
    if (y === "") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function maxVersion(list) {
  let best = null;
  for (const v of list) if (v && (best === null || compareVersions(v, best) > 0)) best = v;
  return best;
}

// --- Aktivitäten ------------------------------------------------------------------------------------

const LEVEL = { ok: "ok", warn: "warn", crit: "crit", info: "info" };

// Befehlstypen → Hauptwort (für „… fehlgeschlagen" u. ä.), Erfolgssatz und Zusatz aus den Parametern.
// Was hier fehlt, fällt auf die Bezeichnung im Befehlskatalog zurück (command-state.js).
const COMMAND_TEXT = {
  RUN_INVENTORY: { noun: "Inventur", done: "Inventar aktualisiert" },
  RUN_METRICS: { noun: "Messwerterfassung", done: "Messwerte erfasst" },
  RESTART_SERVICE: { noun: "Dienst-Neustart", done: "Dienst neu gestartet", subject: (r) => r.params && r.params.service },
  SERVICE_START: { noun: "Dienststart", done: "Dienst gestartet", subject: (r) => r.params && r.params.service },
  SERVICE_STOP: { noun: "Dienst-Stopp", done: "Dienst angehalten", subject: (r) => r.params && r.params.service },
  SERVICE_SET_STARTUP: { noun: "Starttyp-Änderung", done: "Starttyp geändert", subject: (r) => r.params && r.params.service },
  PROCESS_KILL: { noun: "Prozess beenden", done: "Prozess beendet" },
  REBOOT: { noun: "Neustart", done: "Neustart ausgeführt" },
  SHUTDOWN: { noun: "Herunterfahren", done: "Gerät heruntergefahren" },
  REBOOT_PROMPT: { noun: "Neustart mit Rückfrage", done: "Neustart mit Rückfrage beantwortet" },
  RUN_SCRIPT: { noun: "Skript", done: "Skript ausgeführt", subject: (r) => r.script_name },
  RUN_POWERSHELL: { noun: "PowerShell-Befehl", done: "PowerShell-Befehl ausgeführt" },
  RUN_CMD: { noun: "CMD-Befehl", done: "CMD-Befehl ausgeführt" },
  PATCH_SCAN: { noun: "Update-Suche", done: "Windows-Update-Suche abgeschlossen" },
  PATCH_INSTALL: { noun: "Windows-Update-Installation", done: "Windows-Updates installiert" },
  WINGET_INSTALL: { noun: "Software-Installation", done: "Software installiert", subject: (r) => r.params && r.params.packageId },
  WINGET_UPGRADE: {
    noun: "Software-Update", done: "Software aktualisiert",
    subject: (r) => (r.params && r.params.packageId === "--all" ? "alle Programme" : r.params && r.params.packageId),
  },
  WINGET_UNINSTALL: { noun: "Software-Entfernung", done: "Software entfernt", subject: (r) => r.params && r.params.packageId },
  REMOTE_INSTALL: { noun: "Einrichtung der Fernsteuerung", done: "Fernsteuerung eingerichtet" },
  REMOTE_UNINSTALL: { noun: "Entfernen der Fernsteuerung", done: "Fernsteuerung entfernt" },
  REMOTE_RESET: { noun: "Trennen der Fernsteuerung", done: "Fernsteuerungs-Sitzungen getrennt" },
  USER_MESSAGE: { noun: "Nachricht an den Benutzer", done: "Nachricht an den Benutzer angezeigt" },
  WAKE_ON_LAN: { noun: "Aufwecken", done: "Gerät aufgeweckt" },
  NETWORK_SCAN: { noun: "Netzwerksuche", done: "Netzwerk abgesucht" },
  BITLOCKER_BACKUP: { noun: "BitLocker-Sicherung", done: "BitLocker-Schlüssel gesichert" },
  LAPS_ROTATE: { noun: "Passwortwechsel", done: "Admin-Passwort erneuert" },
  UNINSTALL_AGENT: { noun: "Agent-Deinstallation", done: "Agent deinstalliert" },
  FILE_MKDIR: { noun: "Ordner anlegen", done: "Ordner angelegt" },
  FILE_RENAME: { noun: "Umbenennen", done: "Datei oder Ordner umbenannt" },
  FILE_COPY: { noun: "Kopieren", done: "Datei oder Ordner kopiert" },
  FILE_MOVE: { noun: "Verschieben", done: "Datei oder Ordner verschoben" },
  FILE_DELETE: { noun: "Löschen", done: "Datei oder Ordner gelöscht" },
  FILE_PULL: { noun: "Dateidownload", done: "Datei vom Gerät geladen" },
  FILE_PUSH: { noun: "Dateiupload", done: "Datei auf das Gerät geladen" },
  REG_SET_VALUE: { noun: "Registry-Änderung", done: "Registry-Wert gesetzt" },
  REG_DELETE_VALUE: { noun: "Registry-Änderung", done: "Registry-Wert gelöscht" },
  REG_CREATE_KEY: { noun: "Registry-Änderung", done: "Registry-Schlüssel angelegt" },
  REG_DELETE_KEY: { noun: "Registry-Änderung", done: "Registry-Schlüssel gelöscht" },
};

// Befehle, die zum Reiter „Updates" gehören; alles andere ist „Befehle und Skripte".
const UPDATE_COMMAND_TYPES = ["PATCH_SCAN", "PATCH_INSTALL", "WINGET_UPGRADE"];

function commandTextFor(type) {
  const known = COMMAND_TEXT[type];
  if (known) return known;
  const def = commandState.commandDef(type);
  const label = def && def.label ? def.label : "Befehl";
  return { noun: label, done: `${label} ausgeführt` };
}

// Welche Befehlstypen zeigt der Verlauf? Reine Abfragen (audit „read": Prozessliste, Ordner
// anzeigen …) sind keine Aktivität, die jemand nachlesen will. Ausnahme auf Geräteebene:
// Inventur und Update-Suche gehören dort zur Geschichte des Geräts. Über alle Geräte würden sie
// jeden Tag jede Maschine einmal zeigen und alles andere verdrängen.
const DEVICE_ONLY_TYPES = ["RUN_INVENTORY", "PATCH_SCAN"];
function activityCommandTypes({ device = false } = {}) {
  const out = [];
  for (const [type, def] of Object.entries(commandState.COMMAND_TYPES)) {
    if (type === "CANCEL_COMMAND" || type === "TERMINAL_OPEN") continue;
    if (DEVICE_ONLY_TYPES.includes(type)) { if (device) out.push(type); continue; }
    if (def.audit === "read") continue;
    out.push(type);
  }
  return out;
}

const SOURCE_TEXT = {
  automation: "Automatik", patch: "Patchverwaltung", onboarding: "Einrichtung", incident: "Vorfall-Modus",
  offboarding: "Ausscheiden", reboot: "Neustart-Steuerung", revoke: "Rechte entzogen",
};

const STATUS_WORD = {
  success: "Erfolg", warning: "mit Warnung beendet", failed: "fehlgeschlagen", expired: "nicht rechtzeitig ausgeführt",
  cancelled: "abgebrochen",
};

function shortList(items, max = 3) {
  const list = items.filter(Boolean);
  if (list.length <= max) return list.join(", ");
  return `${list.slice(0, max).join(", ")} und ${list.length - max} weitere`;
}

// Eine Zeile aus rmm_commands (fertig) → Aktivität. r: c.* plus script_name, job_name, kbs (Liste, nur
// PATCH_INSTALL). Rückgabe ohne Gerät/Kunde — die setzt der Aufrufer.
function commandActivity(r) {
  const t = commandTextFor(r.type);
  const subject = clean(t.subject ? t.subject(r) : "", 120);
  const withSubject = (s) => (subject ? `${s}: ${subject}` : s);
  let level = LEVEL.info;
  let title;
  if (r.status === "success") { level = LEVEL.ok; title = withSubject(t.done); }
  else if (r.status === "warning") { level = LEVEL.warn; title = withSubject(`${t.done} (mit Warnung)`); }
  else if (r.status === "failed") { level = LEVEL.crit; title = withSubject(`${t.noun} fehlgeschlagen`); }
  else if (r.status === "expired") { level = LEVEL.warn; title = withSubject(`${t.noun} nicht ausgeführt (abgelaufen)`); }
  else if (r.status === "cancelled") { title = withSubject(`${t.noun} abgebrochen`); }
  else { title = withSubject(`${t.noun} läuft`); }

  const parts = [];
  if (r.type === "PATCH_INSTALL") {
    const n = Array.isArray(r.params && r.params.updateIds) ? r.params.updateIds.length : 0;
    if (n) parts.push(`${n} ${n === 1 ? "Update" : "Updates"}${r.kbs && r.kbs.length ? `: ${shortList(r.kbs)}` : ""}`);
    if (r.params && r.params.reboot === "window" && r.status === "success") parts.push("mit Neustart");
  }
  if (STATUS_WORD[r.status]) parts.push(STATUS_WORD[r.status]);
  if (r.exit_code != null && Number(r.exit_code) !== 0 && r.status !== "success") parts.push(`Exit-Code ${r.exit_code}`);
  if (r.source === "job") parts.push(r.job_name ? `Job „${clean(r.job_name, 80)}“` : "Job");
  // Automatik-Regel oder Check-Behebung (Paket P5): Herkunft mit Namen, wie created_by sie trägt.
  else if (r.source === "automation" && /^Automatik: ./.test(String(r.created_by || ""))) parts.push(clean(r.created_by, 120));
  else if (SOURCE_TEXT[r.source]) parts.push(SOURCE_TEXT[r.source]);

  const kind = UPDATE_COMMAND_TYPES.includes(r.type) ? "updates" : "commands";
  return { kind, level, title, detail: parts.join(" · "), actor: clean(r.created_by, 80) };
}

const SWUPDATE_OUTCOME = {
  success: { level: LEVEL.ok, title: (n) => `Software aktualisiert: ${n}` },
  reboot: { level: LEVEL.ok, title: (n) => `Software aktualisiert (Neustart nötig): ${n}` },
  not_applicable: { level: LEVEL.info, title: (n) => `Software-Update nicht anwendbar: ${n}` },
  failed: { level: LEVEL.crit, title: (n) => `Software-Update fehlgeschlagen: ${n}` },
  cancelled: { level: LEVEL.info, title: (n) => `Software-Update abgebrochen: ${n}` },
};

function swupdateActivity(r) {
  const o = SWUPDATE_OUTCOME[r.outcome] || SWUPDATE_OUTCOME.failed;
  const name = clean(r.name || r.package_id, 120);
  const parts = [];
  if (r.from_version || r.to_version) parts.push([clean(r.from_version, 40), clean(r.to_version, 40)].filter(Boolean).join(" → "));
  if (r.reason) parts.push(clean(r.reason, 200));
  return { kind: "updates", level: o.level, title: o.title(name), detail: parts.filter(Boolean).join(" · "), actor: clean(r.created_by, 80) };
}

const SEVERITY_WORD = { critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Info" };
const SEVERITY_LEVEL = { critical: LEVEL.crit, error: LEVEL.crit, warning: LEVEL.warn, info: LEVEL.info };

// ev: open | ack | resolved.
function alertActivity(r, ev) {
  const title = clean(r.title, 160);
  const word = SEVERITY_WORD[r.severity] || "";
  if (ev === "open") {
    const detail = [word, clean(r.detail, 200)].filter(Boolean).join(" · ");
    return { kind: "alerts", level: SEVERITY_LEVEL[r.severity] || LEVEL.warn, title: `Alarm geöffnet: ${title}`, detail, actor: "" };
  }
  if (ev === "ack") {
    return { kind: "alerts", level: LEVEL.info, title: `Alarm bestätigt: ${title}`, detail: word, actor: clean(r.acknowledged_by, 80) };
  }
  const by = String(r.resolved_by || "");
  return {
    kind: "alerts", level: LEVEL.ok, title: `Alarm behoben: ${title}`, detail: by === "auto" || !by ? "hat sich von selbst erledigt" : "",
    actor: by === "auto" ? "" : clean(by, 80),
  };
}

const REMOTE_MODE = { desktop: "Bildschirm", terminal: "Konsole", files: "Dateien" };
const REMOTE_CONSENT = {
  unattended: "ohne Rückfrage", "user-consent": "mit Zustimmung des Benutzers",
  "user-consent-if-logged-in": "mit Zustimmung, wenn jemand angemeldet war",
};

function minutesText(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return "unter 1 Min.";
  if (min < 120) return `${min} Min.`;
  return `${Math.round(min / 60)} Std.`;
}

function remoteActivity(r, now = new Date()) {
  const opened = new Date(r.opened_at).getTime();
  const detail = [REMOTE_MODE[r.mode] || "Fernsteuerung", REMOTE_CONSENT[r.consent] || ""].filter(Boolean).join(" · ");
  if (r.closed_at) {
    const dur = new Date(r.closed_at).getTime() - opened;
    return { kind: "remote", level: LEVEL.info, title: `Fernsteuerung beendet (${minutesText(dur)})`, detail, actor: clean(r.opened_by, 80) };
  }
  const running = now.getTime() - opened < 12 * 3600000;
  return {
    kind: "remote", level: LEVEL.info, title: running ? "Fernsteuerung gestartet" : "Fernsteuerung gestartet (Ende nicht gemeldet)",
    detail, actor: clean(r.opened_by, 80),
  };
}

// Doku-Verlauf (audit_log) auf Deutsch. Vollständigkeit ist nicht möglich — was unbekannt ist,
// heißt „geändert" und behält den Klartext-Vermerk des Eintrags als Detail.
const AUDIT_ENTITY = {
  customer: "Kunde", rack: "Schrank", rack_room: "Raum", device: "Gerät im Schrank", connection: "Verbindung", network_overview: "Netzwerk-Übersicht",
  general_device: "Gerät", general_devices: "Gerät", user: "Benutzer", it_user: "Benutzer", it_users: "Benutzer",
  provider: "Provider", access_credential: "Zugang", access_credentials: "Zugang", license: "Lizenz", vlan: "VLAN",
  location: "Standort", wlan: "WLAN", note: "Notiz", tag: "Tag", document: "Dokument", document_template: "Dokumentvorlage",
  asset: "Asset", asset_type: "Asset-Typ", relation: "Beziehung", m365: "Microsoft 365", customer_offboarding: "Kunden-Ausscheiden",
  offboarding: "Ausscheiden", fristen_override: "Frist", fristen_einstellung: "Fristen-Einstellung", secret_rotation_flags: "Passwort-Erneuerung",
  migration: "Datenübernahme",
  rmm_alerts: "Alarm", rmm_commands: "Befehl", rmm_remote_sessions: "Fernsteuerung",
  rmm_agents: "Agent", rmm_enrollment_profiles: "Installationsprofil", rmm_checks: "Check", rmm_scripts: "Skript", rmm_jobs: "Job",
  rmm_incidents: "Vorfall", rmm_patch_holds: "Update-Halt", rmm_patch_approvals: "Update-Freigabe", rmm_device_secrets: "Geräte-Passwort",
  rmm_software_catalog: "Softwarekatalog", rmm_software_cpe: "Software-Zuordnung", rmm_report: "RMM-Bericht", rmm_holds: "Bedenkzeit",
  rmm_feature_flags: "Funktionsschalter", rmm_device_groups: "Gerätegruppe", rmm_snmp_targets: "SNMP-Gerät",
  rmm_reboot_requests: "Neustart-Rückfrage", rmm_notification_rules: "Benachrichtigungsregel", rmm_maintenance: "Wartungsfenster",
  rmm_inventory_uploads: "Inventar", rmm_agent_releases: "Agent-Version", rmm_terminal_sessions: "Live-Terminal",
  rmm_sync_field_rules: "Abgleich-Regel", rmm_swupdate_state: "Software-Updates", rmm_swupdate_approvals: "Software-Update-Freigabe",
  rmm_policies: "Richtlinie", rmm_mesh_users: "Fernsteuerungs-Benutzer", rmm_intake: "Datenübernahme vom Agenten",
  rmm_hold_settings: "Bedenkzeit-Einstellung", rmm_file_transfers: "Dateiübertragung", rmm_backup_jobs: "Sicherungsjob",
  rmm_backup_agents: "Sicherung", rmm_av_agents: "Virenschutz", rmm_agent_versions: "Versionsmatrix",
  rmm_signing_keys: "Signierschlüssel", rmm_trustlist: "Vertrauensliste",
};

const AUDIT_ACTION = {
  created: "angelegt", create: "angelegt", updated: "geändert", update: "geändert", deleted: "gelöscht", delete: "gelöscht",
  exported: "exportiert", export: "exportiert", error: "fehlgeschlagen", enrolled: "registriert", received: "eingegangen",
  reviewed: "geprüft", discarded: "verworfen", msi_downloaded: "Installationspaket geladen", deregistered: "abgemeldet",
  revoked: "widerrufen", restored: "wiederhergestellt", purged: "endgültig gelöscht", archive: "archiviert", retired: "außer Dienst genommen",
  quarantined: "in Quarantäne gesetzt", linked: "verknüpft", approved: "freigegeben", declined: "abgelehnt", deferred: "zurückgestellt",
  reset: "zurückgesetzt", replace: "ersetzt", swapped: "getauscht", planned: "geplant", "plan-done": "eingebaut", reopen: "wieder geöffnet", "role-set": "Rolle gesetzt", scan: "Suche gestartet",
  "remote-revoke": "Fernsteuerung entzogen", "patch-held": "zurückgehalten", "patch-hold-lifted": "Halt aufgehoben",
  "credential-rotated": "Agent-Schlüssel erneuert", "override-set": "Ausnahme gesetzt", "override-removed": "Ausnahme entfernt",
  "reboot-requested": "Neustart angefragt", "reboot-cancelled": "Neustart abgebrochen", "maintenance-started": "Wartung gestartet",
  "maintenance-ended": "Wartung beendet", "maintenance-series-created": "Wartungsserie angelegt", "maintenance-series-ended": "Wartungsserie beendet",
  "maintenance-series-updated": "Wartungsserie geändert", "maintenance-series-deleted": "Wartungsserie gelöscht", "job-started": "gestartet", "job-paused": "pausiert", "job-cancelled": "abgebrochen",
  "incident-opened": "eröffnet", "incident-closed": "abgeschlossen", "incident-release": "freigegeben", "incident-isolate": "isoliert",
  "hold-create": "in Bedenkzeit gestellt", "hold-cancel": "in der Bedenkzeit abgebrochen", "hold-release": "nach der Bedenkzeit ausgeführt",
  "uninstall-started": "Deinstallation gestartet", "laps-rotated": "Admin-Passwort erneuert", "rollout-stopped": "Verteilung gestoppt",
  "rollout-released": "Verteilung freigegeben", "template-applied": "Vorlage angewendet", "library-version-adopted": "Bibliotheksversion übernommen",
  "adopted-from-library": "aus der Bibliothek übernommen", "version-published": "Version veröffentlicht", published: "veröffentlicht",
  "suggestion-accepted": "Vorschlag übernommen", "suggestion-ignored": "Vorschlag ignoriert", "link-suggested": "Verknüpfung vorgeschlagen",
  "reenroll-requested": "Neuanmeldung angefordert", "mass-power": "Massen-Neustart", "cpe-mapped": "zugeordnet", "cpe-ignored": "ausgeschlossen",
  "bedenkzeit-on": "Bedenkzeit eingeschaltet", "alert-noted": "Notiz ergänzt", "alert-ticket": "Ticket angelegt", "help-requested": "Hilfe angefordert",
  "secret-revealed": "Passwort angesehen", "secret-copied": "Passwort kopiert", trashed: "in den Papierkorb gelegt", merged: "zusammengeführt",
  unlinked: "Verknüpfung gelöst", imported: "importiert",
  // Massenwiderruf eines Installationsprofils (AP-8) und abgelehnte Anfragen: sicherheitsrelevant, nie „geändert“ (Schlussreview W3).
  "revoke-agents": "Agenten gesperrt", denied: "abgelehnt", "enroll-denied": "Registrierung abgelehnt",
  // Nur auf einem Gerät (was dort nicht schon als eigene Zeile steht): Alarm-Zustände, Fernsteuerung, Befehle, Agent.
  "alert-reopened": "wieder geöffnet", "alert-escalated": "eskaliert", "alert-suppressed": "unterdrückt", "alert-ticket-failed": "Ticket fehlgeschlagen",
  "alert-opened": "geöffnet", "alert-acknowledged": "bestätigt", "alert-resolved": "aufgelöst",
  "remote-session": "Sitzung", "command-created": "angelegt", "command-cancelled": "abgebrochen", "command-cancel-result": "Abbruch gemeldet",
  "command-success": "erledigt", "command-failed": "fehlgeschlagen", "command-warning": "mit Warnung erledigt", "command-expired": "abgelaufen",
  "update-installed": "Agent-Update installiert", "update-failed": "Agent-Update fehlgeschlagen",
  // Signierte Befehle (Paket H2).
  "signing-key-added": "Signierschlüssel registriert", "signing-key-revoked": "Signierschlüssel widerrufen", "trustlist-uploaded": "Vertrauensliste hochgeladen",
  "command-signed": "signiert", "command-unsigned": "ohne Signatur freigegeben", "signature-rejected": "Signatur abgelehnt", "version-signed": "Version signiert",
};
// Was in den Papierkorb wandert (trash.moveToTrash): dort heißt „deleted“ im Verlauf „in den Papierkorb gelegt“, nicht „gelöscht“
// (TX-12) – wiederherstellbar ist es, endgültig weg erst nach der Frist (purged: „endgültig gelöscht“). Alles andere (Dokumentvorlage,
// Asset-Typ, Beziehung, Regeln …) ist wirklich weg und heißt weiter „gelöscht“.
const AUDIT_TRASHED_ENTITIES = new Set([
  "customer", "rack", "rack_room", "device", "connection", "general_device", "general_devices", "user", "it_user", "it_users", "access_credential",
  "access_credentials", "license", "vlan", "location", "wlan", "asset", "document",
]);
// Aktionen mit Vorsilbe: rejected-<Grund> (abgelehnte Agent-Anfrage).
function auditActionLabel(action, entityType) {
  const a = String(action || "");
  if ((a === "deleted" || a === "delete") && AUDIT_TRASHED_ENTITIES.has(String(entityType || ""))) return "in den Papierkorb gelegt";
  if (AUDIT_ACTION[a]) return AUDIT_ACTION[a];
  if (a.startsWith("rejected-")) return "abgelehnt";
  return "geändert";
}

// Überschrift eines Verlaufseintrags auf der Geräteseite für Nutzer OHNE rmm.view und auf der Scan-Seite (public/
// device-page-ui.js dpFeedHtml): dieselbe Quelle wie der Feed der Aktivitäten (AUDIT_ACTION), mit großem Anfangs-
// buchstaben. Was dort nicht steht, heißt „Geändert“ — nie der rohe Schlüssel („maintenance-started“, Nachbesserung
// Welle G; der Browser hat keine zweite Wörterliste für neue Aktionen).
// Ohne den Gegenstand daneben braucht ein Wort mehr Zusammenhang („angelegt“ allein sagt bei einem Befehl nichts): diese
// Überschriften ersetzen das Einzelwort. Die einzige Quelle für Geräteseite, Scan-Seite und Verlauf (TX-12) – im Browser gibt es
// keine zweite Wörterliste.
const AUDIT_HEADING = {
  command: "Befehl", "command-created": "Befehl angelegt", "command-cancelled": "Befehl abgebrochen", "command-success": "Befehl erledigt",
  "command-failed": "Befehl fehlgeschlagen", "command-warning": "Befehl mit Warnung erledigt", "command-expired": "Befehl abgelaufen",
  "alert-noted": "Alarm: Notiz ergänzt", "alert-ticket": "Alarm: Ticket angelegt", "alert-opened": "Alarm geöffnet",
  "alert-acknowledged": "Alarm bestätigt", "alert-resolved": "Alarm aufgelöst", "remote-session": "Fernsteuerung",
};
function auditActionHeading(action, entityType) {
  if (AUDIT_HEADING[String(action || "")]) return AUDIT_HEADING[String(action)];
  const word = auditActionLabel(action, entityType);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Auswahl der Filter auf der Verlaufsseite: Gegenstände und Handlungen mit denselben Wörtern wie im Feed (eine Quelle, kein
// Abbild im Browser). „deleted“ steht hier für beides, weil der Filter nach dem Schlüssel sucht.
const AUDIT_FILTER_ENTITIES = ["customer", "rack", "rack_room", "device", "connection", "general_device", "user", "provider", "access_credential", "license", "vlan",
  "location", "wlan", "note", "tag", "document", "asset", "network_overview"];
const AUDIT_FILTER_ACTIONS = ["created", "updated", "swapped", "planned", "plan-done", "deleted", "trashed", "restored", "purged", "exported", "denied", "error", "enrolled", "received",
  "reviewed", "discarded", "msi_downloaded", "deregistered", "secret-revealed", "secret-copied", "revoked", "revoke-agents"];
function auditFilterOptions() {
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return {
    entities: AUDIT_FILTER_ENTITIES.map((value) => ({ value, label: AUDIT_ENTITY[value] || value })),
    actions: AUDIT_FILTER_ACTIONS.map((value) => ({
      value,
      label: value === "deleted" ? "Gelöscht oder in den Papierkorb gelegt" : value === "denied" ? "Abgelehnt" : cap(AUDIT_ACTION[value] || value),
    })),
  };
}

// --- Details der Verlaufseinträge eines Geräts (Nachbesserung Welle J, Befund 5) ---------------------------------------------
// Mehrere Stellen schreiben interne Feldnamen in das Detail eines Eintrags: der Abgleich mit dem Agenten
// („machine_guid: „…" → „…""), der Import-Abgleich („Import-Abgleich (…): bemerkungen: ergänzt um …") und das Aufdecken eines
// Kennworts („Passwort (general_devices.passwort) von Gerät … angezeigt"). Gezeigt wird die Beschriftung aus der Feldkarte der
// Geräte (device-match.js IMPORT_FIELDS – dieselbe wie im Panel „erkannte Änderungen“), nie der Spalten- oder Tabellenname.
// Felder mit Zugangsdaten zeigen nie einen Wert, nur „Zugangsdaten geändert“; ein Feld, das die Karte nicht kennt, heißt
// „Angabe“ (auch dann ohne Werte – lieber zu wenig als ein unbekanntes Geheimnis). Alles andere bleibt, wie es ist.
const deviceMatch = require("../device-match");

const FIELD_LABEL = new Map(deviceMatch.IMPORT_FIELDS.map((f) => [f.name, f.label]));
// Felder, deren Werte Zugangsdaten sind (general_devices.username/passwort, Zugangsdaten, Netzwerk-Admin …): Namen, die so
// heißen oder so klingen. Sie stehen in keiner Karte der Abgleichs-Felder – ein Eintrag mit ihnen wäre eine Panne des Schreibers.
// „benutzer“ und „benutzername“ (Review Welle J: vorher `^benutzername?$` – das traf „benutzer“ nicht, und der Import-Abschnitt
// zeigte „undefined: — → <Benutzername>“).
const SECRET_FIELD_RE = /passwor[dt]|kennwort|secret|token|credential|^username$|^benutzer(?:name)?$/;
const CREDENTIALS_CHANGED = "Zugangsdaten geändert";
const UNKNOWN_FIELD_CHANGED = "Angabe geändert";

const isSecretField = (name) => SECRET_FIELD_RE.test(String(name).toLowerCase());

// „<feld>: „alt" → „neu"( (künftig automatisch))" – Vorschlag übernommen/ignoriert und automatisch abgeglichen.
const FIELD_CHANGE_RE = /^([a-z][a-z0-9_]*): „[\s\S]*["“] → „[\s\S]*["“](?: \([^()]*\))?$/;
const FIELD_CHANGE_ACTIONS = new Set(["suggestion-accepted", "suggestion-ignored", "auto-sync"]);
function relabelFieldChange(detail) {
  const m = FIELD_CHANGE_RE.exec(detail);
  if (!m) return detail;
  const field = m[1];
  if (isSecretField(field)) return CREDENTIALS_CHANGED;
  const label = FIELD_LABEL.get(field);
  return label ? `${label}${detail.slice(field.length)}` : UNKNOWN_FIELD_CHANGED;
}

// „Import-Abgleich (Quelle): feld: — → wert, feld: ergänzt um wert, feld: alt → neu" (server.js applyImportUpdate). Ein Abschnitt
// beginnt an „<name>: " (am Anfang oder nach „, ") – aber nur, wenn danach die Form eines Abschnitts folgt: „ergänzt um …" oder ein
// Pfeil („— → neu", „alt → neu"). Ein Komma im Wert zerlegt so nichts, und „Drucker im Flur, standort: EG" in den Bemerkungen bleibt
// ganz (Review Welle J; vorher begann an jedem bekannten Feldnamen ein Abschnitt). Geprüft wird von hinten: der Wert eines Abschnitts
// reicht bis zum nächsten gültigen. Felder mit Zugangsdaten sind immer ein Abschnitt und zeigen nie einen Wert. Einen Namen, den die
// Feldkarte nicht kennt, zeigt der Text als „Angabe geändert" ohne Wert (Review Welle J; vorher kam er roh mit Wert durch) – ebenso Text
// vor dem ersten Abschnitt oder ganz ohne Abschnitt, den der Abgleich selbst nie schreibt.
const IMPORT_PREFIX_RE = /^(Import-Abgleich \(.*?\): )([\s\S]*)$/;
const IMPORT_MARKER_RE = /(^|, )([a-z][a-z0-9_]*): /g;
const IMPORT_SECTION_RE = /^ergänzt um | → /;
function relabelImport(detail) {
  const m = IMPORT_PREFIX_RE.exec(detail);
  if (!m) return detail;
  const rest = m[2];
  const all = [...rest.matchAll(IMPORT_MARKER_RE)];
  const marks = [];
  let end = rest.length;
  for (let i = all.length - 1; i >= 0; i--) {
    const field = all[i][2];
    const value = rest.slice(all[i].index + all[i][0].length, end);
    if (!isSecretField(field) && !IMPORT_SECTION_RE.test(value)) continue;
    marks.unshift({ field, value });
    end = all[i].index;
  }
  const parts = end > 0 || !marks.length ? [UNKNOWN_FIELD_CHANGED] : [];
  for (const { field, value } of marks) {
    const part = isSecretField(field) ? CREDENTIALS_CHANGED : FIELD_LABEL.has(field) ? `${FIELD_LABEL.get(field)}: ${value}` : UNKNOWN_FIELD_CHANGED;
    // Zwei Hinweise ohne Wert hintereinander sagen nicht mehr als einer.
    if ((part === CREDENTIALS_CHANGED || part === UNKNOWN_FIELD_CHANGED) && parts[parts.length - 1] === part) continue;
    parts.push(part);
  }
  return `${m[1]}${parts.join(", ")}`;
}

// „Passwort (general_devices.passwort) von Gerät „X" angezeigt" → ohne die Klammer mit Tabelle und Spalte.
const REVEAL_RE = /^(.+?) \([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\) (von [\s\S]+)$/;
// Ältere Einträge des Auto-Verlaufs: „Geheimes Feld network_overview.domaenen_admin_passwort entschlüsselt angezeigt“.
const SECRET_FIELD_DETAIL_RE = /^Geheimes Feld ([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*) entschlüsselt angezeigt$/;
function withoutColumnName(detail) {
  const old = SECRET_FIELD_DETAIL_RE.exec(detail);
  if (old) return `Geheimes Feld „${columnLabel(old[1], old[2])}“ entschlüsselt angezeigt`;
  const m = REVEAL_RE.exec(detail);
  return m ? `${m[1]} ${m[2]}` : detail;
}

// Das Detail eines Verlaufseintrags (audit_log: action, detail) für Leute: ohne Feld-, Spalten- und Tabellennamen.
// „gültig bis 2027-01-16“ (so gespeichert) liest sich im Verlauf als TT.MM.JJJJ – auch in Datenpflege › Verlauf (routes/search.js).
function auditDetailDates(detail) {
  return String(detail == null ? "" : detail).replace(/(gültig bis )(\d{4})-(\d{2})-(\d{2})\b/g, "$1$4.$3.$2");
}

// Ein interner Fehler schreibt nur den Klassennamen („TypeError“) in den Verlauf (server.js, Fehlerbehandlung; Kap. 155.11).
// Alte und neue Einträge lesen sich gleich: Klasse und Stacktrace bleiben im Server-Protokoll.
const ERROR_CLASS_RE = /^[A-Za-z]*Error$/;
const INTERNAL_ERROR_TEXT = "Interner Fehler, Einzelheiten im Server-Protokoll";

function auditDetailText(row) {
  const action = String((row && row.action) || "");
  const detail = auditDetailDates(row && row.detail);
  if (!detail) return detail;
  if (FIELD_CHANGE_ACTIONS.has(action)) return relabelFieldChange(detail);
  if (action === "secret-revealed" || action === "secret-copied") return withoutColumnName(detail);
  if (ERROR_CLASS_RE.test(detail) && ((row && row.entity_type) === "request" || action === "error")) return INTERNAL_ERROR_TEXT;
  // Abgebrochene Kundenübernahme: „Ein verschlüsseltes Feld (access_credentials.passwort) …“ aus älteren Einträgen.
  return relabelColumns(relabelImport(detail));
}

// Diese Einträge zeigt die Übersicht über alle Geräte und Kunden nicht: Ablehnungen sind Zugriffsspuren
// (Datenpflege › Änderungsverlauf), Alarme/Befehle/Fernsteuerung stehen in ihren eigenen Arten, und wer
// welches Passwort angesehen hat, gehört nicht in einen Feed über alle Kunden.
const AUDIT_EXCLUDED_ENTITIES = ["request", "rmm_alerts", "rmm_commands", "rmm_remote_sessions"];
const AUDIT_EXCLUDED_ACTIONS = ["denied", "secret-revealed", "secret-copied", "downloaded", "script_downloaded", "package_downloaded"];
// Auf EINEM Gerät ersetzt der Feed den früheren Reiter „Verlauf“ der Geräteakte — und der zeigte alles, was
// dem Gerät geschah: auch angesehene/kopierte Kennwörter, abgelehnte Versuche, Alarm-Notizen und -Tickets,
// abgelehnte Fernsteuerung und angelegte Befehle. Also bleibt dort alles außer dem, was schon als eigene Zeile
// steht (Alarm geöffnet/bestätigt/behoben, zustande gekommene Fernsteuerung, fertige Befehle) und den
// automatischen Abfragen (Quelle inventory/check, wie bei den Befehlen selbst).
const AUDIT_DEVICE_ACTIONS = ["denied", "secret-revealed", "secret-copied"];
const AUDIT_DEVICE_EXCLUDED_ACTIONS = AUDIT_EXCLUDED_ACTIONS.filter((a) => !AUDIT_DEVICE_ACTIONS.includes(a));
const AUDIT_DEVICE_EXCLUDED_ENTITIES = ["request"];
// Feste Wörter (nie Eingabe) — als SQL-Bedingung auf audit_log al.
const AUDIT_DEVICE_COVERED_SQL = [
  "NOT (al.entity_type = 'rmm_alerts' AND al.action IN ('alert-opened', 'alert-acknowledged', 'alert-resolved'))",
  "NOT (al.entity_type = 'rmm_remote_sessions' AND al.action = 'remote-session' AND al.result = 'ok')",
  "NOT (al.entity_type = 'rmm_commands' AND (al.action IN ('command-success', 'command-failed', 'command-warning', 'command-expired') "
    + "OR (al.action = 'command-created' AND (al.detail LIKE '% [check]' OR al.detail LIKE '% [inventory]'))))",
].join(" AND ");

// Befehl angelegt/abgebrochen (audit rmm_commands): „RESTART_SERVICE {"service":"Spooler"}“ → „Befehl angelegt: Dienst-Neustart“
// mit „Dienst: Spooler“. Nur die bekannten Parameter, nie ein Rohcode.
const PARAM_LABEL = { service: "Dienst", packageId: "Paket", command: "Befehl", path: "Pfad", pid: "Prozess", startup: "Starttyp", shell: "Shell", title: "Titel", text: "Text" };
function commandParams(rest) {
  let obj = null;
  let tail = rest;
  if (rest.startsWith("{")) {
    for (let i = rest.lastIndexOf("}"); i > 0; i = rest.lastIndexOf("}", i - 1)) {
      try { obj = JSON.parse(rest.slice(0, i + 1)); tail = rest.slice(i + 1); break; } catch { /* kürzeres Präfix versuchen */ }
    }
  }
  const parts = [];
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      if (k === "updateIds" && Array.isArray(v)) parts.push(`${v.length} ${v.length === 1 ? "Update" : "Updates"}`);
      else if (PARAM_LABEL[k] && ["string", "number", "boolean"].includes(typeof v) && String(v).trim()) parts.push(`${PARAM_LABEL[k]}: ${clean(v, 80)}`);
    }
  }
  return { parts, tail };
}
function commandAuditActivity(r) {
  const detail = String(r.detail || "");
  const m = /^([A-Z][A-Z0-9_]{2,})(?: ([\s\S]*))?$/.exec(detail);
  const known = m && commandState.commandDef(m[1]);
  const noun = known ? commandTextFor(m[1]).noun : "Befehl";
  const rest = known ? (m[2] || "") : detail;
  const { parts, tail } = commandParams(rest);
  const src = /\s\[(\w+)\]\s*$/.exec(tail);
  let text = src ? tail.slice(0, src.index) : tail;
  const secret = /\s?\+ geheim: [^\[]*/.exec(text);
  if (secret) { parts.push("mit geheimen Parametern"); text = text.replace(secret[0], ""); }
  if (text.trim()) parts.push(clean(text.replace(/^[\s:—-]+/, ""), 160));
  if (src && SOURCE_TEXT[src[1]]) parts.push(SOURCE_TEXT[src[1]]);
  const verb = r.action === "command-cancelled" ? "abgebrochen" : "angelegt";
  const failed = r.result === "error";
  return {
    kind: "changes", level: failed ? LEVEL.warn : LEVEL.info, title: `Befehl ${verb}: ${noun}${failed ? " — fehlgeschlagen" : ""}`,
    detail: parts.filter(Boolean).join(" · "), actor: clean(r.actor, 80),
  };
}

// Neustart nach Rückfrage (rmm_reboot_requests, Status done): eigene Zeile der Karte „Neustarts“.
function rebootRequestActivity(r) {
  return {
    kind: "commands", level: LEVEL.ok, title: "Neustart nach Rückfrage durchgeführt",
    detail: [clean(r.reason, 160), "Neustart-Steuerung"].filter(Boolean).join(" · "), actor: clean(r.requested_by, 80),
  };
}

// Geräte-Ereignisse (rmm_device_events, Paket P2 timeline): der Satz steht schon fertig in summary; `sub` ist die
// Ereignisart (software.installed …), an der die Oberfläche Zeichen und Wort festmacht. Bei Programmen der Hersteller
// als Einzelheit — nie mehr als Name, Version, Hersteller, Größen und Adressen (lib/device-events.js).
const DEVICE_EVENT_TITLE = {
  "software.installed": "Programm installiert", "software.removed": "Programm entfernt", "software.updated": "Programm aktualisiert",
  "hardware.changed": "Hardware geändert", "device.rebooted": "Neustart erkannt", "device.renamed": "Gerätename geändert",
  "device.ip_changed": "IP-Adresse geändert", "device.os_changed": "Betriebssystem geändert", "device.domain_changed": "Domäne geändert",
  "agent.installed": "Agent installiert", "agent.updated": "Agent aktualisiert", "user.changed": "Angemeldeter Benutzer gewechselt",
};
function deviceEventActivity(r) {
  const d = r.detail && typeof r.detail === "object" ? r.detail : {};
  const sub = DEVICE_EVENT_TITLE[r.event_kind] ? r.event_kind : "";
  return {
    kind: "device", sub, level: LEVEL.info,
    title: clean(r.summary, 200) || DEVICE_EVENT_TITLE[sub] || "Gerät geändert",
    detail: String(sub).startsWith("software.") ? clean(d.publisher, 120) : "",
    actor: "",
  };
}

// Abgelehnte und fehlgeschlagene Anfragen (entity_type "request", entity_name "POST /api/customers/40/general-devices") als Aussage:
// „Gerät anlegen“ statt Methode und Pfad. Das Ergebnis (abgelehnt/Fehler) trägt die Pille bzw. der Zusatz „— abgelehnt“, nicht der Text.
// Unbekannter Pfad: nur „Zugriff“ bzw. „Anfrage“ – der Pfad bleibt als title an der Zeile (public/app-audit.js).
const REQUEST_NOUN = {
  customers: "Kunde", "general-devices": "Gerät", devices: "Gerät", racks: "Schrank", "rack-rooms": "Raum", users: "Benutzer", "access-credentials": "Zugang",
  licenses: "Lizenz", vlans: "VLAN", locations: "Standort", wlans: "WLAN", assets: "Asset", "asset-types": "Asset-Typ", documents: "Dokument",
  "document-templates": "Dokumentvorlage", connections: "Verbindung", providers: "Provider", agents: "Agent", checks: "Check", scripts: "Skript",
  me: "Profil", "audit-log": "Verlauf", offboarding: "Ausscheiden", fristen: "Frist", deadlines: "Frist",
};
const REQUEST_VERB = { POST: "anlegen", PUT: "ändern", PATCH: "ändern", DELETE: "löschen", GET: "ansehen" };
function requestText(entityName, result) {
  const m = /^([A-Z]+) (\S+)/.exec(String(entityName || "").trim());
  const fallback = result === "denied" ? "Zugriff" : "Anfrage";
  if (!m) return clean(entityName, 80) || fallback;   // schon ein Klartext („Fernsteuerung (remote)“)
  const segs = m[2].split("?")[0].split("/").filter((x) => x && x !== "api" && !/^\d+$/.test(x));
  const noun = REQUEST_NOUN[segs[segs.length - 1]];
  const verb = REQUEST_VERB[m[1]];
  return noun && verb ? `${noun} ${verb}` : fallback;
}

// Kabel im Schrank: „Kabel gesteckt: B Port 7 ↔ Aruba 1960 PoE Port 21“ (Name und Schrank schreibt lib/cable-log.js). „Gelöscht“ heißt
// hier getrennt; wiederherstellen lässt sich das Kabel trotzdem, das sagt der Papierkorb. `sub` = cable.<Art>: daran bündelt die
// Oberfläche die Kabel eines Tages zu einem Eintrag (public/rmm-overview-ui.js). Ein geplantes Kabel ist erst mit dem Haken „gesteckt“.
const CABLE_WORD = { created: "gesteckt", planned: "geplant", deleted: "getrennt", moved: "umgesteckt", updated: "geändert", restored: "wiederhergestellt", purged: "endgültig gelöscht" };
function cableActivity(r) {
  const kind = r.action === "updated" && /^Umgesteckt:/.test(String(r.detail || "")) ? "moved" : r.action === "plan-done" ? "created" : r.action;
  if (!CABLE_WORD[kind]) return null;
  const name = clean(r.entity_name, 220);
  return { sub: `cable.${kind}`, title: `Kabel ${CABLE_WORD[kind]}${name ? `: ${name}` : ""}` };
}

// Ein Import legt dreißig Geräte in einer Minute an: `sub` = import.<Gegenstand>.<Handlung>, daran bündelt die Oberfläche sie zu
// „30 Geräte angelegt“. Erkannt am Vermerk, den jeder Importweg schreibt („Import via …“, „Import-Abgleich …“).
const importSub = (r) => (/^Import(?: via |-Abgleich)/.test(String(r.detail || "")) && ["created", "updated"].includes(r.action) ? `import.${r.entity_type}.${r.action}` : "");

function auditActivity(r) {
  if (r.entity_type === "rmm_commands" && (r.action === "command-created" || r.action === "command-cancelled")) return commandAuditActivity(r);
  const failed = r.result === "error";
  const denied = r.result === "denied";
  let title;
  const cable = r.entity_type === "connection" ? cableActivity(r) : null;
  if (cable) title = cable.title;
  else if (r.entity_type === "request") title = requestText(r.entity_name, r.result);
  else {
    const entity = AUDIT_ENTITY[r.entity_type] || "Eintrag";
    const action = auditActionLabel(r.action, r.entity_type);
    // Ältere Einträge zum Aufdecken tragen den Spaltennamen als Namen („domaenen_admin_passwort“): hier in Worten.
    const isSecretAction = r.action === "secret-revealed" || r.action === "secret-copied";
    const name = clean(isSecretAction ? fieldLabel(r.entity_name) : r.entity_name, 120);
    // Handlung „abgelehnt“/„Fehler“ sagt schon das Ergebnis (Zusatz hier bzw. Pille im Verlauf, resultPill): nicht doppelt.
    const actionIsResult = (r.action === "denied" || r.action === "error") && (failed || denied || r.resultPill === true);
    if (actionIsResult) title = name ? `${entity} „${name}“` : entity;
    else title = name ? `${entity} „${name}“ ${action}` : `${entity} ${action}`;
  }
  // Was abgelehnt wurde oder scheiterte, trägt kein Merkmal: es bleibt eine eigene Zeile und verschwindet in keinem Bündel.
  let sub = "";
  if (!failed && !denied) sub = cable ? cable.sub : importSub(r);
  return {
    kind: "changes", level: failed || denied ? LEVEL.warn : LEVEL.info,
    title: failed ? `${title} — fehlgeschlagen` : denied ? `${title} — abgelehnt` : title,
    detail: clean(auditDetailText(r), 240), actor: clean(r.actor, 80),
    ...(sub ? { sub } : {}),
  };
}

module.exports = {
  TZ, INSTALLED_WINDOW_DAYS, LEVEL, clean, dateDe, iso,
  deviceKey, deviceHref,
  CATEGORY_LABELS, categoryLabel, primaryCategory, categoryAliases, SEVERITY_LABELS, severityLabel, kbLabel,
  APPROVAL_LABELS, approvalLabel, patchStatus, patchDetail,
  installDateIso, compareVersions, maxVersion,
  UPDATE_COMMAND_TYPES, activityCommandTypes, commandActivity, swupdateActivity, alertActivity, remoteActivity, auditActivity, deviceEventActivity, DEVICE_EVENT_TITLE,
  AUDIT_EXCLUDED_ENTITIES, AUDIT_EXCLUDED_ACTIONS, AUDIT_DEVICE_EXCLUDED_ACTIONS, AUDIT_DEVICE_EXCLUDED_ENTITIES, AUDIT_DEVICE_COVERED_SQL, rebootRequestActivity,
  auditActionLabel, auditActionHeading, auditFilterOptions, AUDIT_TRASHED_ENTITIES, auditDetailText, auditDetailDates, AUDIT_ENTITY, AUDIT_ACTION, minutesText,
};
