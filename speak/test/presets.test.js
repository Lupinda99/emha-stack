const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolvePreset, listPresets, PBX_PRESETS } = require("../presets");

test("unknown preset id falls back to generic", () => {
  assert.equal(resolvePreset("does-not-exist").id, "generic");
  assert.equal(resolvePreset(undefined).id, "generic");
});

test("every preset has the fields the ffmpeg pipeline needs", () => {
  for (const p of Object.values(PBX_PRESETS)) {
    assert.ok(p.sampleRate > 0);
    assert.equal(p.channels, 1);
    assert.ok(["pcm_s16le", "pcm_u8", "pcm_alaw", "pcm_mulaw"].includes(p.codec));
    assert.ok(p.hint.length > 0);
  }
});

test("only generic allows the 8-bit toggle", () => {
  assert.equal(PBX_PRESETS.generic.allowBitToggle, true);
  for (const [id, p] of Object.entries(PBX_PRESETS)) {
    if (id !== "generic") assert.equal(p.allowBitToggle, false);
  }
});

test("listPresets exposes only UI-relevant fields", () => {
  const list = listPresets();
  assert.ok(list.length >= 8);
  for (const p of list) {
    assert.ok(p.id && p.label && p.hint);
    assert.ok(!("sampleRate" in p));
  }
});
