const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildPatchPorts, MAX_PORTS, MIN_SPACING_MM, MAX_SPACING_MM } = require("../lib/patchStrip");

test("generates sequential port labels with prefix", () => {
  const { ports } = buildPatchPorts({ prefix: "Port ", portStart: 1, portCount: 4, spacingMm: 12.5 });
  assert.deepEqual(ports, ["Port 1", "Port 2", "Port 3", "Port 4"]);
});

test("portStart offsets the sequence", () => {
  const { ports } = buildPatchPorts({ prefix: "", portStart: 25, portCount: 3, spacingMm: 12.5 });
  assert.deepEqual(ports, ["25", "26", "27"]);
});

test("clamps portCount to MAX_PORTS", () => {
  const { ports } = buildPatchPorts({ portStart: 1, portCount: 500, spacingMm: 12.5 });
  assert.equal(ports.length, MAX_PORTS);
});

test("clamps spacing into the safe range", () => {
  assert.equal(buildPatchPorts({ portStart: 1, portCount: 1, spacingMm: 1 }).spacingMm, MIN_SPACING_MM);
  assert.equal(buildPatchPorts({ portStart: 1, portCount: 1, spacingMm: 999 }).spacingMm, MAX_SPACING_MM);
});

test("falls back to sane defaults for missing/invalid input", () => {
  const { ports, spacingMm } = buildPatchPorts({});
  assert.equal(ports.length, 24);
  assert.equal(ports[0], "1");
  assert.equal(spacingMm, 12.5);
});
