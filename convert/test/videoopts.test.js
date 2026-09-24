"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { videoArgs } = require("../videoopts");

test("ohne Optionen: keine Neuberechnung (wie bisher nur Formatwechsel)", () => {
  assert.deepEqual(videoArgs({}, "mp4"), []);
  assert.deepEqual(videoArgs({ height: "999", quality: "extrem", fps: "60" }, "mp4"), [], "unbekannte Werte fallen weg");
});

test("verkleinern auf 720p nur nach unten, MP4 mit H.264 + faststart", () => {
  const a = videoArgs({ height: "720" }, "mp4");
  assert.deepEqual(a.slice(0, 2), ["-vf", "scale=-2:'min(720,ih)'"]);
  assert.ok(a.includes("libx264"));
  assert.equal(a[a.indexOf("-crf") + 1], "26", "ohne Qualitätswahl gilt mittel");
  assert.ok(a.includes("+faststart"));
});

test("WebM mit VP9, Qualität klein, Ton entfernt", () => {
  const a = videoArgs({ quality: "klein", mute: "1" }, "webm");
  assert.ok(a.includes("libvpx-vp9"));
  assert.equal(a[a.indexOf("-crf") + 1], "42");
  assert.ok(!a.includes("libopus"));
  assert.equal(a[a.length - 1], "-an");
});

test("Bildrate aus fester Liste", () => {
  assert.deepEqual(videoArgs({ fps: "25" }, "avi").slice(0, 2), ["-r", "25"]);
});
