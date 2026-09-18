const test = require("node:test");
const assert = require("node:assert/strict");
const { isConfigured, requireConfigured, MESSAGE } = require("../lib/anthropic-guard");

test("isConfigured: leer/fehlend ist nicht konfiguriert", () => {
  assert.equal(isConfigured({}), false);
  assert.equal(isConfigured({ ANTHROPIC_API_KEY: "" }), false);
});

test("isConfigured: ein gesetzter Key ist konfiguriert", () => {
  assert.equal(isConfigured({ ANTHROPIC_API_KEY: "sk-ant-test" }), true);
});

test("requireConfigured: fehlender Key antwortet 503 mit deutscher Meldung, ruft den Handler nicht auf", () => {
  let status = null;
  let body = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  const ok = requireConfigured({}, res, {});
  assert.equal(ok, false);
  assert.equal(status, 503);
  assert.deepEqual(body, { error: MESSAGE });
});

test("requireConfigured: gesetzter Key lässt den Aufrufer weitermachen, ohne die Antwort anzufassen", () => {
  let touched = false;
  const res = {
    status() {
      touched = true;
      return this;
    },
    json() {
      touched = true;
      return this;
    },
  };
  const ok = requireConfigured({}, res, { ANTHROPIC_API_KEY: "sk-ant-test" });
  assert.equal(ok, true);
  assert.equal(touched, false);
});
