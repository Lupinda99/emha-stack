const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createTemplateStore } = require("../lib/templates");
const { run, DEMO_TEMPLATES } = require("../seed-demo");

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-seed-demo-"));
  return createTemplateStore(path.join(dir, "templates.json"));
}

test("--dry-run reports what would be created without writing anything", () => {
  const store = tempStore();
  const summary = run({ dryRun: true, store });
  assert.equal(summary.created, DEMO_TEMPLATES.length);
  assert.equal(summary.existing, 0);
  assert.deepEqual(store.list(), []);
});

test("first real run creates one asset-label template per demo customer, second run is a no-op", () => {
  const store = tempStore();

  const first = run({ dryRun: false, store });
  assert.equal(first.created, DEMO_TEMPLATES.length);
  assert.equal(first.existing, 0);

  const list = store.list();
  assert.equal(list.length, DEMO_TEMPLATES.length);
  for (const def of DEMO_TEMPLATES) {
    const entry = list.find((t) => t.name === def.name);
    assert.ok(entry, `Vorlage ${def.name} wurde angelegt`);
    assert.equal(entry.type, "asset");
    assert.equal(entry.formatId, def.formatId);
    assert.equal(entry.codeType, def.codeType);
    assert.equal(entry.blackWhite, false);
    assert.equal(entry.hasLogo, false);
  }

  const second = run({ dryRun: false, store });
  assert.equal(second.created, 0);
  assert.equal(second.existing, DEMO_TEMPLATES.length);
  assert.equal(store.list().length, DEMO_TEMPLATES.length, "kein doppelter Eintrag nach dem zweiten Lauf");
});
