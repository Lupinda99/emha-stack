const test = require("node:test");
const assert = require("node:assert/strict");
const { BUILTIN_PRESETS } = require("../public/lib/presets.js");
const { generateRandom, generatePronounceable, buildCharset } = require("../public/lib/generators.js");

test("every built-in preset has a unique id and a non-empty why", () => {
  const ids = new Set();
  for (const p of BUILTIN_PRESETS) {
    assert.ok(!ids.has(p.id), `doppelte Preset-id: ${p.id}`);
    ids.add(p.id);
    assert.ok(p.why && p.why.length > 10, `Preset ${p.id} ohne Begründung`);
    assert.ok(["random", "passphrase", "pronounceable"].includes(p.mode));
  }
});

test("random-mode presets actually produce a non-empty charset", () => {
  for (const p of BUILTIN_PRESETS.filter((p) => p.mode === "random")) {
    const set = buildCharset(p.options);
    assert.ok(set.length > 0, `Preset ${p.id} hat leeres Zeichenset`);
    const { value } = generateRandom(p.options);
    assert.equal(value.length, p.options.length, `Preset ${p.id} liefert falsche Länge`);
  }
});

test("network-cli and sql-sa presets stay within the restricted symbol set", () => {
  const restricted = ["network-cli", "sql-sa"];
  for (const id of restricted) {
    const preset = BUILTIN_PRESETS.find((p) => p.id === id);
    const { value } = generateRandom(preset.options);
    for (const ch of value) {
      if (/[^A-Za-z0-9]/.test(ch)) assert.ok(preset.options.symbolSet.includes(ch), `${id}: unerlaubtes Zeichen ${ch}`);
    }
  }
});

test("the phone-readout preset produces a pronounceable value", () => {
  const preset = BUILTIN_PRESETS.find((p) => p.id === "phone-readout");
  const { value } = generatePronounceable(preset.options);
  assert.match(value, /^[A-Z][a-z]+[0-9]{2}$/);
});
