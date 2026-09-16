const { test } = require("node:test");
const assert = require("node:assert/strict");
const r = require("./retention");

test("Audit wird nie aufgeräumt, Messwerte roh 30 Tage, Aggregate zuerst", () => {
  const s = r.statements();
  assert.equal(s.some((x) => /audit_log/.test(x.sql)), false);
  assert.equal(s[0].sql.includes("INSERT INTO rmm_device_metrics_hourly"), true);
  assert.equal(r.RETENTION.find((x) => x.table === "rmm_device_metrics").days, 30);
});

test("jede Löschanweisung hat ein WHERE mit Zeitbezug — nie ein nacktes DELETE", () => {
  for (const x of r.RETENTION) {
    assert.match(x.sql, /^DELETE FROM \w+ WHERE .*now\(\) - interval/);
  }
});

test("offene Vorschläge, wartende Befehle und ungeprüfte Eingänge bleiben", () => {
  assert.match(r.RETENTION.find((x) => x.table === "rmm_sync_suggestions").sql, /status <> 'pending'/);
  assert.match(r.RETENTION.find((x) => x.table === "rmm_commands").sql, /status IN \('success','failed','expired','cancelled'\)/);
  assert.match(r.RETENTION.find((x) => x.table === "rmm_inventory_uploads").sql, /'reviewed','discarded'/);
});
