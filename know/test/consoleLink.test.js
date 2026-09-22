const test = require("node:test");
const assert = require("node:assert/strict");
const { isUuidLike, resolveCustomerParam } = require("../public/consoleLink");

test("isUuidLike erkennt eine echte uuid (auch großgeschrieben)", () => {
  assert.equal(isUuidLike("3fa85f64-5717-4562-b3fc-2c963f66afa6"), true);
  assert.equal(isUuidLike("3FA85F64-5717-4562-B3FC-2C963F66AFA6"), true);
});

test("isUuidLike lehnt einen Freitextnamen, eine leere/fehlende Zeichenkette und Alt-IDs ab", () => {
  assert.equal(isUuidLike("Musterbau GmbH"), false);
  assert.equal(isUuidLike(""), false);
  assert.equal(isUuidLike(undefined), false);
  assert.equal(isUuidLike("c-1"), false);
  assert.equal(isUuidLike("12345"), false);
});

test("resolveCustomerParam liefert type=central für eine uuid", () => {
  assert.deepEqual(resolveCustomerParam("3fa85f64-5717-4562-b3fc-2c963f66afa6"), {
    type: "central",
    value: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  });
});

test("resolveCustomerParam liefert type=name für alles, was keine uuid ist, getrimmt", () => {
  assert.deepEqual(resolveCustomerParam("  Musterbau GmbH  "), { type: "name", value: "Musterbau GmbH" });
});

test("resolveCustomerParam liefert null für leer/fehlend", () => {
  assert.equal(resolveCustomerParam(""), null);
  assert.equal(resolveCustomerParam("   "), null);
  assert.equal(resolveCustomerParam(undefined), null);
});
