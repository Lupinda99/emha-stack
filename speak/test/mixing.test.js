// Reiner ffmpeg-Argumentbau (lib/mixing.js) — kein ffmpeg-Aufruf hier, nur die zurückgegebenen
// Argument-Arrays prüfen. Ein echter ffmpeg-Probelauf mit lavfi-Ton steht in mixing-ffmpeg.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const mixing = require("../lib/mixing");

test("buildConcatArgs: ein Sprachsegment ohne Pause -> ein Eingang, kein anullsrc", () => {
  const args = mixing.buildConcatArgs([{ type: "audio", path: "/tmp/a.wav" }], "/tmp/out.wav");
  const iIdx = args.indexOf("-i");
  assert.equal(args[iIdx + 1], "/tmp/a.wav");
  assert.ok(!args.some((a) => String(a).includes("anullsrc")));
  assert.equal(args[args.length - 1], "/tmp/out.wav");
  assert.ok(args.includes("-filter_complex"));
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /concat=n=1:v=0:a=1\[out\]$/);
});

test("buildConcatArgs: Sprache + Pause + Sprache -> anullsrc mit passender Dauer dazwischen", () => {
  const args = mixing.buildConcatArgs(
    [{ type: "audio", path: "/tmp/a.wav" }, { type: "silence", seconds: 1.5 }, { type: "audio", path: "/tmp/b.wav" }],
    "/tmp/out.wav"
  );
  const lavfiIndex = args.indexOf("-f");
  assert.equal(args[lavfiIndex + 1], "lavfi");
  assert.match(args[lavfiIndex + 3], /anullsrc=r=44100:cl=mono:d=1\.500/);
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /concat=n=3:v=0:a=1\[out\]$/);
});

test("buildConcatArgs lehnt leere Segmentliste und reine Stille ab", () => {
  assert.throws(() => mixing.buildConcatArgs([], "/tmp/out.wav"));
  assert.throws(() => mixing.buildConcatArgs([{ type: "silence", seconds: 1 }], "/tmp/out.wav"));
});

test("buildMixArgs: Musikeingang wird geloopt (-stream_loop -1)", () => {
  const args = mixing.buildMixArgs({
    speechPath: "/tmp/speech.wav",
    musicPath: "/tmp/music.mp3",
    outputPath: "/tmp/out.wav",
    speechDurationSeconds: 10,
  });
  assert.ok(args.includes("-stream_loop"));
  const idx = args.indexOf("-stream_loop");
  assert.equal(args[idx + 1], "-1");
  assert.equal(args[idx + 2], "-i");
  assert.equal(args[idx + 3], "/tmp/music.mp3");
});

test("buildMixArgs: Musikspur wird exakt auf leadIn+Sprache+leadOut zugeschnitten", () => {
  const args = mixing.buildMixArgs({
    speechPath: "/tmp/speech.wav",
    musicPath: "/tmp/music.mp3",
    outputPath: "/tmp/out.wav",
    speechDurationSeconds: 10,
    leadIn: 2,
    leadOut: 3,
  });
  const filter = args[args.indexOf("-filter_complex") + 1];
  // 2 (leadIn) + 10 (Sprache) + 3 (leadOut) = 15
  assert.match(filter, /atrim=0:15\.000/);
  assert.match(filter, /adelay=2000\|2000/);
});

test("buildMixArgs: Ducking-Lautstärke landet als volume=<db>dB im Filter", () => {
  const args = mixing.buildMixArgs({
    speechPath: "/tmp/speech.wav",
    musicPath: "/tmp/music.mp3",
    outputPath: "/tmp/out.wav",
    speechDurationSeconds: 5,
    duckDb: -18,
  });
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /volume=-18dB/);
});

test("buildMixArgs: amix mit duration=longest, damit der Nachlauf nicht abgeschnitten wird", () => {
  const args = mixing.buildMixArgs({
    speechPath: "/tmp/speech.wav",
    musicPath: "/tmp/music.mp3",
    outputPath: "/tmp/out.wav",
    speechDurationSeconds: 5,
  });
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /amix=inputs=2:duration=longest/);
});

test("buildMixArgs: Werte außerhalb der Grenzen werden geklemmt, nicht abgelehnt", () => {
  const args = mixing.buildMixArgs({
    speechPath: "/tmp/speech.wav",
    musicPath: "/tmp/music.mp3",
    outputPath: "/tmp/out.wav",
    speechDurationSeconds: 5,
    duckDb: -999,
    leadIn: 999,
    leadOut: -5,
    fadeSeconds: 999,
  });
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, new RegExp(`volume=${mixing.MIN_DUCK_DB}dB`));
  assert.match(filter, new RegExp(`adelay=${mixing.MAX_LEAD_SECONDS * 1000}\\|${mixing.MAX_LEAD_SECONDS * 1000}`));
});

test("buildMixArgs verlangt eine bekannte Sprachdauer", () => {
  assert.throws(() => mixing.buildMixArgs({ speechPath: "a", musicPath: "b", outputPath: "c" }));
  assert.throws(() => mixing.buildMixArgs({ speechPath: "a", musicPath: "b", outputPath: "c", speechDurationSeconds: -1 }));
});

test("clamp: Rückfallwert bei nicht-numerischem Eingabewert", () => {
  assert.equal(mixing.clamp(undefined, 0, 10, 5), 5);
  assert.equal(mixing.clamp("nope", 0, 10, 5), 5);
  assert.equal(mixing.clamp(20, 0, 10, 5), 10);
  assert.equal(mixing.clamp(-5, 0, 10, 5), 0);
});

// K9 (Audit-Nachprüfung 2026-12-02): jede Datei-Eingabe nur über das file-Protokoll — ein
// hochgeladenes "MP3" mit Playlist-Inhalt darf ffmpeg keine URLs oder Nachbardateien laden lassen.
function assertFileOnlyInputs(args) {
  args.forEach((a, i) => {
    if (a !== "-i") return;
    if (args[i - 2] === "-f" && args[i - 1] === "lavfi") return; // erzeugte Stille, keine Datei
    const opts = args.slice(Math.max(0, i - 4), i);
    const w = opts.indexOf("-protocol_whitelist");
    assert.ok(w >= 0 && opts[w + 1] === "file", `vor "-i ${args[i + 1]}" fehlt -protocol_whitelist file`);
  });
}

test("buildConcatArgs/buildMixArgs: Datei-Eingaben nur mit -protocol_whitelist file", () => {
  assertFileOnlyInputs(mixing.buildConcatArgs([{ type: "audio", path: "/tmp/a.wav" }, { type: "silence", seconds: 1 }, { type: "audio", path: "/tmp/b.wav" }], "/tmp/out.wav"));
  assertFileOnlyInputs(mixing.buildMixArgs({ speechPath: "/tmp/s.wav", musicPath: "/tmp/m.mp3", outputPath: "/tmp/o.wav", speechDurationSeconds: 3 }));
});

test("synth.js: ffmpeg/ffprobe öffnen Eingaben nur über das file-Protokoll", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "synth.js"), "utf8");
  assert.match(src, /\.\.\.mixing\.FILE_ONLY, "-i", inputPath/);
  const probes = src.match(/"ffprobe",\s*\n\s*\[[^\]]*\]/g) || [];
  assert.ok(probes.length >= 2);
  for (const p of probes) assert.match(p, /\.\.\.mixing\.FILE_ONLY, filePath\]/);
});
