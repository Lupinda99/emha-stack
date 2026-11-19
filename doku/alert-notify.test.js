// Tests für die Alarm-Benachrichtigungen: Fälligkeit, Ruhezeit, Regelprüfung.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const notifier = require("./lib/alert-notifier");
const routes = require("./rmm/notification-routes");

const rule = (o = {}) => ({
  id: 1, enabled: true, customer_id: null, min_severity: "error", channel: "email", quiet_start: null, quiet_end: null,
  quiet_except_critical: true, repeat_minutes: 0, notify_resolved: true, created_at: "2026-09-24T00:00:00Z", ...o,
});
const alert = (o = {}) => ({ id: 7, customer_id: 33, severity: "error", status: "open", opened_at: "2026-09-24T05:00:00Z", escalated_at: null, ...o });
const now = new Date("2026-09-24T06:00:00Z");

test("Fälligkeit: neu, eskaliert, Erinnerung, behoben", () => {
  assert.equal(notifier.dueKind(rule(), alert(), [], now), "opened");
  assert.equal(notifier.dueKind(rule(), alert({ severity: "warning" }), [], now), null, "unter der Mindest-Schwere");
  assert.equal(notifier.dueKind(rule({ customer_id: 5 }), alert(), [], now), null, "anderer Kunde");
  assert.equal(notifier.dueKind(rule(), alert({ opened_at: "2026-09-23T05:00:00Z" }), [], now), null, "älter als die Regel");
  const sentOpen = [{ kind: "opened", ok: true, created_at: "2026-09-24T05:01:00Z" }];
  assert.equal(notifier.dueKind(rule(), alert(), sentOpen, now), null);
  assert.equal(notifier.dueKind(rule(), alert({ escalated_at: "2026-09-24T05:30:00Z", severity: "critical" }), sentOpen, now), "escalated");
  assert.equal(notifier.dueKind(rule({ repeat_minutes: 30 }), alert(), sentOpen, now), "repeat");
  assert.equal(notifier.dueKind(rule({ repeat_minutes: 30 }), alert({ status: "acknowledged" }), sentOpen, now), null, "bestätigt → keine Erinnerung");
  assert.equal(notifier.dueKind(rule(), alert({ status: "resolved" }), sentOpen, now), "resolved");
  assert.equal(notifier.dueKind(rule(), alert({ status: "resolved" }), [], now), null, "nie gemeldet → auch kein Behoben");
  assert.equal(notifier.dueKind(rule({ notify_resolved: false }), alert({ status: "resolved" }), sentOpen, now), null);
  const failed3 = [1, 2, 3].map(() => ({ kind: "opened", ok: false, created_at: "2026-09-24T05:01:00Z" }));
  assert.equal(notifier.dueKind(rule(), alert(), failed3, now), null, "nach drei Fehlschlägen aufgeben");
});

test("Ruhezeit über Mitternacht und am Tag (Europe/Berlin)", () => {
  const night = rule({ quiet_start: 22, quiet_end: 7 });
  assert.equal(notifier.inQuietHours(night, new Date("2026-09-24T01:00:00Z")), true);  // 03 Uhr MESZ
  assert.equal(notifier.inQuietHours(night, new Date("2026-09-24T06:00:00Z")), false); // 08 Uhr
  assert.equal(notifier.inQuietHours(night, new Date("2026-09-24T20:30:00Z")), true);  // 22:30
  assert.equal(notifier.inQuietHours(rule({ quiet_start: 12, quiet_end: 13 }), new Date("2026-09-24T10:15:00Z")), true);
  assert.equal(notifier.inQuietHours(rule(), now), false);
});

test("Regel prüfen: Kanäle, Adressen, Ruhezeit, Geheimnis behalten", () => {
  const base = { name: "x", minSeverity: "error" };
  assert.match(routes.cleanRule({ ...base, channel: "fax" }).error, /Kanal/);
  assert.match(routes.cleanRule({ ...base, channel: "email", recipients: "" }).error, /Empfänger/);
  assert.equal(routes.cleanRule({ ...base, channel: "email", recipients: "a@b.de, rmm-admin" }).value.recipients, "a@b.de, rmm-admin");
  assert.match(routes.cleanRule({ ...base, channel: "email", recipients: "a@b" }).error, /Ungültiger Empfänger/);
  assert.match(routes.cleanRule({ ...base, channel: "teams", url: "http://x.de/h" }, { existingSecret: {} }).error, /https/);
  assert.match(routes.cleanRule({ ...base, channel: "ntfy", url: "https://ntfy.sh/" }, { existingSecret: {} }).error, /Thema/);
  assert.deepEqual(routes.cleanRule({ ...base, channel: "ntfy", url: "https://ntfy.sh/abc", token: "t" }, { existingSecret: {} }).secret, { url: "https://ntfy.sh/abc", token: "t" });
  assert.deepEqual(routes.cleanRule({ ...base, channel: "ntfy", url: "" }, { existingSecret: { url: "https://ntfy.sh/alt", token: "t" } }).secret,
    { url: "https://ntfy.sh/alt", token: "t" }, "leeres Feld behält Adresse und Token");
  assert.match(routes.cleanRule({ ...base, channel: "teams", url: "https://u:p@x.de/h" }, { existingSecret: {} }).error, /Zugangsdaten/);
  assert.match(routes.cleanRule({ ...base, channel: "email", recipients: "a@b.de", quietStart: 22 }).error, /Beginn und Ende/);
  assert.match(routes.cleanRule({ ...base, channel: "email", recipients: "a@b.de", repeatMinutes: 5 }).error, /Erinnerung/);
});

test("Nachricht: Status in Worten, Deep-Link auf den Alarm in der Arbeitsliste", () => {
  const m = notifier.messageFor("opened", { ...alert(), customer_name: "Musterbau", device_name: "PC-01", title: "Dienst läuft", detail: "Wert: Stopped" }, "https://doku.example.test");
  assert.equal(m.title, "[Neuer Alarm · Fehler] Musterbau · PC-01: Dienst läuft");
  assert.match(m.text, /Öffnen: https:\/\/doku\.example\.test\/#\/rmm\/alarme\?alarm=7$/m);
  assert.match(notifier.messageFor("resolved", { ...alert(), title: "X" }, "").title, /^\[Behoben\]/);
});

test("Webhook: nur https, keine internen Ziele", async () => {
  await assert.rejects(notifier.guardedPost("http://example.com/x", {}), /https/);
  await assert.rejects(notifier.guardedPost("https://127.0.0.1/x", {}), /nicht erlaubt/);
  await assert.rejects(notifier.guardedPost("https://settings/x", {}), /nicht erlaubt/);
});

// --- Re-Audit R1, N1/N2: was die Wartung nicht stumm schaltet ------------------------------------
test("Wartung: gewöhnliche Alarme schweigen, Vorfall/Hilfe/„immer melden“ und Entwarnungen nicht", () => {
  const m = (o) => notifier.mutedByMaintenance({ in_maintenance: true, status: "open", kind: "", check_ignore_maintenance: false, ...o });
  assert.equal(m({}), true);
  assert.equal(m({ status: "acknowledged" }), true, "auch Erinnerungen an bestätigte schweigen");
  assert.equal(m({ kind: "incident" }), false);
  assert.equal(m({ kind: "help" }), false);
  assert.equal(m({ check_ignore_maintenance: true }), false);
  assert.equal(m({ check_ignore_maintenance: null }), true, "Alarm ohne Check");
  assert.equal(m({ status: "resolved" }), false);
  assert.equal(m({ in_maintenance: false }), false);
});
