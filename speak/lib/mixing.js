// Reiner ffmpeg-Argumentbau (keine execFile-Aufrufe hier) für zwei Zwecke — testbar ohne ffmpeg
// im Testlauf:
//  1. buildConcatArgs: Sprach- und Stille-Segmente (Pausen, siehe lib/pauses.js) zu EINER Datei
//     zusammenfügen, bevor das übliche enforcePhoneFormat() (synth.js) das Zielformat erzwingt.
//  2. buildMixArgs: eine Ansage mit einem Musikbett mischen (Ducking, Vor-/Nachlauf, Ein-/Ausblenden),
//     bevor ebenfalls enforcePhoneFormat() das Zielformat erzwingt. Die eigentliche Ausführung
//     (execFile) steht in synth.js.
// Jede Datei-Eingabe nur über das file-Protokoll öffnen: ein hochgeladenes "MP3" könnte eine
// Playlist (HLS/ffconcat) sein, die ffmpeg sonst andere URLs oder Dateien laden lässt (K9).
const FILE_ONLY = ["-protocol_whitelist", "file"];

function formatSeconds(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) throw new Error("Ungültige Dauer");
  return v.toFixed(3);
}

// parts: [{ type: "audio", path }] | [{ type: "silence", seconds }] — mindestens ein Element,
// mindestens ein "audio"-Segment (sonst gäbe es nichts zu formatieren/prüfen).
function buildConcatArgs(parts, outputPath, { sampleRate = 44100 } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) throw new Error("Keine Segmente zum Zusammenfügen");
  if (!parts.some((p) => p.type === "audio")) throw new Error("Mindestens ein Sprachsegment nötig");
  if (!outputPath) throw new Error("Zielpfad fehlt");

  const inputArgs = [];
  const formatLabels = [];
  parts.forEach((p, i) => {
    if (p.type === "silence") {
      inputArgs.push("-f", "lavfi", "-i", `anullsrc=r=${sampleRate}:cl=mono:d=${formatSeconds(p.seconds)}`);
    } else if (p.type === "audio") {
      if (!p.path) throw new Error(`Segment ${i}: Pfad fehlt`);
      inputArgs.push(...FILE_ONLY, "-i", p.path);
    } else {
      throw new Error(`Unbekannter Segmenttyp: ${p.type}`);
    }
    formatLabels.push(`[${i}:a]aformat=sample_rates=${sampleRate}:channel_layouts=mono[s${i}]`);
  });
  const concatChain = parts.map((_, i) => `[s${i}]`).join("");
  const filterComplex = `${formatLabels.join(";")};${concatChain}concat=n=${parts.length}:v=0:a=1[out]`;

  return ["-y", "-loglevel", "error", ...inputArgs, "-filter_complex", filterComplex, "-map", "[out]", outputPath];
}

// Ducking-Grenzen: unter -40dB ist die Musik praktisch stumm (dann lieber "kein Musikbett"
// wählen), über 0dB wäre sie lauter als/gleich der Sprache — beides ergibt keinen Sinn für ein
// Bett, das UNTER der Sprache liegen soll.
const MIN_DUCK_DB = -40;
const MAX_DUCK_DB = 0;
const MIN_LEAD_SECONDS = 0;
const MAX_LEAD_SECONDS = 10;
const MIN_FADE_SECONDS = 0;
const MAX_FADE_SECONDS = 5;

function clamp(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

// speechDurationSeconds kommt von außen (ffprobe auf die bereits fertige Sprachdatei, siehe
// synth.js) — diese Funktion bleibt dadurch selbst rein synchron und ohne Dateizugriff.
// Die Musikspur wird per -stream_loop auf dem Eingang wiederholt (auch ein kurzes Bett deckt so
// eine lange Ansage ab) und danach exakt auf leadIn+Sprache+leadOut zugeschnitten.
function buildMixArgs({
  speechPath,
  musicPath,
  outputPath,
  speechDurationSeconds,
  leadIn = 1.5,
  leadOut = 1.5,
  fadeSeconds = 1,
  duckDb = -18,
  sampleRate = 44100,
} = {}) {
  if (!speechPath) throw new Error("Sprachdatei fehlt");
  if (!musicPath) throw new Error("Musikbett fehlt");
  if (!outputPath) throw new Error("Zielpfad fehlt");
  if (!Number.isFinite(speechDurationSeconds) || speechDurationSeconds <= 0) {
    throw new Error("Dauer der Sprachaufnahme unbekannt");
  }
  const li = clamp(leadIn, MIN_LEAD_SECONDS, MAX_LEAD_SECONDS, 1.5);
  const lo = clamp(leadOut, MIN_LEAD_SECONDS, MAX_LEAD_SECONDS, 1.5);
  const fade = clamp(fadeSeconds, MIN_FADE_SECONDS, MAX_FADE_SECONDS, 1);
  const duck = clamp(duckDb, MIN_DUCK_DB, MAX_DUCK_DB, -18);
  const total = li + speechDurationSeconds + lo;
  const fadeOutStart = Math.max(0, total - fade);
  const leadInMs = Math.round(li * 1000);

  const filterComplex =
    `[0:a]aformat=sample_rates=${sampleRate}:channel_layouts=mono,adelay=${leadInMs}|${leadInMs}[speech];` +
    `[1:a]aformat=sample_rates=${sampleRate}:channel_layouts=mono,volume=${duck}dB,` +
    `afade=t=in:st=0:d=${formatSeconds(fade)},afade=t=out:st=${formatSeconds(fadeOutStart)}:d=${formatSeconds(fade)},` +
    `atrim=0:${formatSeconds(total)}[music];` +
    `[speech][music]amix=inputs=2:duration=longest:dropout_transition=0[out]`;

  return [
    "-y",
    "-loglevel",
    "error",
    ...FILE_ONLY,
    "-i",
    speechPath,
    ...FILE_ONLY,
    "-stream_loop",
    "-1",
    "-i",
    musicPath,
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    outputPath,
  ];
}

module.exports = {
  FILE_ONLY,
  buildConcatArgs,
  buildMixArgs,
  clamp,
  MIN_DUCK_DB,
  MAX_DUCK_DB,
  MIN_LEAD_SECONDS,
  MAX_LEAD_SECONDS,
  MIN_FADE_SECONDS,
  MAX_FADE_SECONDS,
};
