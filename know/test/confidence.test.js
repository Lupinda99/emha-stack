const test = require("node:test");
const assert = require("node:assert/strict");
const { buildConfidencePhrase } = require("../lib/confidence");

test("buildConfidencePhrase returns null for no sources", () => {
  assert.equal(buildConfidencePhrase([]), null);
});

test("buildConfidencePhrase for all-verified plural", () => {
  const sources = [{ verified: true }, { verified: true }, { verified: true }];
  assert.equal(buildConfidencePhrase(sources), "aus 3 verifizierten Einträgen");
});

test("buildConfidencePhrase for all-verified singular", () => {
  assert.equal(buildConfidencePhrase([{ verified: true }]), "aus 1 verifiziertem Eintrag");
});

test("buildConfidencePhrase for all-unverified singular", () => {
  assert.equal(buildConfidencePhrase([{ verified: false }]), "nur aus 1 unverifiziertem Eintrag");
});

test("buildConfidencePhrase for all-unverified plural", () => {
  const sources = [{ verified: false }, { verified: false }];
  assert.equal(buildConfidencePhrase(sources), "nur aus 2 unverifizierten Einträgen");
});

test("buildConfidencePhrase for a mixed set", () => {
  const sources = [{ verified: true }, { verified: false }, { verified: false }];
  assert.equal(buildConfidencePhrase(sources), "aus 3 Einträgen (1 verifiziert)");
});
