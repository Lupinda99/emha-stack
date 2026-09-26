// Vertrag 2.3 (Heute-Runde 2026-09-26): toAttentionItems trägt Art und Fälligkeit — `kind` ist
// dort die Fälligkeitsart, nicht die Monitorart.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { toAttentionItems } = require("../lib/attention");

test("toAttentionItems: Ausfall als Alarm seit Zustandswechsel, Zertifikat als Frist zum Ablauf", () => {
  const changed = Date.parse("2026-09-26T06:00:00Z");
  const validTo = Date.parse("2026-10-03T12:00:00Z");
  const items = toAttentionItems([
    { id: "status:monitor-1", kind: "http", severity: "critical", problem: "Nicht erreichbar", since: changed, label: "Web", url: "https://status.x/#/m/1", dueKind: "alarm", dueAt: changed },
    { id: "status:monitor-2", kind: "tls", severity: "warning", problem: "Zertifikat läuft in 7 Tagen ab", since: changed, label: "TLS", url: "https://status.x/#/m/2", dueKind: "frist", dueAt: validTo },
    { id: "status:monitor-3", kind: "http", severity: "warning", problem: "alt", since: changed, label: "Alt", url: "https://status.x/#/m/3" },
  ]);
  assert.equal(items[0].kind, "alarm");
  assert.equal(items[0].dueAt, "2026-09-26T06:00:00.000Z");
  assert.equal(items[1].kind, "frist");
  assert.equal(items[1].dueAt, "2026-10-03T12:00:00.000Z");
  assert.equal(items[2].kind, null);
  assert.equal(items[2].dueAt, null);
});
