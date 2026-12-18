// Design-Welle 4: ältere Ereignisse „Zugangsdaten eingesehen“ tragen den Spaltennamen als Betreff — die Kundenakte
// zeigt Worte. Übersetzt wird bei der Anzeige (eventOut), die gespeicherte Zeile bleibt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { eventOut } = require("../lib/console/timeline");

const row = (type, label) => ({
  id: 1, event_id: "e1", type, ts: "2026-12-01T10:00:00Z", app: "doku", customer_id: "c1", actor_kind: "user", actor_name: "a.admin",
  subject_type: "credential", subject_id: "x", subject_label: label, subject_url: null, data_json: "{}",
});

test("Zugangsdaten eingesehen: Spaltenname wird zum Klartext", () => {
  assert.equal(eventOut(row("credential.viewed", "domaenen_admin_passwort")).subject.label, "Domänen-Admin-Passwort");
  assert.equal(eventOut(row("credential.viewed", "bemerkung_user_passwort")).subject.label, "Bemerkung (Benutzer/Passwort)");
  assert.equal(eventOut(row("credential.viewed", "passwort")).subject.label, "Passwort");
});

test("Datensatznamen und andere Ereignisarten bleiben unverändert", () => {
  assert.equal(eventOut(row("credential.viewed", "Firewall Admin")).subject.label, "Firewall Admin");
  assert.equal(eventOut(row("credential.viewed", "srv_backup")).subject.label, "srv_backup");
  assert.equal(eventOut(row("device.created", "passwort")).subject.label, "passwort");
});
