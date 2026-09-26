// Wiederanlauf nach Restore (Tiefen-Audit A8, P1-7) ohne Datenbank: abgewiesene Credentials,
// Bindung der Wiederanlauf-Profile, das MeshCentral-Skript und die interne Meldung
// „Agent-Eingang gestört" (alert-notifier.notifyInternal). Ende-zu-Ende: resilienz-db.test.js.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const recovery = require("./lib/agent-recovery");
const notifier = require("./lib/alert-notifier");

beforeEach(() => recovery._reset());

test("abgewiesene Credentials: nur Hash-Präfix, gezählt, eine Logzeile je Stunde, Kunde über die Adresse vermutet", () => {
  const hash = "a".repeat(64);
  const t = Date.UTC(2026, 8, 26, 10);
  assert.equal(recovery.recordAuthFailure({ tokenHash: hash, sourceIp: "203.0.113.7", path: "/api/agent/v1/heartbeat", now: t }), true);
  assert.equal(recovery.recordAuthFailure({ tokenHash: hash, sourceIp: "203.0.113.7", path: "/api/agent/v1/heartbeat", now: t + 60000 }), false);
  assert.equal(recovery.recordAuthFailure({ tokenHash: hash, sourceIp: "203.0.113.7", path: "/api/agent/v1/heartbeat", now: t + 3600000 }), true);
  recovery.noteSource("203.0.113.7", { customer_id: 5, location_id: 9 }, t);
  const list = recovery.listFailures(t + 3600000);
  assert.equal(list.length, 1);
  assert.equal(list[0].hashPrefix, "aaaaaaaaaaaa");
  assert.equal(list[0].count, 3);
  assert.deepEqual(list[0].customerIds, [5]);
  assert.ok(!JSON.stringify(list).includes(hash), "der volle Hash verlässt das Modul nicht");
  // Nach 24 h ohne neuen Versuch fällt der Eintrag weg.
  assert.equal(recovery.listFailures(t + 3600000 + 25 * 3600000).length, 0);
  assert.equal(recovery.recordAuthFailure({ tokenHash: "", sourceIp: "x" }), false);
});

test("Wiederanlauf-Profil: ohne Freigabe nur für gebundene Agenten, die seit dem Ausstellen still sind", () => {
  const created = new Date("2026-09-26T10:00:00Z");
  recovery.bind(77, [1, 2], { createdAt: created });
  const before = new Date("2026-09-26T08:00:00Z");   // Stand des Backups
  const after = new Date("2026-09-26T10:05:00Z");    // hat sich nach dem Ausstellen gemeldet → lebt
  const now = created.getTime() + 60000;
  assert.equal(recovery.allowsWithoutApproval(77, 1, before, now), true);
  assert.equal(recovery.allowsWithoutApproval(77, 1, null, now), true);
  assert.equal(recovery.allowsWithoutApproval(77, 1, after, now), false, "ein lebender Agent bleibt im Freigabeweg");
  assert.equal(recovery.allowsWithoutApproval(77, 3, before, now), false, "nicht gebunden");
  assert.equal(recovery.allowsWithoutApproval(78, 1, before, now), false, "fremdes Profil");
  recovery.consume(77, 1);
  assert.equal(recovery.allowsWithoutApproval(77, 1, before, now), false, "einmal je Agent");
  assert.equal(recovery.allowsWithoutApproval(77, 2, before, now), true);
  assert.equal(recovery.allowsWithoutApproval(77, 2, before, created.getTime() + 25 * 3600000), false, "nach 24 h verfallen");
  assert.equal(recovery.isRecoveryProfile(77), false);
});

test("MeshCentral-Skript: Token drin, altes Credential beiseitegelegt und bei Fehlschlag zurück", () => {
  const token = `emha_${"A".repeat(43)}`;
  const s = recovery.reenrollScript({ token, expiresAt: new Date("2026-09-27T10:00:00Z"), label: "Muster GmbH" });
  assert.match(s, /Wiederanlauf Muster GmbH/);
  assert.ok(s.includes(`--enroll '${token}'`));
  assert.match(s, /Move-Item \$cred \$keep/);
  assert.match(s, /Move-Item \$keep \$cred/);
  assert.match(s, /LASTEXITCODE -ne 0/);
  assert.match(s, /27\.09\.2026/);
  assert.throws(() => recovery.reenrollScript({ token: "emha_x'; Remove-Item C:\\", expiresAt: new Date() }), /Ungültiger Token/);
});

test("interne Meldung: nur kundenübergreifende Regeln, Schwere und Ruhezeit beachtet, Entwarnung an dieselben", async () => {
  const rules = [
    { id: 1, enabled: true, customer_id: null, min_severity: "error", channel: "email", recipients: "tool-doku", notify_resolved: true, quiet_start: null, quiet_end: null },
    { id: 2, enabled: true, customer_id: null, min_severity: "error", channel: "email", recipients: "leise@example.org", notify_resolved: true, quiet_start: 0, quiet_end: 23, quiet_except_critical: false },
    { id: 3, enabled: true, customer_id: null, min_severity: "error", channel: "email", recipients: "nachts@example.org", notify_resolved: false, quiet_start: 0, quiet_end: 23, quiet_except_critical: true },
  ];
  const log = [];
  const pool = {
    async query(sql, params) {
      if (/FROM rmm_notification_rules/.test(sql)) {
        assert.match(sql, /customer_id IS NULL/);
        return { rows: rules };
      }
      log.push(params);
      return { rows: [] };
    },
  };
  const calls = [];
  const stackMail = {
    async notify(p) { calls.push(["notify", p]); return { ok: true, sent: 2 }; },
    async sendMail(p) { calls.push(["mail", p]); return { ok: true }; },
  };
  const now = new Date("2026-09-26T10:00:00Z");   // 12 Uhr Berlin — für Regel 2 und 3 Ruhezeit
  const gap = await notifier.notifyInternal(pool, { kind: "intake-gap", severity: "critical", title: "Agent-Eingang gestört", text: "seit 08:00" },
    { openSecret: () => ({}), stackMail, baseUrl: "https://doku.example.org", now });
  assert.deepEqual(gap, { sent: 2, failed: 0 });
  assert.deepEqual(calls.map((c) => c[0]), ["notify", "mail"]);
  assert.equal(calls[0][1].event, "doku.rmm_alert");
  assert.match(calls[0][1].text, /#\/rmm/);
  assert.deepEqual(log.map((l) => [l[0], l[1], l[2]]), [[1, "intake-gap", true], [3, "intake-gap", true]]);

  calls.length = 0; log.length = 0;
  const back = await notifier.notifyInternal(pool, { kind: "intake-restored", severity: "info", title: "Agent-Eingang wieder da", text: "" },
    { openSecret: () => ({}), stackMail, baseUrl: "", now });
  assert.equal(back.sent, 2, "Regel 1 und 2 (notify_resolved), Ruhezeit hält die Entwarnung nicht auf");
  assert.equal(calls[0][1].event, "doku.rmm_alert_resolved");
});
