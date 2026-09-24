const { test } = require("node:test");
const assert = require("node:assert/strict");
const pauses = require("../lib/pauses");

test("Text ohne Marker bleibt ein einzelnes Textsegment", () => {
  const segs = pauses.parseSegments("Willkommen bei Beispiel GmbH.");
  assert.deepEqual(segs, [{ type: "text", text: "Willkommen bei Beispiel GmbH." }]);
});

test("[pause 1s] wird zu einem eigenen Pausensegment zwischen zwei Textstücken", () => {
  const segs = pauses.parseSegments("Willkommen. [pause 1s] Bitte bleiben Sie in der Leitung.");
  assert.equal(segs.length, 3);
  assert.equal(segs[0].type, "text");
  assert.equal(segs[1].type, "pause");
  assert.equal(segs[1].seconds, 1);
  assert.equal(segs[2].type, "text");
});

test("Groß-/Kleinschreibung, Komma als Dezimaltrennzeichen und ms werden erkannt", () => {
  assert.equal(pauses.parseSegments("a [PAUSE 1,5s] b")[1].seconds, 1.5);
  assert.equal(pauses.parseSegments("a [Pause 500ms] b")[1].seconds, 0.5);
  assert.equal(pauses.parseSegments("a [pause 2] b")[1].seconds, 2); // ohne Einheit -> Sekunden
});

test("Pausen werden auf MIN/MAX begrenzt", () => {
  assert.equal(pauses.parseSegments("a [pause 0,01s] b")[1].seconds, pauses.MIN_PAUSE_SECONDS);
  assert.equal(pauses.parseSegments("a [pause 999s] b")[1].seconds, pauses.MAX_PAUSE_SECONDS);
});

test("zwei Pausen hintereinander bzw. am Rand erzeugen keine leeren Textsegmente", () => {
  const segs = pauses.parseSegments("[pause 1s][pause 1s] Text am Ende [pause 1s]");
  const types = segs.map((s) => s.type);
  assert.deepEqual(types, ["pause", "pause", "text", "pause"]);
});

test("reiner Pausentext liefert nur Pausensegmente, kein leeres Textsegment davor", () => {
  const segs = pauses.parseSegments("[pause 1s]");
  assert.deepEqual(segs, [{ type: "pause", seconds: 1 }]);
});

test("leerer Text liefert ein einzelnes leeres Textsegment", () => {
  assert.deepEqual(pauses.parseSegments(""), [{ type: "text", text: "" }]);
});

test("hasPauses erkennt Marker unabhängig vom Rest des Texts", () => {
  assert.equal(pauses.hasPauses("kein Marker hier"), false);
  assert.equal(pauses.hasPauses("Text [pause 1s] Text"), true);
});

test("stripPauseMarkers entfernt Marker und normalisiert Leerraum", () => {
  assert.equal(pauses.stripPauseMarkers("Willkommen. [pause 1s]  Bitte warten."), "Willkommen. Bitte warten.");
  assert.equal(pauses.stripPauseMarkers("[pause 1s]"), "");
});

test("mehr als MAX_PAUSE_MARKERS Marker: ab der Grenze wird nur noch die Pause selbst verworfen, der Text davor bleibt erhalten", () => {
  const many = Array.from({ length: pauses.MAX_PAUSE_MARKERS + 3 }, (_, i) => `w${i} [pause 1s]`).join(" ");
  const segs = pauses.parseSegments(many);
  const pauseCount = segs.filter((s) => s.type === "pause").length;
  assert.equal(pauseCount, pauses.MAX_PAUSE_MARKERS);
  const allText = segs.filter((s) => s.type === "text").map((s) => s.text).join("");
  assert.ok(allText.includes(`w${pauses.MAX_PAUSE_MARKERS + 2}`), "Wort nach der Marker-Grenze darf nicht verschwinden");
});
