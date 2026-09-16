const test = require("node:test");
const assert = require("node:assert/strict");
test("ua-parser-js is the MIT 1.x line", () => {
  const pkg = require("ua-parser-js/package.json");
  assert.ok(pkg.version.startsWith("1."), pkg.version);
  assert.equal(pkg.license, "MIT");
});
