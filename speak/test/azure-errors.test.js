const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const synth = require("../synth");

test("azureErrorMessage liefert feste Texte je Statusklasse", () => {
  assert.match(synth.azureErrorMessage(401), /API-Schlüssel/);
  assert.match(synth.azureErrorMessage(403), /API-Schlüssel/);
  assert.match(synth.azureErrorMessage(400), /abgelehnt/);
  assert.match(synth.azureErrorMessage(429), /Anfragelimit/);
  assert.match(synth.azureErrorMessage(503), /gestört/);
  assert.equal(synth.azureErrorMessage(418), "Azure Speech-Fehler (418).");
});

test("synthesizeAzure gibt den Antwortkörper nicht an die Oberfläche weiter", async () => {
  process.env.AZURE_SPEECH_KEY = process.env.AZURE_SPEECH_KEY || "test-key";
  process.env.AZURE_SPEECH_REGION = process.env.AZURE_SPEECH_REGION || "westeurope";
  const secretBody = "<Error>resource /subscriptions/abc-123 region westeurope quota</Error>";
  const fetchMock = mock.method(global, "fetch", async () => ({ ok: false, status: 400, text: async () => secretBody }));
  const logMock = mock.method(console, "error", () => {});
  try {
    await assert.rejects(synth.synthesizeAzure("Hallo", "de-DE-KatjaNeural"), (err) => {
      assert.equal(err.code, "AZURE_ERROR");
      assert.ok(!err.message.includes("subscriptions"), "Detail darf nicht in die Fehlermeldung");
      assert.match(err.message, /abgelehnt/);
      return true;
    });
    assert.ok(logMock.mock.calls.some((c) => String(c.arguments[0]).includes("subscriptions")), "Detail landet im Log");
  } finally {
    fetchMock.mock.restore();
    logMock.mock.restore();
  }
});
