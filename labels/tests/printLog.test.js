const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createPrintLog, MAX_ENTRIES } = require("../lib/printLog");

function tempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-printlog-test-"));
  return createPrintLog(path.join(dir, "print-log.json"));
}

test("list() on a store with no file yet returns an empty array", () => {
  const log = tempLog();
  assert.deepEqual(log.list(), []);
});

test("record() requires user/type/count, refuses count < 1", () => {
  const log = tempLog();
  assert.throws(() => log.record({ user: "", type: "asset", count: 3 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "", count: 3 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 0 }), /erforderlich/);
  assert.throws(() => log.record({ user: "jmueller", type: "asset", count: 1.5 }), /erforderlich/);
});

test("record() + list(): neueste zuerst, mit id/ts", () => {
  const log = tempLog();
  log.record({ user: "jmueller", type: "asset", count: 5, firstValue: "INV-1", lastValue: "INV-5" });
  log.record({ user: "akeller", type: "wifi", count: 1, customerName: "Kunde AG", customerCentralId: "c1" });
  const list = log.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].user, "akeller", "neuester Eintrag zuerst");
  assert.equal(list[0].customerName, "Kunde AG");
  assert.equal(list[0].customerCentralId, "c1");
  assert.ok(list[0].id);
  assert.ok(list[0].ts);
  assert.equal(list[1].firstValue, "INV-1");
  assert.equal(list[1].lastValue, "INV-5");
});

test("list() filtert optional nach customerCentralId", () => {
  const log = tempLog();
  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c1" });
  log.record({ user: "jmueller", type: "asset", count: 1, customerCentralId: "c2" });
  log.record({ user: "jmueller", type: "asset", count: 1 });
  assert.equal(log.list({ customerCentralId: "c1" }).length, 1);
  assert.equal(log.list({ customerCentralId: "c1" })[0].customerCentralId, "c1");
});

test("Ringpuffer: nach MAX_ENTRIES fliegen die aeltesten Eintraege raus", () => {
  const log = tempLog();
  for (let i = 0; i < MAX_ENTRIES + 10; i++) {
    log.record({ user: "jmueller", type: "asset", count: 1, firstValue: `n${i}` });
  }
  const all = log.list({ limit: MAX_ENTRIES });
  assert.equal(all.length, MAX_ENTRIES);
  assert.equal(all[0].firstValue, `n${MAX_ENTRIES + 9}`, "neuester Eintrag");
  assert.equal(all[all.length - 1].firstValue, "n10", "die ersten 10 sind rausgefallen");
});

test("Werte werden gekappt (kein voller Etiketteninhalt, keine unbegrenzte Laenge)", () => {
  const log = tempLog();
  log.record({ user: "jmueller", type: "asset", count: 1, firstValue: "x".repeat(200), customerName: "y".repeat(200) });
  const [entry] = log.list();
  assert.equal(entry.firstValue.length, 80);
  assert.equal(entry.customerName.length, 120);
});
