"use strict";
// Klartext für verschlüsselte Spalten (Tabelle.Spalte → Wörter für Menschen). Eine Quelle für die Fehlermeldung der
// Kundenübernahme (central-customers.js) und für die Anzeige alter Verlaufseinträge, die „access_credentials.passwort“
// noch im Wortlaut tragen (lib/rmm-overview-text.js, auditDetailText). Reine Funktionen, ohne Datenbank.

const ENCRYPTED_COLUMN_LABEL = {
  "it_users.passwort": "Passwort bei Benutzern",
  "access_credentials.passwort": "Passwort bei Zugängen",
  "general_devices.passwort": "Passwort bei Geräten",
  "licenses.bemerkung_user_passwort": "Bemerkung (Benutzer/Passwort) bei Lizenzen",
  "vlans.bemerkung": "Bemerkung bei VLANs",
  "wlans.passwort": "WLAN-Passwort",
  "network_overview.domaenen_admin_passwort": "Domänen-Admin-Passwort der Netzwerkübersicht",
  "rmm_enrollment_profiles.token_enc": "Registrierungs-Token eines Einrichtungsprofils",
  "rmm_commands.secret_params": "geheime Parameter eines Befehls",
  "rmm_jobs.secret_args": "geheime Parameter eines Jobs",
  "rmm_job_runs.secret_args": "geheime Parameter eines Job-Laufs",
  "rmm_automation_rules.secret_args": "geheime Parameter einer Automatikregel",
  "rmm_notification_rules.target_secret": "Zieladresse einer Alarmregel",
  "rmm_device_secrets.secret_enc": "Passwort oder Schlüssel eines Geräts (BitLocker/LAPS)",
  "rmm_snmp_targets.community_enc": "SNMP-Community",
  "secret_history.value_enc": "früheres Passwort",
};

/** Klartext zu „tabelle.spalte“ bzw. (tabelle, spalte); unbekannt → „verschlüsseltes Feld“ (nie der Rohname). */
function columnLabel(table, column) {
  const key = column === undefined ? String(table || "") : `${table}.${column}`;
  return ENCRYPTED_COLUMN_LABEL[key] || "verschlüsseltes Feld";
}

// Nur der Feldname (ohne Tabelle) – so steht er in älteren Verlaufseinträgen und Ereignissen („domaenen_admin_passwort“).
const FIELD_LABEL = {
  passwort: "Passwort",
  bemerkung: "Bemerkung",
  bemerkung_user_passwort: "Bemerkung (Benutzer/Passwort)",
  domaenen_admin_passwort: "Domänen-Admin-Passwort",
};
/** Klartext zu einem blanken Spaltennamen; jeder andere Text (auch ein Datensatzname) kommt unverändert zurück. */
function fieldLabel(name) {
  const s = String(name == null ? "" : name);
  return Object.prototype.hasOwnProperty.call(FIELD_LABEL, s) ? FIELD_LABEL[s] : s;
}

const COLUMN_IN_PARENS = /\(([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)\)/g;
/** Ersetzt in einem Text jede bekannte „(tabelle.spalte)“-Klammer durch „(Klartext)“; Unbekanntes bleibt unberührt. */
function relabelColumns(text) {
  return String(text == null ? "" : text).replace(COLUMN_IN_PARENS, (m, key) => (ENCRYPTED_COLUMN_LABEL[key] ? `(${ENCRYPTED_COLUMN_LABEL[key]})` : m));
}

module.exports = { ENCRYPTED_COLUMN_LABEL, FIELD_LABEL, columnLabel, fieldLabel, relabelColumns };
